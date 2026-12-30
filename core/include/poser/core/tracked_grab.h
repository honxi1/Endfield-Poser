#pragma once
#include "input_stream.h"

namespace poser::input {
// The adapter supplies one authorized actor. Both wrist arrays use world
// metres in left, right order, independently of which hands end up paired.
struct TrackedFrame {
  enum : std::uint32_t { Valid=1, Down=2, Pressed=4, Cancelled=8 };
  std::uint64_t grant=0;
  double now=0;
  Quat basis{};
  Vec3 player[2]{}, wrist[2]{};
  std::uint32_t flags[2]{};
  bool valid[2]{}, mouseBusy=false;
};

// Owned by the game callback. The sink returns Queue::push's success flag.
template<class Event, auto LeftWrist, auto RightWrist>
class TrackedGrab {
  Event event_{};
  int hand_=-1;
  Vec3 startPlayer_{}, startWrist_{};
  bool pressed_[2]{};
  std::int32_t lastPressFrame_[2]{-1,-1};

  static bool finite(Vec3 v) {
    return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
  }
  static bool tracked(const TrackedFrame &f,int h) {
    return (f.flags[h] & (TrackedFrame::Valid|TrackedFrame::Cancelled))==TrackedFrame::Valid &&
           finite(f.player[h]);
  }
  template<class Sink> bool finish(double now,bool cancelled,Sink &sink) {
    if (!active()) return true;
    event_.phase=Phase::End;
    event_.cancelled=cancelled;
    if (std::isfinite(now)) event_.at=now;
    hand_=-1;
    return sink(event_);
  }

public:
  bool active() const { return hand_>=0; }
  int hand() const { return hand_; }
  template<class Sink> void cancel(double now,Sink &&sink) {
    finish(now,true,sink);
  }

  template<class Sink> void update(const TrackedFrame &f,std::int32_t frame,std::uint32_t device,std::uint64_t &nextId,Sink &&sink) {
    // Consume presses even on misses and while another input owns the grip.
    // A repeated sample must not become a new press after cancellation.
    bool edge[2]{};
    for (int h=0;h<2;++h) {
      const bool pressed=(f.flags[h]&TrackedFrame::Pressed)!=0;
      // The producer may report two real presses on adjacent frames if XR
      // observed a release in between. Deduplicate by sample when available.
      const bool fresh=frame>=0 ? frame!=lastPressFrame_[h] : !pressed_[h];
      edge[h]=pressed && fresh && (f.flags[h]&TrackedFrame::Down) && tracked(f,h);
      if (pressed && frame>=0) lastPressFrame_[h]=frame;
      pressed_[h]=pressed;
    }
    if (!f.grant || f.mouseBusy || !std::isfinite(f.now)) return cancel(f.now,sink);
    if (active()) {
      const int h=hand_, w=event_.part==LeftWrist?0:1;
      if (event_.device!=device || event_.grant!=f.grant || f.now<event_.at || f.now-event_.at>.25 ||
          !tracked(f,h) || !f.valid[w] || !finite(f.wrist[w])) return cancel(f.now,sink);
      // The XR producer can observe a release and a new press between game
      // frames. End at the last good sample before considering the new grip.
      if (!edge[h]) {
        const Vec3 delta=f.player[h]-startPlayer_;
        const Vec3 target=startWrist_+delta;
        if (Dot(delta,delta)>25.f || !finite(target)) return cancel(f.now,sink);
        event_.target=target;
        event_.at=f.now;
        if (f.flags[h]&TrackedFrame::Down) {
          event_.phase=Phase::Move;
          if (!sink(event_)) hand_=-1; // Queue overflow cancels on the consumer.
          return;
        }
      }
      if (!finish(f.now,false,sink)) return;
    }
    if (!edge[0] && !edge[1]) return;
    const float norm=QuatLen(f.basis);
    if (!std::isfinite(norm) || norm<=1e-6f) return;
    int bestHand=-1,bestWrist=-1;
    float nearest=.30f*.30f;
    for (int h=0;h<2;++h) if (edge[h]) {
      for (int w=0;w<2;++w) {
        if (!f.valid[w] || !finite(f.wrist[w])) continue;
        const Vec3 delta=f.player[h]-f.wrist[w];
        const float d=Dot(delta,delta);
        if (d>nearest || (bestHand>=0 && d==nearest)) continue;
        nearest=d;
        bestHand=h;
        bestWrist=w;
      }
    }
    if (bestHand<0) return;
    startPlayer_=f.player[bestHand];
    startWrist_=f.wrist[bestWrist];
    if (++nextId==0) ++nextId; // Zero denotes no active grab in Stream.
    event_={f.grant,nextId,bestWrist?RightWrist:LeftWrist,
            Phase::Start,startWrist_,NormQ(f.basis),f.now};
    event_.device=device;
    if (sink(event_)) hand_=bestHand;
  }
};
} // namespace poser::input
