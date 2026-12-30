#pragma once
#include "desktop_view_service.h"
#include "desktop_hand_icon.h"

// Under the admitted game callback and pose lock. The worker only transfers
// landmark samples. Never write bones from an input or overlay thread.
namespace desktop_pose_service {
using interaction_pose_service::s_binding;
using interaction::grab::Event;
using interaction::grab::Phase;
static bool rendering=false;
static std::atomic<bool> guiHovered{false};
static bool Publish(const Event &e) {
  auto &s=s_binding;
  if(e.phase==Phase::Start && !vr_pose_service::SquadMember(s.animator)) return false;
  if(!s.local || e.grant!=s.control.grant || !s.local->bus.grabs.push(e)) return false;
  if(e.phase==Phase::Start) { ++s.grabStarts; ++s.desktop.holds; }
  return true;
}
static void Release() {
  auto &s=s_binding;
  auto &d=s.desktop;
  d.hands.reset(interaction::Now(),Publish);
  if(s.local && d.sensed.grant) s.local->perception.publish({});
  d.sensed={};
  d.tracking=false;
}
static bool Allowed() {
  return g_pluginEnabled && g_editorEnabled && !poser_close::Closing() && poser_agreement::Allowed() &&
    interaction_pose_service::OnGameThread() && !CharacterSwitchInProgress() &&
    !FirstPersonView() && !mmd_camera::VrSessionActive() &&
    !poser_recording::busy && !MmdSquadBusy() && !MmdOwnsCurrentActor() &&
    interaction_overlay::Focused() && vr_pose_service::LocalGrant() && s_binding.desktop.member;
}
static bool FreeCamera() {
  return !mmd_camera::fixedEnabled && !mmd_camera::desiredActive && !mmd_camera::lease.camera;
}
static bool Begin(int frame) {
  if(rendering) return false;
  auto &s=s_binding;
  auto &d=s.desktop;
  if(!d.enabled) return vr_pose_service::Begin(frame);
  if(!d.freeView || !Allowed() || !FreeCamera()) {
    desktop_view_service::Reset();
    return false;
  }
  if(interaction::Now()-d.inputAt>.12 || GetForegroundWindow()!=g_guiHwnd) d.keys={};
  rendering=desktop_view_service::Begin(frame);
  return rendering;
}
static void End() {
  if(rendering) {
    desktop_view_service::End();
    rendering=false;
  } else vr_pose_service::End();
}
static void Maintain() {
  auto &s=s_binding;
  auto &d=s.desktop;
  const double now=interaction::Now();
  if(g_desktopFocusLost.exchange(false) && d.enabled && d.freeView) {
    d.freeView=false;
    d.focusLost=true;
  }
  if(d.enabled && now>=d.checkAt) {
    d.checkAt=now+.25;
    d.member=interaction_pose_service::OnGameThread() && !CharacterSwitchInProgress() &&
      vr_pose_service::LocalGrant() && vr_pose_service::SquadMember(s.animator);
  }
  if(d.cameraActive && (!d.enabled || !d.freeView || d.resetView || !Allowed())) {
    Release();
    s.view.at=0;
    desktop_view_service::Reset();
  }
  if(!d.enabled || !Allowed()) {
    if(s.local && s.local->useDesktop.exchange(false)) Release();
    if(d.enabled && !interaction_overlay::Focused()) d.freeView=false;
    d.online=false;
    d.vision={};
    desktop_view_service::Reset();
    g_desktopHudUntil=0;
    g_desktopViewUntil=0;
    return;
  }
  if(s.vrSample>=0 || s.vrGrip.active()) vr_pose_service::DropSample();
  const auto ms=GetTickCount64();
  s.local->useDesktop=true;
  s.local->vision.read(d.vision);
  d.online=d.vision.fresh(ms);
  g_desktopHudUntil=ms+250;
  const auto *frame=interaction_pose_service::CurrentView();
  if(!d.freeView || !FreeCamera() || !frame) desktop_view_service::Reset();
  g_desktopViewUntil=d.cameraActive ? ms+250 : 0;
  RECT rect{};
  const bool mouseTouch=s.local->engine && s.touchOnly && interaction_overlay::AltHeld() && !d.hands.active();
  if(mouseTouch || !d.online || !frame || (d.freeView && (!d.cameraActive || d.resetView)) ||
      !GetClientRect(g_gameHwnd,&rect) || interaction_overlay::grip.index>=0 ||
      g_inputWantsText.load()) {
    Release();return;
  }
  interaction::desktop::Scene scene{};
  scene.now=now;scene.ms=ms;scene.grant=s.control.grant;
  scene.camera=frame->camera(float(rect.right),float(rect.bottom));
  scene.basis=s.visual.sourceToWorld;
  const auto &rig=s.mapper.profile();
  const int count=interaction::grab::HandleCount(bool(s.local));
  for(int i=0;i<count;++i) {
    const int j=rig.roles[interaction_overlay::handles[i].role];
    if(j>=0 && j<int(s.bones.size()) && j<int(frame->points.size()) && s.bones[j].pose.ownsRotation() &&
       !interaction_pose_service::Locked(s.bones[j].transform)) scene.joints[i]=frame->points[j];
  }
  d.hands.step(scene,d.vision,interaction_overlay::nextId,Publish);
  d.tracking=d.hands.cursors[0].visible || d.hands.cursors[1].visible;
  auto &p=d.sensed;
  p.grant=scene.grant;
  p.at=now;
  p.notice=d.hands.notice;
  p.looking.reset();
  p.observer.reset();
  if(d.vision.head()) {
    const int hip=rig.roles[0];
    if(hip>=0 && hip<int(frame->points.size()) && frame->points[hip])
      p.observer=d.anchor.sample(d.vision,frame->view,*frame->points[hip],scene.basis);
    if(d.vision.flags&interaction::desktop::Vision::FacingKnown)
      p.looking=bool(d.vision.flags&interaction::desktop::Vision::Facing);
  }
  if(d.hands.active()) p.touchId=0;
  else if(d.hands.touch>=0) {
    p.touch=d.hands.touch;
    p.touchAt=now;
    p.touchId=++d.touches;
  }
  s.local->perception.publish(p);
}

// Called from DrawPoserGuiJob, while the GUI thread has yielded its ImGui context.
static void Draw() {
  auto &s=s_binding;
  auto &d=s.desktop;
  if(!d.enabled || !s.local || !interaction_overlay::Focused() || s.poseSession.releasing()) {
    guiHovered.store(false,std::memory_order_relaxed);
    return;
  }
  auto &io=ImGui::GetIO();
  guiHovered.store(ImGui::IsWindowHovered(ImGuiHoveredFlags_AnyWindow) || io.WantCaptureMouse,std::memory_order_relaxed);
  d.keys={};
  if(d.freeView && !g_inputWantsText.load() && !io.WantTextInput) {
    auto down=[](int key){return (GetAsyncKeyState(key)&0x8000)!=0;};
    if(down(VK_ESCAPE)) {
      d.freeView=false;d.resetView=true;
      Release();
    } else if(GetForegroundWindow()==g_guiHwnd && !interaction_overlay::AltHeld() &&
              !down(VK_CONTROL) && !down(VK_SHIFT)) {
      d.inputAt=interaction::Now();
      d.keys.forward=float(down(VK_UP)-down(VK_DOWN));
      d.keys.right=float(down(VK_RIGHT)-down(VK_LEFT));
      d.keys.up=float(down(VK_PRIOR)-down(VK_NEXT));
      if(!io.WantCaptureMouse && ImGui::IsMouseDragging(ImGuiMouseButton_Right,1.f)) {
        d.keys.yaw=std::clamp(io.MouseDelta.x*.004f,-.24f,.24f);
        d.keys.pitch=std::clamp(-io.MouseDelta.y*.004f,-.24f,.24f);
      }
    }
  }
  const auto *frame=interaction_pose_service::CurrentView();
  if(!frame || !d.tracking || !d.vision.fresh(GetTickCount64())) return;
  auto *draw=ImGui::GetBackgroundDrawList();
  const float scale=std::clamp(io.DisplaySize.y/1080.f,.75f,1.8f);
  const auto camera=frame->camera(io.DisplaySize.x,io.DisplaySize.y);
  const ImU32 shade=IM_COL32(15,22,31,220);
  const int count=interaction::grab::HandleCount(bool(s.local));
  const bool hideMarkers=s.local->engine && (s.touchOnly || interaction_overlay::grip.index>=0);
  for(int i=0;!hideMarkers && i<count;++i) {
    const bool hot=i==d.hands.notice || i==d.hands.part();
    if(!hot) continue;
    const int j=s.mapper.profile().roles[interaction_overlay::handles[i].role];
    ImVec2 pos;
    if(j<0 || j>=int(s.bones.size()) || !s.bones[j].pose.ownsRotation() ||
       interaction_pose_service::Locked(s.bones[j].transform) ||
       !frame->project(j,camera.width,camera.height,pos.x,pos.y)) continue;
    const float size=17.f*scale;
    const ImU32 gold=IM_COL32(255,226,128,254);
    draw->AddCircle(pos,size,shade,28,4.f*scale);
    draw->AddCircle(pos,size,gold,28,2.f*scale);
    const char *label=interaction_overlay::handles[i].label;
    const auto text=ImGui::CalcTextSize(label);
    const ImVec2 lp{pos.x-text.x*.5f,pos.y-size-text.y-8.f*scale};
    draw->AddRectFilled({lp.x-6.f*scale,lp.y-3.f*scale},{lp.x+text.x+6.f*scale,lp.y+text.y+3.f*scale},shade,5.f*scale);
    draw->AddText(lp,gold,label);
  }
  const double now=interaction::Now();
  const bool alt=interaction_overlay::AltHeld();
  for(int i=0;i<2;++i) {
    const auto &p=d.hands.cursors[i];
    if(!p.visible) continue;
    const ImVec2 pos{d.vision.palms[i].x*camera.width,d.vision.palms[i].y*camera.height};
    const ImU32 ink=i?IM_COL32(255,168,79,255):IM_COL32(70,223,244,255);
    const bool held=d.hands.hand()==i;
    const bool hover=!p.closed && !d.hands.active() && p.nearPart>=0;
    desktop_hand_icon::Draw(*draw,pos,scale,i==1,p.closed,hover,held);
    if(held) {
      if(d.hands.liftPending() || d.hands.liftLocked()) {
        const float ring=18.f*scale;
        const ImU32 gold=IM_COL32(255,226,128,254);
        draw->AddCircle(pos,ring,shade,36,5.f*scale);
        if(d.hands.liftLocked()) {
          draw->AddCircle(pos,ring,gold,36,3.f*scale);
        } else if(const float f=d.hands.liftProgress(now); f>0) {
          constexpr float pi=3.14159265f;
          draw->PathArcTo(pos,ring,-.5f*pi,(2*f-.5f)*pi,36);
          draw->PathStroke(gold,3.f*scale);
        }
      }
      const char *tag=d.hands.liftLocked()?u8"已锁定":
        (d.hands.part()>=0?interaction_overlay::handles[d.hands.part()].label:u8"牵手");
      const ImVec2 text=ImGui::CalcTextSize(tag);
      const ImVec2 origin{pos.x-text.x*.5f,pos.y+23*scale};
      draw->AddText({origin.x+1,origin.y+1},shade,tag);
      draw->AddText(origin,d.hands.liftLocked()?IM_COL32(255,226,128,254):ink,tag);
    }
    if(alt) {
      const char *clutch=u8"定锚中 · 松开 Alt 续控";
      const ImVec2 text=ImGui::CalcTextSize(clutch);
      const ImVec2 origin{pos.x-text.x*.5f,pos.y+(held?39:23)*scale};
      draw->AddText({origin.x+1,origin.y+1},shade,clutch);
      draw->AddText(origin,IM_COL32(255,226,128,254),clutch);
    }
  }
}
} // namespace desktop_pose_service
