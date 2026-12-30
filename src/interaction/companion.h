#pragma once
#include <nlohmann/json.hpp>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <string>
#include <cstdint>

// One private solver pipe per grant. A new command replaces any unsent one.
// Epochs also discard a reply already in the return pipe when interrupted.
namespace companion {
inline std::atomic<uint64_t> captionUntil{0};
using Json = nlohmann::json;
inline const char* Diagnostic(const std::string& code) {
  if(code=="auth") return u8"聊天鉴权失败，请检查密钥。";
  if(code=="rate_limit") return u8"请求过于频繁，请稍后再试。";
  if(code=="timeout") return u8"聊天请求超时。";
  if(code=="config") return u8"请检查聊天地址、模型和密钥。仅允许 HTTPS 或本机 HTTP。";
  if(code=="invalid_reply") return u8"模型返回了无法使用的文字或动作。";
  if(code=="too_large" || code=="input") return u8"输入或回复超出限制。";
  if(code=="worker") return u8"对话服务未启动，请检查本机求解器文件。";
  return u8"聊天请求失败，请检查网络、服务地址和模型。";
}

struct Dialogue {
  std::string name, question, reply, error;
  uint64_t epoch=0, until=0;
  bool enabled=false, ready=false, thinking=false;
  Json pending;
  void command(const char* op) {
    pending={{"op",op},{"epoch",++epoch}};
    thinking=false;
    until=0;
    error.clear();
  }
  bool enable(Json config) {
    if(enabled) return false;
    // Reserve space for the tick envelope and camera. Keep the existing
    // nonblocking pipe limit and never overwrite a queued disable on error.
    if(config.dump().size()>3340) {
      error=u8"配置过长，请缩短角色设定。";
      return false;
    }
    name=config.value("name",std::string{});
    command("enable");
    pending["config"]=std::move(config);
    enabled=true;
    return true;
  }
  void disable() {
    const auto previous=epoch;
    *this={};
    epoch=previous;
    command("disable");
  }
  bool chat(const std::string& text) {
    if(!enabled || !ready || text.empty() || text.size()>1000 ||
       text.find_first_not_of(" \r\n\t")==std::string::npos) return false;
    command("chat");
    pending["text"]=question=text;
    thinking=true;
    return true;
  }
  void attach(Json& packet) {
    if(pending.is_null()) return;
    if(packet.dump().size()+pending.dump().size()+10>4096) return;
    packet["mind"]=std::move(pending);
  }
  bool receive(const Json& event,uint64_t now) {
    if(!enabled || event.value("epoch",uint64_t{})!=epoch) return false;
    const auto status=event.value("status",std::string{});
    thinking=status=="thinking";
    if(status=="error") {
      const auto code=event.value("code",std::string{});
      error=Diagnostic(code);
      if(code=="worker" || code=="config") ready=false;
    } else if(status=="ready") ready=true;
    else if(status=="interrupt") until=0;
    else if(status=="reply") {
      error.clear();
      const auto text=event.value("text",std::string{});
      if(!text.empty() && text.size()<=1000) {
        reply=text;
        until=now+4500+(std::min)(uint64_t{7500},uint64_t(text.size()*36));
        return true;
      }
    }
    return false;
  }
};
} // namespace companion
