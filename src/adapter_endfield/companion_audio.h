#pragma once
#include <windows.h>
#include <mmeapi.h>
#include <string>
#include <string_view>
#include <utility>
#pragma comment(lib, "winmm.lib")

namespace companion_audio {
namespace detail {
inline constexpr WAVEFORMATEX mono(DWORD hz) {
    return {WAVE_FORMAT_PCM, 1, hz, hz*2, 2, 16, 0};
}
inline constexpr auto input = mono(16000), output = mono(24000);
inline constexpr DWORD captureSeconds = 15;
inline constexpr DWORD capacity = captureSeconds*input.nAvgBytesPerSec;
inline constexpr DWORD minimum = input.nAvgBytesPerSec/10; // 100 ms

inline bool playable(size_t bytes) {
    return bytes && bytes <= MAXDWORD && bytes%output.nBlockAlign == 0;
}

inline std::string wav(std::string_view pcm) {
    if (pcm.size()<minimum || pcm.size()>capacity || pcm.size()%input.nBlockAlign) return {};
    std::string result;
    result.reserve(44+pcm.size());
    // Windows PCM is little endian. The 16-byte PCM fmt chunk omits cbSize.
    static_assert(offsetof(WAVEFORMATEX,cbSize)==16);
    const auto word = [&](DWORD n) { result.append(reinterpret_cast<const char*>(&n),4); };
    result.append("RIFF");
    word(36+static_cast<DWORD>(pcm.size()));
    result.append("WAVEfmt ");
    word(16);
    result.append(reinterpret_cast<const char*>(&input),16);
    result.append("data");
    word(static_cast<DWORD>(pcm.size()));
    result.append(pcm.data(),pcm.size());
    return result;
}
} // namespace detail

// Single audio worker. No callback, background capture or device open on
// construction. A single, never-requeued input buffer limits even a late poll.
class Device final {
    HWAVEIN mic_ = nullptr;
    HWAVEOUT speaker_ = nullptr;
    WAVEHDR header_{};
    std::string samples_;
    ULONGLONG started_ = 0;

    void bindBuffer() {
        header_ = {};
        header_.lpData = samples_.data();
        header_.dwBufferLength = static_cast<DWORD>(samples_.size());
    }
    bool done() const {
        // WinMM sets WHDR_DONE asynchronously when returning the buffer.
        const volatile WAVEHDR& live = header_;
        return (live.dwFlags & WHDR_DONE)!=0;
    }
    DWORD stopInput() {
        // Reset returns even a partially filled buffer, unlike waiting for DONE.
        bool ok = waveInReset(mic_)==MMSYSERR_NOERROR;
        const DWORD bytes = header_.dwBytesRecorded;
        if (header_.dwFlags & WHDR_PREPARED)
            ok &= waveInUnprepareHeader(mic_,&header_,sizeof(header_))==MMSYSERR_NOERROR;
        ok &= waveInClose(mic_)==MMSYSERR_NOERROR;
        mic_ = nullptr;
        return ok && bytes<=samples_.size() ? bytes : 0;
    }
    void discard() {
        if (!samples_.empty()) SecureZeroMemory(samples_.data(),samples_.size());
        std::string{}.swap(samples_);
        header_ = {};
    }

public:
    Device() = default;
    Device(const Device&) = delete;
    Device& operator=(const Device&) = delete;
    ~Device() { cancel(); }

    bool begin() {
        if (mic_) return false;
        cancel(); // Interrupt any reply before enabling the microphone.
        samples_.resize(detail::capacity);
        bindBuffer();
        if (waveInOpen(&mic_,WAVE_MAPPER,&detail::input,0,0,CALLBACK_NULL)!=MMSYSERR_NOERROR) {
            mic_ = nullptr;
            discard();
            return false;
        }
        started_ = GetTickCount64();
        if (waveInPrepareHeader(mic_,&header_,sizeof(header_))!=MMSYSERR_NOERROR ||
            waveInAddBuffer(mic_,&header_,sizeof(header_))!=MMSYSERR_NOERROR ||
            waveInStart(mic_)!=MMSYSERR_NOERROR) {
            cancel();
            return false;
        }
        return true;
    }
    bool full() const {
        return mic_ && (done() || GetTickCount64()-started_>=detail::captureSeconds*1000);
    }
    std::string finish() {
        if (!mic_) return {};
        const DWORD bytes = stopInput();
        auto result = detail::wav({samples_.data(),bytes});
        discard();
        return result;
    }
    void cancel() {
        if (mic_) stopInput();
        if (speaker_) {
            waveOutReset(speaker_);
            if (header_.dwFlags & WHDR_PREPARED)
                waveOutUnprepareHeader(speaker_,&header_,sizeof(header_));
            waveOutClose(speaker_);
            speaker_ = nullptr;
        }
        discard();
    }
    bool play(const std::string& pcm) {
        if (mic_ || !detail::playable(pcm.size())) return false;
        cancel();
        samples_ = pcm; // WinMM borrows these bytes until completion or reset.
        bindBuffer();
        if (waveOutOpen(&speaker_,WAVE_MAPPER,&detail::output,0,0,CALLBACK_NULL)!=MMSYSERR_NOERROR) {
            speaker_ = nullptr;
            discard();
            return false;
        }
        if (waveOutPrepareHeader(speaker_,&header_,sizeof(header_))!=MMSYSERR_NOERROR ||
            waveOutWrite(speaker_,&header_,sizeof(header_))!=MMSYSERR_NOERROR) {
            cancel();
            return false;
        }
        return true;
    }
    bool playing() {
        if (speaker_ && done()) cancel();
        return speaker_!=nullptr;
    }
};
} // namespace companion_audio
