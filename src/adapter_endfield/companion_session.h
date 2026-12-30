#pragma once
#include "interaction/companion.h"
#include "adapter_endfield/companion_audio.h"
#include "adapter_endfield/companion_speech.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <memory>
#pragma comment(lib,"user32.lib")

namespace companion {
enum class Audio { Idle, Held, Released, Transcribing, Synthesizing, Playing };

// Protected state is only held while transferring small messages. Device
// access and WinHTTP calls run on separate workers and never hold this lock.
struct Link final : std::enable_shared_from_this<Link> {
  std::mutex mutex;
  std::condition_variable changed;
  Dialogue dialog;
  companion_speech::Config speech;
  std::string upload,playback,voiceError;
  uint64_t generation=0,ticket=0,heartbeat=0;
  HWND foreground=nullptr,overlay=nullptr;
  Audio audio=Audio::Idle;
  char name[96]{},persona[1600]{},draft[1001]{};
  bool closed=false;

  void resetAudio() {
    ++ticket;
    upload.clear();
    playback.clear();
    audio=Audio::Idle;
    changed.notify_all();
  }
  void interrupt(bool pause=false) {
    resetAudio();
    captionUntil=0;
    if(dialog.ready) dialog.command(pause?"pause":"resume");
  }
  void disable() {
    ++generation;
    resetAudio();
    SecureZeroMemory(draft,sizeof(draft));
    speech={};
    voiceError.clear();
    captionUntil=0;
    dialog.disable();
  }
  void close() {
    std::lock_guard lock(mutex);
    if(closed) return;
    closed=true;
    disable();
    SecureZeroMemory(name,sizeof(name));
    SecureZeroMemory(persona,sizeof(persona));
  }
  void attach(Json& packet) {
    std::lock_guard lock(mutex);
    if(!closed) dialog.attach(packet);
  }
  void receive(const Json& event) {
    std::lock_guard lock(mutex);
    if(closed || !dialog.enabled || event.value("epoch",uint64_t{})!=dialog.epoch) return;
    const auto now=GetTickCount64();
    if(event.value("status","")=="interrupt") resetAudio();
    if(dialog.receive(event,now) && !speech.ttsModel.empty()) {
      resetAudio();
      upload=dialog.reply;
      audio=Audio::Synthesizing;
      changed.notify_all();
    }
    captionUntil=dialog.until;
  }
  bool send(const std::string& text) {
    if(!dialog.chat(text)) return false;
    resetAudio();
    voiceError.clear();
    captionUntil=0;
    return true;
  }
  void press(HWND window,HWND panel=nullptr) {
    if(!dialog.ready || speech.asrModel.empty() || !window) return;
    interrupt(true);
    voiceError.clear();
    foreground=window;
    overlay=panel;
    heartbeat=GetTickCount64();
    audio=Audio::Held;
    changed.notify_all();
  }
  void release(bool sendRecording) {
    if(audio!=Audio::Held) return;
    if(!sendRecording) { interrupt(); return; }
    audio=Audio::Released;
    changed.notify_all();
  }
  void audioFailure(const char* message) {
    if(audio==Audio::Held || audio==Audio::Released || audio==Audio::Transcribing) interrupt();
    else resetAudio();
    voiceError=message;
  }

  void networkLoop(uint64_t stamp) {
    std::unique_lock lock(mutex);
    while(stamp==generation) {
      changed.wait(lock,[&]{return stamp!=generation || !upload.empty();});
      if(stamp!=generation) break;
      const auto id=ticket;
      const auto config=speech;
      const bool asr=audio==Audio::Transcribing;
      std::string data;
      data.swap(upload);
      lock.unlock();
      const auto cancelled=[&] { std::lock_guard guard(mutex); return ticket!=id; };
      auto result=asr ? companion_speech::Transcribe(config,data,cancelled) :
                        companion_speech::Speak(config,data,cancelled);
      lock.lock();
      if(ticket!=id) continue;
      if(!result.error.empty()) audioFailure(result.error.c_str());
      else if(asr) {
        if(!send(result.data)) audioFailure(u8"没有识别出可发送的内容。");
      } else {
        playback=std::move(result.data);
        changed.notify_all();
      }
    }
  }

