#pragma once
#include "interaction/grab_stream.h"
#include "../../core/include/poser/core/tracked_grab.h"

namespace interaction::grab {
struct VrFrame : poser::input::TrackedFrame {
  int32_t unityFrame=-1;
};

class VrGrab : public poser::input::TrackedGrab<Event,Part::LeftHand,Part::RightHand> {
public:
  template<class Sink> void update(const VrFrame &f,uint64_t &nextId,Sink &&sink) {
    TrackedGrab::update(f,f.unityFrame,VrDevice,nextId,sink);
  }
};
} // namespace interaction::grab
