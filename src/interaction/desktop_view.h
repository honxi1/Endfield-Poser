#pragma once
#include "math/quat_math.h"
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace interaction::desktop {
// Axes are held. Positive angular deltas look right/up, in radians per event.
struct Keys {
  float right=0, forward=0, up=0, yaw=0, pitch=0;
};

struct ViewPose {
  Vec3 position{};
  Quat rotation{};
  bool valid() const {
    const float n=QuatLen(rotation);
    return std::isfinite(position.x) && std::isfinite(position.y) &&
      std::isfinite(position.z) && n>.5f && n<1.5f;
  }
};

// A detached observation point. The game camera supplies the starting pose
// only. Advancing or turning never reads a player or writes a world root.
class FreeView {
  uint64_t grant_=0;
  uintptr_t camera_=0;
  int frame_=-1;
  double last_=0;
  float yaw_=0, pitch_=0;
  Quat roll_{};
  ViewPose pose_{};
  static Quat heading(float yaw,float pitch) {
    return Quat::AxisAngle({0,1,0},yaw)*Quat::AxisAngle({1,0,0},-pitch);
  }
public:
  const ViewPose &pose() const { return pose_; }
  void reset() { *this={}; }
  bool update(int frame,double now,uint64_t grant,uintptr_t camera,bool recenter,
              const ViewPose &base,Keys input) {
    if(!grant || !camera || frame<0 || !std::isfinite(now) || !base.valid() ||
       !std::isfinite(input.yaw) || !std::isfinite(input.pitch) ||
       !(std::abs(input.right)<=1 && std::abs(input.forward)<=1 && std::abs(input.up)<=1)) {
      reset();
      return false;
    }
    if(recenter || grant_!=grant || camera_!=camera || frame<frame_ || now<last_) {
      camera_=camera;
      grant_=grant;
      frame_=frame;
      last_=now;
      pose_={base.position,NormQ(base.rotation)};
      const Vec3 f=pose_.rotation*Vec3{0,0,1};
      const Vec3 r=pose_.rotation*Vec3{1,0,0};
      const float length=std::hypot(f.x,f.z);
      yaw_=length>1.e-5f?std::atan2(f.x,f.z):std::atan2(-r.z,r.x);
      pitch_=std::atan2(f.y,length);
      roll_=NormQ(Conj(heading(yaw_,pitch_))*pose_.rotation);
      return true;
    }
    if(frame==frame_) return true;
    frame_=frame;
    const double dt=now-last_;
    last_=now;
    // Do not integrate a long pause or replay a burst of stale mouse events.
    if(dt>.25) return true;
    if(input.yaw || input.pitch) {
      constexpr float limit=1.553343f; // 89 degrees
      yaw_=std::remainder(yaw_+input.yaw,6.28318530718f);
      if(input.pitch) pitch_=std::clamp(pitch_+input.pitch,-limit,limit);
      pose_.rotation=NormQ(heading(yaw_,pitch_)*roll_);
    }
    const Vec3 axes{input.right,input.up,input.forward};
    const float distance=1.6f*float(dt)/(std::max)(1.f,Len(axes));
    // Forward motion stays horizontal even when looking down at a hand.
    pose_.position=pose_.position+Quat::AxisAngle({0,1,0},yaw_)*(axes*distance);
    return pose_.valid();
  }
};
} // namespace interaction::desktop
