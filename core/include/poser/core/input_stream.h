#pragma once
#include "quat_math.h"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

namespace poser::input {
enum class Phase { Start, Move, End };
enum class Anchor { None, Pin, Unpin, Clear };
template<class Part, Part DefaultPart = Part{}>
struct GrabEvent {
  std::uint64_t grant = 0, id = 0;
  Part part = DefaultPart;
  Phase phase = Phase::Start;
  Vec3 target{};
  Quat basis{};
  double at = 0;
  bool cancelled = false;
  bool lift = false;
  Anchor anchor = Anchor::None;
  bool mouse = false;
  bool touchOnly = false, depth = false;
  const char *zone = ""; // Static hit-region name, captured on button down.
  std::uint32_t device = 0; // Independent producers may reuse the same ID.
};

// One producer and one consumer. Only the consumer discards lost events. Preserve short
// clicks between network ticks. Overflow cancels rather than leaving a grip.
template<class Event, unsigned size = 64>
class InputQueue {
  static_assert(size && !(size & (size-1)), "capacity must be a power of two");
  std::array<Event,size> events_{};
  std::atomic<unsigned> head_{0}, tail_{0};
  std::atomic<bool> lost_{false};
public:
  bool push(const Event &event) {
    const auto tail = tail_.load(std::memory_order_relaxed);
    if (tail-head_.load(std::memory_order_acquire) >= size) {
      lost_.store(true);
      return false;
    }
    events_[tail % size] = event;
    tail_.store(tail+1,std::memory_order_release);
    return true;
  }
  bool pop(Event &event) {
    const auto head = head_.load(std::memory_order_relaxed);
    if (head==tail_.load(std::memory_order_acquire)) return false;
    event = events_[head % size];
    head_.store(head+1,std::memory_order_release);
    return true;
  }
  bool discardLost() {
    if (!lost_.exchange(false)) return false;
    head_.store(tail_.load(std::memory_order_acquire),std::memory_order_release);
    return true;
  }
};

// The consumer emits button edges immediately, coalesces ordinary moves,
// and keeps pin transitions separate from subsequent motion in the same tick.
template<class Event>
class InputStream {
  static constexpr double period = 1./60;
  Event current_{};
  std::uint64_t seq_ = 0;
  double next_ = 0;
  template<class Send> bool emit(Phase phase,double now,Send &send) {
    auto event=current_;
    event.phase=phase;
    return send(event,++seq_,now);
  }
public:
  long waitMicros(double now) const {
    return long(std::clamp((next_-now)*1e6,100.,period*1e6));
  }
  template<class Send> bool cancel(double now, Send &send) {
    if (!current_.id) return true;
    current_.cancelled = true;
    const bool ok = emit(Phase::End,now,send);
    current_ = {};
    return ok;
  }
  template<class Queue, class Allows, class Send, class Tick>
  bool pump(Queue &queue,std::uint64_t grant,double now,bool anchors,Allows allows,Send &send,Tick tick) {
    if (!std::isfinite(now)) return false;
    // Never send a previous owner's move or cancellation into a new grant.
    if (current_.id && current_.grant!=grant) current_={};
    if (queue.discardLost() && !cancel(now,send)) return false;
    Event event;
    bool started = false;
    while (queue.pop(event)) {
      if (!grant || event.grant!=grant || !std::isfinite(event.at) || now-event.at>.25) continue;
      if (event.anchor==Anchor::Clear) {
        if (!anchors) continue;
        if (!cancel(now,send)) return false;
        current_=event;
        if (!emit(Phase::End,now,send)) return false;
        current_={};
        continue;
      }
      if (!event.id || !allows(event.part)) continue;
      if (event.phase==Phase::Start) {
        if (!cancel(now,send)) return false;
        current_=event;
        if (!emit(Phase::Start,now,send)) return false;
        started=true;
      } else if (event.id==current_.id && event.part==current_.part &&
                 event.device==current_.device && event.mouse==current_.mouse) {
        // Never coalesce the hand-off into an ordinary move. A second
        // sample in this tick might already have moved the fixed point.
        const bool handoff=anchors && event.phase==Phase::Move &&
            event.anchor==Anchor::Pin && current_.anchor!=Anchor::Pin;
        current_=event;
        if (event.phase==Phase::End) {
          if (!emit(Phase::End,now,send)) return false;
          current_={};
        } else {
          if (handoff && !emit(Phase::Move,now,send)) return false;
          started=handoff;
        }
      }
    }
    if (current_.id && now-current_.at>.25 && !cancel(now,send)) return false;
    if (now<next_) return true;
    // Keep normal scheduling jitter from accumulating. After a missed
    // period rebase once, so the next deadline cannot round back to now.
    next_=next_>0 && now-next_<period ? next_+period : now+period;
    if (current_.id && !started && !emit(Phase::Move,now,send)) return false;
    return tick(now);
  }
};
} // namespace poser::input
