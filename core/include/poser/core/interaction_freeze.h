#pragma once

namespace interaction_freeze {
// The editor owns any pre-existing freeze. A local session borrows it, or
// acquires a body-only grip once, after cloth has captured the live pose.
struct Lease {
  bool owned=false, released=false;

  template<class Capture>
  bool begin(bool &frozen,Capture capture) {
    if(released) return false;
    if(frozen) return true;
    if(owned || !capture()) return false;
    frozen=owned=true;
    return true;
  }
  void unfreezing() {
    owned=false;
    released=true;
  }
  bool shouldRelease(bool sameActor,bool frozen) const {
    return sameActor && owned && frozen;
  }
};
} // namespace interaction_freeze
