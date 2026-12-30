#pragma once
#include <atomic>
#include <cstdint>
#include <string>
#include <utility>

namespace poser {

struct EngineTimeouts {
  unsigned helloMs, replyMs;
  double heartbeatSeconds;
};

// One connection per worker. The host owns the transport and shuts it down
// before publishing completion. A stop request never waits for an I/O call.
class EngineConnection {
public:
  explicit EngineConnection(const std::atomic<unsigned> &generation, EngineTimeouts limits)
      : generation_(generation), epoch_(generation.load()), limits_(limits) {}

  std::atomic<bool> stop{false}, done{false}, ready{false};
  std::atomic<unsigned> frames{0};
  std::string error; // Read on other threads only after observing done.

  bool cancelled() const { return stop.load() || epoch_ != generation_.load(); }
  void complete() { ready=false; done=true; }

  // Keep endpoint selection, wire format and validation in the connector.
  // Accept must finish capability and skeleton checks before ready is visible.
  template<class Transport, class Endpoint, class Accept>
  bool connect(Transport &io, const Endpoint &endpoint, Accept accept) {
    if (started_ || cancelled() || done) return false;
    started_ = true;
    std::string hello;
    if (!io.start(endpoint)) return failed(io.error());
    if (cancelled()) return false;
    if (!io.receive(hello,limits_.helloMs)) return failed(io.error());
    if (cancelled()) return false;
    accept(hello);
    if (cancelled()) return false;
    ready = true;
    return true;
  }

  enum class Step { Wait, Send, End };
  Step poll(double now, double started, double heartbeat, std::uint64_t grant) {
    if (cancelled() || !ready) return Step::End;
    if (now-(heartbeat>0 ? heartbeat : started)>limits_.heartbeatSeconds) {
      failed("game callback timeout");
      return Step::End;
    }
    return grant && heartbeat>0 ? Step::Send : Step::Wait;
  }

  // A reply that arrived after cancellation or a change of grant is discarded.
  template<class Transport, class Request, class Accept>
  bool exchange(Transport &io, Request &&request, std::uint64_t grant,
                const std::atomic<std::uint64_t> &current, Accept accept) {
    const auto valid = [&] { return ready && !cancelled() && grant && current.load()==grant; };
    if (!valid()) return false;
    std::string response;
    if (!io.send(std::forward<Request>(request)) || !io.receive(response,limits_.replyMs))
      return failed(io.error());
    if (!valid()) return false;
    accept(response);
    ++frames;
    return true;
  }

private:
  bool failed(const char *message) {
    if (!cancelled()) error=message;
    ready=false;
    return false;
  }
  const std::atomic<unsigned> &generation_;
  const unsigned epoch_;
  const EngineTimeouts limits_;
  bool started_ = false;
};

// The previous worker must be gone and the host must have produced fresh
// output before a new connection may acquire the same character.
struct EngineHandoff {
  double deadline;
  int settleFrames;
  double settleSeconds;
  enum class Result { Wait, Resume, Cancel };

  Result poll(double now, bool eligible, bool busy, int frame) {
    if (!eligible || now>=deadline) return Result::Cancel;
    if (busy) {
      restoredAt_ = -1;
      return Result::Wait;
    }
    if (restoredAt_<0) {
      restoredAt_=now;
      restoredFrame_=frame;
      return Result::Wait;
    }
    const bool settled = frame>=0 && restoredFrame_>=0
        ? frame-restoredFrame_>=settleFrames : now-restoredAt_>=settleSeconds;
    return settled ? Result::Resume : Result::Wait;
  }

  EngineHandoff(double until, int frames, double seconds)
      : deadline(until), settleFrames(frames), settleSeconds(seconds) {}
private:
  int restoredFrame_ = -1;
  double restoredAt_ = -1;
};

} // namespace poser
