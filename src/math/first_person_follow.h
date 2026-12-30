#pragma once
#include "math/quat_math.h"
#include <cstdint>
namespace first_person_math {
inline bool ValidRotation(Quat q) {
  return std::isfinite(q.x)&&std::isfinite(q.y)&&std::isfinite(q.z)&&std::isfinite(q.w)&&
         std::isfinite(DotQ(q,q))&&DotQ(q,q)>.25f;
}
class HeadFollow {
public:
  void reset() {}
  bool solve(bool follow,uint64_t,const void *head,const void *camera,const void *actor,
             Quat headRotation,Quat gameRotation,float pitch,Quat &out,
             Quat calibratedBias=Quat{},float yaw=0,float roll=0) {
    if(!std::isfinite(pitch)||!std::isfinite(yaw)||!std::isfinite(roll))return false;
    Quat q;
    if(follow) {
      if(!head||!camera||!actor||!ValidRotation(headRotation)||!ValidRotation(calibratedBias))return false;
      q=NormQ(headRotation*calibratedBias);
    } else {
      if(!ValidRotation(gameRotation))return false;
      q=NormQ(gameRotation);
    }
    const float radians=3.14159265358979f/180.f;
    out=NormQ(q*Quat::AxisAngle({0,1,0},yaw*radians)*
              Quat::AxisAngle({1,0,0},pitch*radians)*Quat::AxisAngle({0,0,1},roll*radians));
    return true;
  }
};

// Frame-rate independent filtering, owned only by the camera callback.
// Identity changes and teleports start immediately at the new target.
class PoseSmoothing {
  const void *actor_=nullptr,*head_=nullptr,*camera_=nullptr;
  uint64_t generation_=0;
  double time_=0;
  Vec3 position_{};
  Quat rotation_{};
  bool valid_=false;
public:
  void reset(){valid_=false;}
  bool solve(uint64_t generation,const void *actor,const void *head,const void *camera,
             double now,float seconds,bool smoothRotation,Vec3 &position,Quat &rotation) {
    if(!actor||!head||!camera||!std::isfinite(now)||!std::isfinite(seconds)||seconds<0||
       !std::isfinite(position.x)||!std::isfinite(position.y)||!std::isfinite(position.z)||
       !ValidRotation(rotation)) {reset();return false;}
    const double dt=now-time_;
    const bool fresh=!valid_||generation_!=generation||actor_!=actor||head_!=head||camera_!=camera||
                     dt<0||dt>.5||Len(position-position_)>2.f||seconds==0;
    if(fresh) {
      position_=position;rotation_=NormQ(rotation);
      actor_=actor;head_=head;camera_=camera;generation_=generation;valid_=true;
    } else {
      const float alpha=float(-std::expm1(-dt/double(seconds)));
      position_=position_+(position-position_)*alpha;
      rotation_=smoothRotation?Quat::Slerp(rotation_,NormQ(rotation),alpha):NormQ(rotation);
    }
    time_=now;position=position_;rotation=rotation_;return true;
  }
  bool solveAttached(uint64_t generation,const void *actor,const void *head,const void *camera,
                     double now,float seconds,bool smoothRotation,Vec3 rootPosition,Quat rootRotation,
                     Vec3 &position,Quat &rotation) {
    if(!ValidRotation(rootRotation)||!std::isfinite(rootPosition.x)||
       !std::isfinite(rootPosition.y)||!std::isfinite(rootPosition.z)) {reset();return false;}
    const Quat root=NormQ(rootRotation);
    // Filter head movement relative to the body, never the body's world travel.
    Vec3 local=Conj(root)*(position-rootPosition);
    if(!solve(generation,actor,head,camera,now,seconds,smoothRotation,local,rotation))return false;
    position=rootPosition+root*local;return true;
  }
};

} // namespace first_person_math
