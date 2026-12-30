#pragma once
#include "efvr_link.h"
#include "interaction/vr_grab.h"

namespace vr_pose_service {
using interaction::grab::VrFrame;
static_assert(unsigned(efvr_link::Valid)==VrFrame::Valid && unsigned(efvr_link::Down)==VrFrame::Down &&
              unsigned(efvr_link::Pressed)==VrFrame::Pressed && unsigned(efvr_link::Cancelled)==VrFrame::Cancelled);

// V2 carries only world-space samples. The host retains the actor identity
// and the granted session. Hand tracking is optional for attention.
inline bool Decode(const efvr_link::Frame &pass,int frame,uint64_t grant,Vec3 &center,VrFrame &out) {
  out={};
  if(pass.bytes!=sizeof(pass) || pass.version!=efvr_link::Version || !grant || pass.grant!=grant ||
     pass.unityFrame<0 || (frame>=0 && frame!=pass.unityFrame) || !(pass.flags&efvr_link::HeadValid))
    return false;
  auto finite=[](Vec3 p){return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z);};
  center={pass.centerWorld[0],pass.centerWorld[1],pass.centerWorld[2]};
  if(!finite(center)) return false;
  out.grant=grant;
  out.unityFrame=pass.unityFrame;
  for(int i=0;i<2;++i) {
    const auto &hand=pass.hands[i];
    out.player[i]={hand.world[0],hand.world[1],hand.world[2]};
    if((hand.state&(VrFrame::Valid|VrFrame::Cancelled))==VrFrame::Valid && finite(out.player[i]))
      out.flags[i]=hand.state;
  }
  return true;
}
} // namespace vr_pose_service
