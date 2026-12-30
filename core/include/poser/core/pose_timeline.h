#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <utility>

namespace poser {

// Frame supplies seq, sourceTime and received. The adapter owns its payload.
// Only select sharedClock for timestamps verified against the host clock.
template<class Frame, std::size_t Capacity = 8>
struct PoseTimeline {
  static_assert(Capacity >= 2, "sampling requires two slots");
  std::uint64_t alignment = 0;
  std::array<Frame, Capacity> frames{};
  std::size_t count = 0;
  double clockOffset = 0, lastArrival = 0;
  void clear() { count = 0; ++alignment; }
  bool push(Frame f, bool sharedClock=false) {
    if (!std::isfinite(f.received) || !std::isfinite(f.sourceTime)) return false;
    if (count) {
      const auto &latest = frames[count-1];
      if (f.seq == latest.seq || f.sourceTime < latest.sourceTime) return false;
      if (f.seq < latest.seq) {
        if (f.sourceTime <= latest.sourceTime) return false;
        clear();
      }
    }
    const double measured = f.received - f.sourceTime;
    // Local solvers echo the host's steady-clock tick. Pipe/solve latency is
    // not clock skew. A slow reply must not retime the following body poses.
    if (sharedClock) clockOffset = 0;
    else if (!count) clockOffset = measured;
    else {
      const double interval = (std::max)(0.0,f.received-lastArrival);
      clockOffset += -std::expm1(-interval/.5)*(measured-clockOffset);
    }
    lastArrival = f.received;
    if (count && f.sourceTime == frames[count-1].sourceTime) --count;
    if (count == frames.size()) {
      std::move(frames.begin()+1, frames.end(), frames.begin());
      --count;
    }
    frames[count++] = std::move(f);
    return true;
  }
  // Retain two periods of jitter buffer. Prediction is limited to a single
  // period or the last observed interval, whichever is shorter.
  template<class Blend>
  Frame sampleAt(double now, double rate, Blend blend) const {
    if (!count || !(rate>0) || !std::isfinite(rate) || !std::isfinite(now)) return {};
    const double period = 1.0 / rate;
    const double target = now - clockOffset - 2 * period;
    if (count == 1 || target <= frames[0].sourceTime) return frames[0];
    std::size_t right = 1;
    while (right+1 < count && frames[right].sourceTime < target) ++right;
    const auto &a = frames[right-1], &b = frames[right];
    if (target == b.sourceTime) return b;
    const double span = b.sourceTime - a.sourceTime;
    const double bounded = (std::min)(target, b.sourceTime + (std::min)(span, period));
    const float t = float((bounded-a.sourceTime)/span);
    return blend(a,b,t,bounded);
  }
  double lastReceived(double fallback) const {
    return count ? frames[count-1].received : fallback;
  }
};

} // namespace poser
