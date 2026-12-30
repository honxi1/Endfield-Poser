#pragma once
#include "../../core/include/poser/core/input_stream.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <utility>

namespace interaction::grab {
// The public grab protocol ends at Hips. Only the local solver understands
// the additional joints, so keep both the original order and wire names.
enum class Part {
  LeftHand, RightHand, LeftShoulder, RightShoulder, Hips,
  Head, LeftElbow, RightElbow, LeftKnee, RightKnee, LeftAnkle, RightAnkle, Chest
};
inline constexpr int HandleCount(bool local, bool engine=false) {
  return int(!local ? Part::Hips : engine ? Part::Chest : Part::RightAnkle)+1;
}
inline constexpr bool Supports(Part part,bool local,bool engine=false) {
  return int(part)>=0 && int(part)<HandleCount(local,engine);
}
inline constexpr bool CanLift(Part part) {
  return Supports(part,true,true) && part!=Part::Head && part!=Part::Chest;
}
inline const char *Name(Part part) {
  switch (part) {
    case Part::LeftHand: return "leftHand";
    case Part::RightHand: return "rightHand";
    case Part::LeftShoulder: return "leftShoulder";
    case Part::RightShoulder: return "rightShoulder";
    case Part::Hips: return "hips";
    case Part::Head: return "head";
    case Part::LeftElbow: return "leftElbow";
    case Part::RightElbow: return "rightElbow";
    case Part::LeftKnee: return "leftKnee";
    case Part::RightKnee: return "rightKnee";
    case Part::LeftAnkle: return "leftAnkle";
    case Part::RightAnkle: return "rightAnkle";
    case Part::Chest: return "chest";
  }
  return "";
}
using poser::input::Phase;
using poser::input::Anchor;
using Event = poser::input::GrabEvent<Part,Part::Hips>;
using Queue = poser::input::InputQueue<Event>;
// Internal producer tags only. These never change the v1 wire format.
constexpr uint32_t DesktopDevice=1, VrDevice=2;

class Stream {
  bool local_ = false;
  bool engine_ = false;
  poser::input::InputStream<Event> stream_;
  template<class Send> bool emit(const Event &event,uint64_t seq,double now,Send &send) const {
    const auto phase = event.phase;
    const auto &p = event.target;
    const auto &q = event.basis;
    const char *name=phase==Phase::Start?"start":phase==Phase::Move?"move":"end";
    nlohmann::json packet{{"v",1},{"type","grab"},{"phase",name},{"id",event.id},
        {"seq",seq},{"t",now},{"bone",Name(event.part)},{"point",{0,0,0}},
        {"target",{p.x,p.y,p.z}},{"source_to_world",{q.x,q.y,q.z,q.w}},
        {"cancelled",event.cancelled}};
    // Legacy local lifts are a level on moves only, including repeats.
    // Their public WebSocket counterparts must never contain lift state.
    if(local_ && phase==Phase::Move && event.lift && CanLift(event.part))
      packet["lift"]=true;
    if(engine_ && (event.mouse || event.anchor==Anchor::Clear)) {
      // The mouse owns the dwell decision even after a small early drag.
      // An omitted lift field would let Engine start its own dwell timer.
      packet["mouse"]=true;
      if(event.touchOnly) packet["touchOnly"]=true;
      if(event.depth) packet["depth"]=true;
      if(event.zone && event.zone[0]) packet["zone"]=event.zone;
      if(phase!=Phase::End) packet["lift"]=phase==Phase::Move && event.lift && CanLift(event.part);
      if(event.anchor==Anchor::Clear) packet["anchor"]="unpinAll";
      else if(CanLift(event.part)) {
        if(event.anchor==Anchor::Pin) packet["anchor"]="pin";
        if(event.anchor==Anchor::Unpin) packet["anchor"]="unpin";
      }
    }
    return send(std::move(packet));
  }
public:
  Stream()=default;
  explicit Stream(bool local,bool engine=false):local_(local),engine_(local && engine) {}
  long waitMicros(double now) const { return stream_.waitMicros(now); }
  template<class Send> bool cancel(double now,Send &send) {
    auto forward=[&](const Event &e,uint64_t seq,double at) { return emit(e,seq,at,send); };
    return stream_.cancel(now,forward);
  }
  template<class Send> bool pump(Queue &queue,uint64_t grant,double now,Send &send) {
    auto forward=[&](const Event &e,uint64_t seq,double at) { return emit(e,seq,at,send); };
    return stream_.pump(queue,grant,now,engine_,
        [&](Part part) { return part!=Part::Chest || engine_; },forward,
        [&](double at) { return send(nlohmann::json{{"v",1},{"type","tick"},{"t",at}}); });
  }
};
} // namespace interaction::grab
