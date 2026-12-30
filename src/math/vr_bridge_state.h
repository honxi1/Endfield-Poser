#pragma once
#include <atomic>
#include <cstdint>

namespace poser_vr {
// A render callback owns the camera only while its short heartbeat is alive.
// Timestamps are supplied by the host so lifecycle behavior is testable.
class BridgeSession {
  std::atomic<bool> enabled_{false};
  std::atomic<std::uint64_t> heartbeat_{0};
public:
  static constexpr std::uint64_t timeoutMs=500;
  void heartbeat(std::uint64_t now) {
    heartbeat_.store(now,std::memory_order_release);
    enabled_.store(true,std::memory_order_release);
  }
  void stop() {enabled_.store(false,std::memory_order_release);}
  bool active(std::uint64_t now) const {
    if(!enabled_.load(std::memory_order_acquire))return false;
    const auto last=heartbeat_.load(std::memory_order_acquire);
    return now>=last && now-last<=timeoutMs;
  }
};
// Camera updates are idempotent within a Unity frame, across both the normal
// callback and VR, regardless of session stop/reopen or heartbeat expiry.
// Only the admitted Unity main thread may call these frame methods.
class CameraFrameGate {
  int preparedFrame_=-1;
  std::uintptr_t preparedCamera_=0;
public:
  bool alreadyPrepared(int frame,std::uintptr_t camera) const {
    return frame>=0 && camera && preparedFrame_==frame && preparedCamera_==camera;
  }
  void prepared(int frame,std::uintptr_t camera) {
    preparedFrame_=frame;preparedCamera_=camera;
  }
};
}