  template<class Device> void audioLoop(uint64_t stamp,Device& device,
      const std::function<bool(HWND)>& focused=[](HWND w) {return GetForegroundWindow()==w;}) {
    std::unique_lock lock(mutex);
    uint64_t active=0;
    bool recording=false;
    while(stamp==generation) {
      const uint64_t id=ticket;
      if(active!=id) {
        lock.unlock();
        device.cancel();
        recording=false;
        active=id;
        lock.lock();
        continue;
      }
      if(audio==Audio::Held || audio==Audio::Released) {
        if(GetTickCount64()-heartbeat>300 || !(focused(foreground) || (overlay && focused(overlay)))) {
          audioFailure(u8"已取消录音。");
          continue;
        }
        if(audio==Audio::Held && !recording) {
          lock.unlock();
          recording=device.begin();
          lock.lock();
          if(id==ticket && !recording) audioFailure(u8"无法打开默认麦克风。");
          continue;
        }
        // A mouse-up and the device's hard limit can arrive in the same
        // polling interval. The capture cutoff always wins.
        if(device.full()) {
          audioFailure(u8"已达 15 秒上限，本次录音已取消。");
          continue;
        }
        if(audio==Audio::Released) {
          lock.unlock();
          auto wav=device.finish();
          recording=false;
          lock.lock();
          if(id!=ticket) continue;
          if(wav.empty()) audioFailure(u8"录音太短，请按住说话。");
          else {
            upload=std::move(wav);
            audio=Audio::Transcribing;
            changed.notify_all();
          }
          continue;
        }
      } else if(!playback.empty()) {
        std::string pcm;
        pcm.swap(playback);
        lock.unlock();
        const bool started=device.play(pcm);
        lock.lock();
        if(id!=ticket) continue;
        if(!started) audioFailure(u8"无法播放语音，请检查默认输出设备。");
        else {
          audio=Audio::Playing;
          captionUntil=dialog.until=GetTickCount64()+(std::max)(uint64_t{4500},uint64_t(pcm.size()/48));
        }
        continue;
      } else if(audio==Audio::Playing) {
        lock.unlock();
        const bool playing=device.playing();
        lock.lock();
        if(id==ticket && !playing) audio=Audio::Idle;
        if(id!=ticket) continue;
      }
      if(recording || audio==Audio::Playing) changed.wait_for(lock,std::chrono::milliseconds(10));
      else changed.wait(lock);
    }
  }

  // Keep the DLL alive until the OS has returned from any outstanding I/O.
  // No callback or solver shutdown waits for a speech endpoint.
  struct Task { std::shared_ptr<Link> link; uint64_t stamp; bool device; HMODULE pin; };
  static DWORD WINAPI worker(void* raw) {
    HMODULE pin=nullptr;
    {
      std::unique_ptr<Task> task(static_cast<Task*>(raw));
      pin=task->pin;
      auto& self=*task->link;
      try {
        if(task->device) {
          companion_audio::Device device;
          self.audioLoop(task->stamp,device);
        } else self.networkLoop(task->stamp);
      } catch(...) {
        std::lock_guard lock(self.mutex);
        if(task->stamp==self.generation) self.stopVoice();
      }
    }
    FreeLibraryAndExitThread(pin,0);
  }
  bool launch(bool device) {
    auto task=std::make_unique<Task>(Task{shared_from_this(),generation,device,nullptr});
    if(!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
        reinterpret_cast<LPCWSTR>(&worker),&task->pin)) return false;
    auto* arg=task.release();
    HANDLE h=CreateThread(nullptr,0,worker,arg,0,nullptr);
    if(!h) {FreeLibrary(arg->pin);delete arg;return false;}
    CloseHandle(h);
    return true;
  }
  void stopVoice() {
    ++generation;
    speech={};
    audioFailure(u8"语音线程不可用，仍可文字对话。");
  }
  void enable(Json config,const companion_speech::Config& voice) {
    if(closed || !dialog.enable(std::move(config))) return;
    speech=voice;
    if(!speech.asrModel.empty() || !speech.ttsModel.empty())
      if(!launch(true) || !launch(false)) stopVoice();
  }
};
} // namespace companion
