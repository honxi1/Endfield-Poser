#pragma once
#include "input_stream.h"

namespace poser::input {
// Two releases on the same, already fixed joint. The release that created
// the anchor must not be mistaken for the first half of a double click.
template<class Part, Part DefaultPart = Part{}>
struct PinClicks {
  std::uint64_t grant=0;
  Part part=DefaultPart;
  double at=0;
  void observe(std::uint64_t current,bool stillPinned,bool interrupted) {
    if(grant && (grant!=current || !stillPinned || interrupted)) *this={};
  }
  bool click(std::uint64_t current,Part picked,double now) {
    if(current && current==grant && part==picked && now>=at && now<=at+.380) {
      *this={};
      return true;
    }
    *this={current,picked,now};
    return false;
  }
};

// Pointer coordinates are client pixels. Once the initial press has
// become a drag, stopping over a joint must never turn it back into a lift.
struct PointerHold {
  static constexpr double duration=.6,pinDuration=.75;
  double started=0;
  float x=0,y=0;
  float lastX=0,lastY=0,travel=0;
  bool pending=false,locked=false;
  bool allowPin=false,pinned=false,existing=false,moved=false;

  void begin(bool canLift,double now,float px,float py,float wheel,bool canPin=false,bool fixed=false) {
    *this={};
    if(!canLift) return;
    allowPin=canPin;
    started=now;lastX=x=px;lastY=y=py;
    pinned=existing=locked=allowPin && fixed;
    pending=!pinned && wheel==0;
  }
  static bool sameStroke(std::uint64_t pressId,std::uint64_t strokeId) {
    return pressId && pressId==strokeId;
  }
  // The solver is a few frames behind input. A short back-and-forth rub
  // can stay entirely within the 8 px hold radius. Ignore sub-3 px jitter
  // and require both travel and a change of direction before cancelling.
  bool rubbing(float px,float py,float drift) {
    const float step=std::hypot(px-lastX,py-lastY);
    if(step<3.f)return false;
    lastX=px;lastY=py;
    travel+=step;
    return travel>=12.f && travel-drift>=5.f;
  }
  bool update(double now,float px,float py,float wheel,bool stroke=false) {
    const float drift=std::hypot(px-x,py-y);
    if(pending) {
      if(wheel!=0 || drift>8.f || (allowPin && (stroke || rubbing(px,py,drift)))) pending=false;
      else if(now>=started+duration) {
        pending=false;locked=true;started=now;x=px;y=py;
      }
    } else if(pinned) {
      moved=moved || wheel!=0 || drift>3.f;
    } else if(allowPin && locked) {
      // Once lifted, each stop gets a fresh chance to become an anchor.
      if(wheel!=0 || drift>=6.f) {started=now;x=px;y=py;}
      else if(now>=started+pinDuration) {pinned=true;x=px;y=py;}
    }
    return locked;
  }
  template<class Clicks, class Part>
  Anchor release(Clicks &last,std::uint64_t grant,Part part,
                                   double now,bool shift) const {
    if(existing && !moved) return last.click(grant,part,now)?Anchor::Unpin:Anchor::Pin;
    last={};
    return pinned || (shift && allowPin)?Anchor::Pin:Anchor::None;
  }
  float pinProgress(double now) const {
    return pinned?1.f:allowPin && locked && now-started>=.08?
        float(std::clamp((now-started)/pinDuration,0.,1.)):0.f;
  }
  float progress(double now) const {
    return locked?1.f:pending?float(std::clamp((now-started)/duration,0.,1.)):0.f;
  }
};
} // namespace poser::input
