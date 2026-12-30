#pragma once
#include <windows.h>
#include <cstring>

namespace companion {
// Only the live edit buffers contain credentials. The optional return path
// from the preset retains the two non-secret fields for this process only.
struct Settings {
  char url[384]{},model[128]{},key[512]{};
  char service[384]{},secret[512]{},asr[128]{},tts[128]{},voice[128]{};
  bool useSpeech=false;
  char customUrl[sizeof(url)]{},customModel[sizeof(model)]{};

  void addressChanged() { SecureZeroMemory(key,sizeof(key)); }
  void selectChat(const char* address,const char* id) {
    if(std::strcmp(url,address)) addressChanged();
    strcpy_s(url,address);
    strcpy_s(model,id);
  }
  void deepSeekFlash() {
    constexpr auto address="https://api.deepseek.com";
    constexpr auto id="deepseek-flash";
    if(!std::strcmp(url,address) && !std::strcmp(model,id)) return;
    strcpy_s(customUrl,url);
    strcpy_s(customModel,model);
    selectChat(address,id);
  }
  bool hasCustom() const { return customUrl[0] || customModel[0]; }
  void restoreCustom() {
    if(!hasCustom()) return;
    selectChat(customUrl,customModel);
    SecureZeroMemory(customUrl,sizeof(customUrl));
    SecureZeroMemory(customModel,sizeof(customModel));
  }
};
} // namespace companion
