#pragma once
#include <cstdint>

namespace interaction {
// Per actor. Motion derivatives must never cross grants, source clock resets
// or the transition from source time to the local release fade.
struct ClothMotion {
  uint64_t grant = 0, revision = 0, poses = 0;
  double seconds = 0;
  bool active() const { return grant != 0; }
  static bool eligible(bool fullBody, bool hasHips, bool frozen, bool accessoriesFrozen) {
    return fullBody && hasHips && !(frozen && accessoriesFrozen);
  }
  bool claim(uint64_t owner) {
    if (!owner || (active() && grant != owner)) return false;
    grant = owner;
    return true;
  }
  void sample(double sourceTime, uint64_t alignment) {
    seconds = sourceTime;
    revision = alignment * 2;
    ++poses;
  }
  void fade(double elapsed) {
    seconds = elapsed;
    revision |= 1;
    ++poses;
  }
  bool release(uint64_t owner) {
    if (!active() || grant != owner) return false;
    *this = {};
    return true;
  }
};
}
