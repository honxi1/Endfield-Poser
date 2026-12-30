#pragma once
#include "math/mmd_retarget.h"

namespace camera_forearm {
struct Binding {std::array<int,2> helpers{-1,-1};std::array<Vec3,2> axes{};};
inline Binding BindSegment(const mmd::RetargetProfile &p,int startRole,int endRole,
                          const char *armSuffix,const char *helperStem) {
  Binding result;const int start=p.roles[startRole],end=p.roles[endRole];
  if(start<0||end<0)return result;
  const auto key=mmd::ArmBoneKey(p.bones[start].name);
  const std::string suffix=armSuffix;
  if(key.size()<=suffix.size()||key.compare(key.size()-suffix.size(),suffix.size(),suffix))return result;
  const std::string helper=key.substr(0,key.size()-suffix.size())+helperStem;
  const Vec3 axis=p.bones[end].restPos-p.bones[start].restPos;
  const float length=Len(axis);if(length<1e-5f)return result;
  auto below=[&](int child,int ancestor){for(int n=0;child>=0&&n<128;++n,child=p.bones[child].parent)if(child==ancestor)return true;return false;};
  int parent=start;float previous=-1;
  for(int link=0;link<2;++link) {
    int found=-1;
    for(int i=0;i<int(p.bones.size());++i)if(p.bones[i].parent==parent&&mmd::ArmBoneKey(p.bones[i].name)==helper+(link?"1":"")) {
      if(found>=0)return {};found=i;
    }
    // Avatar calibration marks only humanoid roles. For these named side
    // branches, validate the captured neutral geometry instead of that flag.
    if(found<0||p.bones[found].role>=0)return {};
    const float quaternionLength=QuatLen(p.bones[found].localRot);
    if(!std::isfinite(quaternionLength)||quaternionLength<1e-6f)return {};
    const Vec3 delta=p.bones[found].restPos-p.bones[start].restPos;
    const float t=Dot(delta,axis)/(length*length);
    if(t<-.02f||t>1.02f||t<previous||Len(delta-axis*t)>length*.03f)return {};
    for(int role:p.roles)if(role>=0&&below(role,found))return {};
    result.helpers[link]=found;result.axes[link]=Norm(Conj(p.bones[parent].restRot)*axis);
    previous=t;parent=found;
  }
  return result;
}
inline Binding Bind(const mmd::RetargetProfile &p,int side) {
  return BindSegment(p,15+side,17+side,side?"rforearm":"lforearm",side?"rforetwist":"lforetwist");
}
inline Binding BindUpperArm(const mmd::RetargetProfile &p,int side) {
  return BindSegment(p,13+side,15+side,side?"rupperarm":"lupperarm",side?"ruparmtwist":"luparmtwist");
}
inline float Continuous(float angle,float previous,bool initialized) {
  if(!initialized)return angle;
  constexpr float turn=6.28318530718f;
  return angle+std::round((previous-angle)/turn)*turn;
}
} // namespace camera_forearm
