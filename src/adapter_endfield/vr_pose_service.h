#pragma once
#ifndef POSER_DESKTOP_ONLY
#include "vr_sample.h"
#endif

// Only called by the verified game callback under the pose lock. The layer
// supplies a free viewpoint and tracked hands. The selected actor uses the same
// solver, pose, foot contacts and cloth path as a local mouse interaction.
namespace vr_pose_service {
using namespace interaction::grab;
using interaction_pose_service::s_binding;
// All squad slots are eligible, including the currently controlled actor.
static bool SquadMember(void *animator) {
  if(!animator || !g_mainCharEntity || g_mainCharEntity!=g_captureEntity) return false;
  const auto squad=poser_squad::Read();
  if(!squad.valid) return false;
  for(int i=0;i<squad.count;++i)
    if(squad.members[i].entity==g_mainCharEntity && squad.members[i].animator==animator) return true;
  return false;
}
static uint64_t LocalGrant() {
  const auto &s=s_binding;
  if(!interaction_pose_service::LocalActor() || !s.control.grab || s.poseSession.releasing() || !s.poseSession.displayed() ||
     s.preparing || s.freeze.released || s.local->bus.accepting.load()!=s.control.grant ||
     s.local->bus.connected.load()!=s.control.session || !interaction_pose_service::SameActor() ||
     !g_mainCharEntity || g_mainCharEntity!=g_captureEntity) return 0;
  return s.control.grant;
}
#ifdef POSER_DESKTOP_ONLY
// The desktop free camera shares the render bracket and actor checks above.
// Never discover a VR layer or acquire controller input in this build.
static bool Begin(int) { return false; }
static void End() {}
static void DropSample() {}
static void Maintain() {}
#else
static efvr_link::BeginFn beginPass=nullptr;
static efvr_link::EndFn endPass=nullptr;
static bool inside=false;
static bool Connected() {
  static ULONGLONG next=0;
  if(beginPass) return true;
  const auto now=GetTickCount64();
  if(now<next) return false;
  next=now+2000;
  HMODULE module=nullptr;
  // Never load a module by search path. Retain one reference for the lifetime
  // of the process so the paired restore cannot race a layer unload.
  if(!GetModuleHandleExW(0,L"efvr_layer_live.dll",&module)) return false;
  auto begin=reinterpret_cast<efvr_link::BeginFn>(GetProcAddress(module,"EFVR_PoserBeginV2"));
  auto end=reinterpret_cast<efvr_link::EndFn>(GetProcAddress(module,"EFVR_PoserEndV2"));
  if(!begin || !end) { FreeLibrary(module); return false; }
  beginPass=begin;
  endPass=end;
  Log("[VR] EndfieldVR Poser link v2 ready");
  return true;
}
static bool Publish(const Event &e) {
  auto &s=s_binding;
  if(!s.local || e.grant!=s.control.grant || !s.local->bus.grabs.push(e)) return false;
  if(e.phase==Phase::Start) {
    ++s.grabStarts;
    ++s.vrStarts;
    Log("[VR] hold %s",Name(e.part));
  } else if(e.phase==Phase::End) Log("[VR] release cancelled=%d",int(e.cancelled));
  return true;
}
static void DropSample() {
  auto &s=s_binding;
  const double now=interaction::Now();
  if(s.vrSample>=0 && s.local) s.local->vrViews.publish({now});
  s.vrSample=-1;
  s.vrTracked=false;
  s.vrGrip.cancel(now,Publish);
}
static void Maintain() {
  const auto &s=s_binding;
  if(s.vrSample>=0 && (!s.local || s.poseSession.releasing() || interaction::Now()-s.vrSample>.25))
    DropSample();
}
static void Sample(const efvr_link::Frame &pass,int frame,uint64_t grant,void *actor) {
  auto &s=s_binding;
  VrFrame f;
  Vec3 center;
  if(actor!=s.animator || !Decode(pass,frame,grant,center,f) || grant!=LocalGrant())
    return DropSample();
  f.now=interaction::Now();
  f.basis=s.visual.sourceToWorld;
  f.mouseBusy=interaction_overlay::grip.index>=0;
  if(((f.flags[0]|f.flags[1])&VrFrame::Pressed) && !SquadMember(actor)) return DropSample();
  // Sample the actual displayed hips before render restore. Never derive
  // attention from the alternating eye camera or mutate the desktop overlay.
  Vec3 hips;
  if(!UnityObjAlive(s.visual.hips) || !mmd_camera::Read(g_transform_get_position,s.visual.hips,hips))
    return DropSample();
  s.local->vrViews.publish({f.now,interaction::observer::fromWorldOffset(center-hips,f.basis)});
  s.vrSample=f.now;
  s.vrTracked=((f.flags[0]|f.flags[1])&VrFrame::Valid)!=0;
  for(int i=0;i<2;++i) {
    const int idx=s.mapper.profile().roles[interaction_overlay::handles[i].role];
    if(idx<0 || idx>=int(s.bones.size())) continue;
    const auto &bone=s.bones[idx];
    if(!bone.pose.ownsRotation() || !UnityObjAlive(bone.transform) || interaction_pose_service::Locked(bone.transform)) continue;
    f.valid[i]=mmd_camera::Read(g_transform_get_position,bone.transform,f.wrist[i]);
  }
  s.vrGrip.update(f,interaction_overlay::nextId,Publish);
}
static void End() {
  if(!inside) return;
  try { endPass(); } catch(...) { Log("[VR] restore failed"); }
  inside=false;
}
static bool Begin(int frame) {
  if(inside || !g_pluginEnabled || !Connected()) return false;
  auto &s=s_binding;
  if(!poser_agreement::Allowed() || poser_close::Closing() || FirstPersonView() ||
     !interaction_pose_service::OnGameThread() || mmd_camera::vrSession.active(GetTickCount64()) ||
     CharacterSwitchInProgress() || poser_recording::busy || MmdSquadBusy() || MmdOwnsCurrentActor()) {
    DropSample();
    return false;
  }
  efvr_link::Frame pass;
  pass.unityFrame=frame;
  void *const actor=s.animator;
  const auto grant=LocalGrant();
  // Verify membership before the first sample, periodically while viewing,
  // and again on a press. The scene editor can also select non-squad actors.
  static uint64_t checkedGrant=0;
  static double checkAt=0;
  static bool member=false;
  const double now=interaction::Now();
  if(grant && (grant!=checkedGrant || now>=checkAt)) {
    checkedGrant=grant;
    checkAt=now+.25;
    member=SquadMember(actor);
  }
  const auto admitted=pass.grant=member?grant:0;
  inside=true;
  try {
    if(!beginPass(&pass)) {
      inside=false;
      DropSample();
      return false;
    }
    if(s.local) Sample(pass,frame,admitted,actor);
    return true;
  } catch(...) { End(); DropSample(); throw; }
}
#endif
} // namespace vr_pose_service
