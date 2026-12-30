#pragma once
#include "adapter_endfield/companion_panel_settings.h"
#include "adapter_endfield/companion_session.h"
#include "imgui.h"

namespace companion {
inline void Configure(Link& link) {
  static Settings cfg;
  constexpr auto secret=ImGuiInputTextFlags_Password|ImGuiInputTextFlags_NoUndoRedo;
  ImGui::TextDisabled(u8"OpenAI 兼容接口 · 设置仅本次游戏有效");
  if(ImGui::Button(u8"使用 DeepSeek Flash")) cfg.deepSeekFlash();
  if(cfg.hasCustom()) {
    ImGui::SameLine();
    if(ImGui::Button(u8"恢复自定义")) cfg.restoreCustom();
  }
  ImGui::TextDisabled(u8"切换聊天地址后需重新填写聊天密钥");
  ImGui::PushItemWidth(-ImGui::GetFontSize()*5.5f);
  if(ImGui::InputTextWithHint(u8"聊天地址","https://.../v1",cfg.url,sizeof(cfg.url)))
    cfg.addressChanged();
  ImGui::InputText(u8"聊天模型",cfg.model,sizeof(cfg.model));
  ImGui::InputText(u8"聊天密钥",cfg.key,sizeof(cfg.key),secret);
  ImGui::InputTextWithHint(u8"角色名",u8"同行伙伴",link.name,sizeof(link.name));
  ImGui::InputTextMultiline(u8"角色卡",link.persona,sizeof(link.persona),ImVec2(0,ImGui::GetTextLineHeight()*4.5f));
  ImGui::Checkbox(u8"按住说话和 AI 朗读",&cfg.useSpeech);
  if(cfg.useSpeech) {
    if(ImGui::InputTextWithHint(u8"语音地址","https://.../v1",cfg.service,sizeof(cfg.service)))
      SecureZeroMemory(cfg.secret,sizeof(cfg.secret));
    ImGui::InputText(u8"语音密钥",cfg.secret,sizeof(cfg.secret),secret);
    ImGui::InputText(u8"识别模型",cfg.asr,sizeof(cfg.asr));
    ImGui::InputText(u8"合成模型",cfg.tts,sizeof(cfg.tts));
    ImGui::InputText(u8"音色",cfg.voice,sizeof(cfg.voice));
    ImGui::TextWrapped(u8"语音服务会收到按住后松开发送的录音和待朗读的回复。留空对应模型可单独关闭。");
  }
  ImGui::PopItemWidth();
  ImGui::TextWrapped(u8"开启后，聊天服务会收到角色卡、对话和触碰、牵手、摔倒等事件摘要。主动回应也会产生请求。");
  const bool valid=cfg.url[0] && cfg.model[0] && (!cfg.useSpeech ||
    (cfg.service[0] && (cfg.asr[0] || cfg.tts[0]) && (!cfg.tts[0] || cfg.voice[0])));
  ImGui::BeginDisabled(!valid);
  if(ImGui::Button(u8"为当前角色开启对话")) {
    companion_speech::Config voice;
    if(cfg.useSpeech) voice={cfg.service,cfg.secret,cfg.asr,cfg.tts,cfg.voice};
    link.enable({{"baseUrl",cfg.url},{"model",cfg.model},{"key",cfg.key},
                 {"name",link.name},{"persona",link.persona}},voice);
  }
  ImGui::EndDisabled();
  ImGui::SameLine();
  if(ImGui::Button(u8"清空设置")) {
    SecureZeroMemory(&cfg,sizeof(cfg));
    SecureZeroMemory(link.name,sizeof(link.name));
    SecureZeroMemory(link.persona,sizeof(link.persona));
  }
}

inline void Panel(Link& link) {
  if(!ImGui::TreeNode(u8"角色对话与语音")) return;
  std::lock_guard lock(link.mutex);
  ImGui::PushID(&link);
  const auto& d=link.dialog;
  if(!link.closed && !d.enabled) Configure(link);
  else if(!link.closed) {
    const auto a=link.audio;
    ImGui::TextDisabled("%s",a==Audio::Held?u8"正在录音 · 松开发送，移开松手取消":
      a==Audio::Transcribing?u8"正在识别…":a==Audio::Synthesizing?u8"正在合成语音…":
      a==Audio::Playing?u8"AI 朗读中":d.thinking?u8"正在想怎么回答…":
      d.ready?u8"对话已开启":d.error.empty()?u8"正在启动…":u8"请关闭对话后修改设置");
    if(!d.question.empty()) ImGui::TextWrapped(u8"你　%s",d.question.c_str());
    if(!d.reply.empty()) ImGui::TextWrapped(u8"%s　%s",d.name.empty()?u8"同行伙伴":d.name.c_str(),d.reply.c_str());
    ImGui::BeginDisabled(!d.ready);
    ImGui::SetNextItemWidth(-ImGui::GetFontSize()*4);
    const bool enter=ImGui::InputTextWithHint("##companion-chat",u8"和她说点什么…",link.draft,
        sizeof(link.draft),ImGuiInputTextFlags_EnterReturnsTrue);
    ImGui::SameLine();
    if((ImGui::Button(u8"发送") || enter) && link.send(link.draft))
      SecureZeroMemory(link.draft,sizeof(link.draft));
    if(!link.speech.asrModel.empty()) {
      const HWND fg=GetForegroundWindow();
      const bool focused=(fg==g_gameHwnd || fg==g_guiHwnd) && !IsIconic(g_gameHwnd);
      const bool sent=ImGui::Button(u8"按住说话 · 15 秒");
      if(focused && ImGui::IsItemActivated() && ImGui::IsMouseDown(0)) link.press(g_gameHwnd,g_guiHwnd);
      if(link.audio==Audio::Held) {
        if(focused && ImGui::IsItemActive() && ImGui::IsMouseDown(0))
          link.heartbeat=GetTickCount64();
        else link.release(focused && sent && ImGui::IsMouseReleased(0));
      }
      ImGui::SameLine();
    }
    if(ImGui::Button(u8"打断")) link.interrupt();
    ImGui::EndDisabled();
    ImGui::SameLine();
    if(ImGui::Button(u8"关闭对话")) link.disable();
  }
  if(!d.error.empty()) ImGui::TextWrapped("%s",d.error.c_str());
  if(!link.voiceError.empty()) ImGui::TextWrapped("%s",link.voiceError.c_str());
  ImGui::PopID();
  ImGui::TreePop();
}

inline void Caption(Link& link) {
  if(!captionUntil.load()) return;
  std::string text;
  {
    std::lock_guard lock(link.mutex);
    const auto& d=link.dialog;
    if(!d.enabled || GetTickCount64()>=d.until) return;
    text=d.name.empty()?d.reply:d.name+u8"　"+d.reply;
  }
  const auto screen=ImGui::GetIO().DisplaySize;
  const float font=ImGui::GetFontSize(), wrap=(std::min)(font*34,screen.x*.70f);
  if(wrap<=0) return;
  const auto size=ImGui::CalcTextSize(text.c_str(),nullptr,false,wrap);
  const ImVec2 pos((screen.x-size.x)*.5f,screen.y*.84f-size.y);
  auto* draw=ImGui::GetBackgroundDrawList();
  draw->AddRectFilled({pos.x-font,pos.y-font*.5f},{pos.x+size.x+font,pos.y+size.y+font*.5f},
                      IM_COL32(12,17,26,214),font*.45f);
  draw->AddText(ImGui::GetFont(),font,pos,IM_COL32_WHITE,text.c_str(),nullptr,wrap);
}
} // namespace companion
