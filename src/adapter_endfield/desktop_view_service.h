#pragma once
#include "interaction/desktop_view.h"

// FrameVrPass owns runtime admission through End. Only Begin and Reset
// may access binding state, while the caller holds the game pose lock.
namespace desktop_view_service {
using interaction::desktop::ViewPose;
static interaction::desktop::FreeView view;
struct SavedTransform {
  uint32_t handle=0;
  uintptr_t native=0;
  ViewPose local{};
};
static SavedTransform saved;

static void End() noexcept {
  if(!saved.handle) return;
  const auto old=saved;
  // No local position or rotation can escape this render, even on a failed
  // second write. Do not restore into a destroyed/recycled Unity object.
  bool ok=true;
  try {
    void *t=il2cpp_gchandle_get_target(old.handle);
    if(t && mmd_camera::NativeIdentity(t)==old.native && UnityObjAlive(t)) {
      bool pos=mmd_camera::Write(g_transform_set_localPosition,t,old.local.position);
      bool rot=mmd_camera::Write(g_transform_set_localRotation,t,old.local.rotation);
      if(!pos) pos=mmd_camera::Write(g_transform_set_localPosition,t,old.local.position);
      if(!rot) rot=mmd_camera::Write(g_transform_set_localRotation,t,old.local.rotation);
      ok=pos && rot;
    }
  } catch(...) { ok=false; }
  try { il2cpp_gchandle_free(old.handle); } catch(...) { ok=false; }
  saved={};
  if(!ok) {
    view.reset();
    Log("[DESKTOP] camera restore failed");
  }
}
static void Reset() {
  view.reset();
  auto &d=interaction_pose_service::s_binding.desktop;
  d.keys={};
  d.cameraActive=false;
}

static bool Begin(int frame) {
  if(saved.handle) return false;
  auto &s=interaction_pose_service::s_binding;
  auto &d=s.desktop;
  d.cameraActive=false;
  const auto input=d.keys;
  d.keys.yaw=d.keys.pitch=0;
  if(!d.enabled || !d.freeView || frame<0 || !s.control.grant || !s.local ||
     !interaction_pose_service::OnGameThread() ||
     !il2cpp_gchandle_new || !il2cpp_gchandle_get_target || !il2cpp_gchandle_free ||
     !g_transform_set_position || !g_transform_set_rotation ||
     !g_transform_set_localPosition || !g_transform_set_localRotation) {
    Reset();
    return false;
  }
  void *camera=nullptr,*t=nullptr;
  ViewPose base;
  SavedTransform old;
  if(!mmd_camera::Call(g_camera_get_main,nullptr,nullptr,&camera) || !UnityObjAlive(camera) ||
     !mmd_camera::Call(g_component_get_transform,camera,nullptr,&t) || !UnityObjAlive(t) ||
     !mmd_camera::Read(g_transform_get_localPosition,t,old.local.position) ||
     !mmd_camera::Read(g_transform_get_localRotation,t,old.local.rotation) || !old.local.valid() ||
     !mmd_camera::Read(g_transform_get_position,t,base.position) ||
     !mmd_camera::Read(g_transform_get_rotation,t,base.rotation)) {
    Reset();
    return false;
  }
  const double now=interaction::Now();
  old.native=mmd_camera::NativeIdentity(t);
  if(!old.native || !view.update(frame,now,s.control.grant,mmd_camera::NativeIdentity(camera),
                                 d.resetView,base,input) ||
     !(old.handle=il2cpp_gchandle_new(t,false))) {
    Reset();
    return false;
  }
  saved=old;
  struct Rollback {
    bool applied=false;
    ~Rollback() { if(!applied) { End(); Reset(); } }
  } guard;
  const auto &pose=view.pose();
  if(!mmd_camera::Write(g_transform_set_position,t,pose.position) ||
     !mmd_camera::Write(g_transform_set_rotation,t,pose.rotation)) return false;
  // Publish the overridden camera and the displayed rig as a single snapshot.
  // A failed capture may fall back to a different main camera. Reject it.
  interaction_pose_service::CaptureView(now,camera,true);
  const auto *snapshot=interaction_pose_service::CurrentView();
  if(!snapshot || !snapshot->manager || snapshot->at!=now) return false;
  d.resetView=false;
  d.cameraActive=true;
  guard.applied=true;
  return true;
}
} // namespace desktop_view_service
