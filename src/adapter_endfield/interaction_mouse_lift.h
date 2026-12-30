#pragma once
#include "interaction/grab_stream.h"
#include "../../core/include/poser/core/pointer_hold.h"

namespace interaction_overlay {
// Picking stays active even when the presentation has no visible handles.
// A button press may be just a tap or a stroke until the solver says otherwise.
struct EngineMarkers {
  bool touchOnly=false,debug=false,pressed=false,pulling=false,locked=false;
  bool handle(bool active,bool fixed) const {
    if(touchOnly) return false;
    if(!pressed) return fixed || debug;
    return active && (locked || pulling);
  }
  bool label() const { return !pressed; }
  bool progress(bool pending,double elapsed,bool stroking) const {
    return !touchOnly && (locked || (pending && !stroking && elapsed>=.25));
  }
};

struct PinClick : poser::input::PinClicks<interaction::grab::Part,interaction::grab::Part::Hips> {
  void observe(uint64_t current,unsigned anchors,bool clicked,int pressed) {
    PinClicks::observe(current,(anchors & (1u<<unsigned(part)))!=0,clicked && pressed!=int(part));
  }
};

struct MouseLift : poser::input::PointerHold {
  void begin(bool local,interaction::grab::Part part,double now,float px,float py,float wheel,
             bool engine=false,bool fixed=false) {
    PointerHold::begin(local && interaction::grab::CanLift(part),now,px,py,wheel,engine,fixed);
  }
};
} // namespace interaction_overlay
