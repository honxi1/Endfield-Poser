#pragma once
#include <algorithm>
#include <cstdint>
#include <string>

namespace poser {

// All timestamps are seconds on the same monotonic host clock.
struct PoseTiming {
  double timeout, fade;

  bool expired(double last, double now) const { return now-last >= timeout; }
  float progress(double begin, double now) const {
    if (fade <= 0) return now >= begin ? 1.f : 0.f;
    return float((std::clamp)((now-begin)/fade, 0.0, 1.0));
  }
};

// Keep one session per independently controlled slot. Actor keys include the
// instance generation. A new grant invalidates replies even on the same rig.
class PoseSession {
public:
  explicit PoseSession(PoseTiming timing) : timing_(timing) {}

  std::uint64_t begin(const std::string &actor, int rig, std::uint64_t source, double now) {
    if (active() || actor.empty() || !source) return 0;
    actor_ = actor;
    rig_ = rig;
    source_ = source;
    grantedAt_ = now;
    if (++grant_ == 0) ++grant_; // zero means no write authorization
    return grant_;
  }
  bool active() const { return source_ != 0; }
  int rig() const { return rig_; }
  bool matches(const std::string &actor, int rig) const {
    return active() && rig_ == rig && actor_ == actor;
  }
  bool accepts(const std::string &actor, int rig, std::uint64_t source, std::uint64_t grant) const {
    return !releasing_ && grant == grant_ && source == source_ && matches(actor,rig);
  }
  double grantedAt() const { return grantedAt_; }
  bool displayed() const { return displayed_; }
  float weight() const { return weight_; }

  // Start the blend on admission to the display, not on receipt of a packet.
  bool display(double now) {
    if (!active() || releasing_) return false;
    const bool first = !displayed_;
    if (first) {
      displayed_ = true;
      firstFrame_ = now;
    }
    weight_ = timing_.progress(firstFrame_,now);
    return first;
  }
  bool revoke(double now) {
    if (!active() || releasing_) return false;
    releasing_ = true;
    releaseAt_ = now;
    return true;
  }
  bool releasing() const { return releasing_; }
  double releaseElapsed(double now) const { return releasing_ ? now-releaseAt_ : 0; }
  float releaseWeight(double now) const {
    return releasing_ ? weight_*(1-timing_.progress(releaseAt_,now)) : 0.f;
  }
  bool releaseComplete(double now) const {
    return releasing_ && (weight_ == 0 || releaseElapsed(now) >= timing_.fade);
  }
  // Keep the identity valid through restoration. Never reset the grant counter.
  void finish() {
    actor_.clear();
    source_ = 0;
    rig_ = -1;
    displayed_ = releasing_ = false;
    weight_ = 0;
  }

private:
  PoseTiming timing_;
  std::string actor_;
  int rig_ = -1;
  std::uint64_t source_ = 0, grant_ = 0;
  double grantedAt_ = 0, firstFrame_ = 0, releaseAt_ = 0;
  float weight_ = 0;
  bool displayed_ = false, releasing_ = false;
};

} // namespace poser
