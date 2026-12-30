#pragma once
#include "grab_projection.h"
#include "input_stream.h"
#include <iterator>

namespace poser::input {
// Two normalized screen cursors. The adapter supplies freshness checks,
// tracking loss/open counters and which joints allow touch or lift.
struct Cursor {
  bool visible=false,closed=false;
  float x=0,y=0;
  int nearPart=-1;
};
template<class Event>
class ScreenHands {
  struct Gate {
    std::uint32_t loss=0,opened=0;
    bool seen=false,armed=false,closed=false,touched=false;
    int hover=-1;
    std::uint64_t since=0;
  };
  Gate gates_[2]{};
  std::uint64_t producer_=0,seq_=0,at_=0,grant_=0;
  double last_=0;
  projection::Drag drag_{};
  Event event_{};
  int held_=-1;
  float depth_=0,initialReach_=0;
  static constexpr double liftDuration=.6;
  bool liftPending_=false,liftLocked_=false;
  double liftStart_=0;
  float liftX_=0,liftY_=0;
  // Keep the same offset below the cursor as the user walks forward/back.
  static float cameraDepth(const projection::Camera &c,Vec3 joint) {
    const auto *v=c.view;
    return -(v[2]*joint.x+v[6]*joint.y+v[10]*joint.z+v[14]);
  }
  template<class Sink> void finish(double now,bool cancel,Sink &sink) {
    if(active()) {
      event_.at=now;
      event_.phase=Phase::End;
      event_.cancelled=cancel;
      held_=-1;
      liftPending_=liftLocked_=false;
      sink(event_);
    }
  }
public:
  Cursor cursors[2]{};
  int notice=-1,touch=-1;
  int hand() const {return held_;}
  bool active() const {return held_>=0;}
  int part() const {return active()?int(event_.part):-1;}
  bool liftPending() const {return liftPending_;}
  bool liftLocked() const {return liftLocked_;}
  float liftProgress(double now) const {
    return liftLocked_?1.f:liftPending_?float(std::clamp((now-liftStart_)/liftDuration,0.,1.)):0.f;
  }
  template<class Sink> void reset(double now,Sink &&sink) {
    finish(now,true,sink);
    *this={};
  }
  template<class Scene,class Vision,class Sink,class Touchable,class Liftable>
  void step(const Scene &s,const Vision &v,std::uint64_t &nextId,Sink &&sink,
            std::uint32_t device,bool relativeDepth,Touchable touchable,Liftable liftable) {
    const auto &c=s.camera;
    projection::detail::Projection projected;
    if(!s.grant || !v.fresh(s.ms) || !std::isfinite(s.now) || !projected.prepare(c)) {
      reset(s.now,sink);return;
    }
    if(producer_!=v.producer || grant_!=s.grant || s.now-last_>.25 || s.now<last_)
      reset(s.now,sink);
    notice=touch=-1;
    if(v.seq<seq_ || v.atMs<at_ || (v.seq==seq_ && v.atMs!=at_)) {
      reset(s.now,sink);return;
    }
    const bool fresh=v.seq!=seq_;
    if(fresh && at_ && v.atMs-at_>250) reset(s.now,sink);
    producer_=v.producer;seq_=v.seq;at_=v.atMs;grant_=s.grant;last_=s.now;
    const float radius=std::clamp(c.height/1080.f*38.f,21.f,75.f);
    float nearest=radius*2.4f,bestGrip=nearest;
    int pick=-1;
    bool release=false,lost=false;
    for(int i=0;i<2;++i) {
      auto &g=gates_[i];
      auto &cur=cursors[i];
      cur={};
      const auto &p=v.palms[i];
      if(!v.tracked(i)) {
        if(held_==i) lost=true;
        g={};continue;
      }
      if(g.seen && p.loss!=g.loss) {
        if(held_==i) lost=true;
        g={};
      }
      const bool reopened=g.seen && p.opened!=g.opened;
      g.loss=p.loss;g.opened=p.opened;g.seen=true;
      if(reopened || p.curl<=.35f) {
        g.armed=true;g.closed=false;
        if(held_==i) release=true;
      }
      const bool edge=fresh && g.armed && p.curl>=.65f;
      if(p.curl>=.65f) {g.closed=true;g.armed=false;}
      cur={true,g.closed,p.x*c.width,p.y*c.height,-1};
      if(!projected.covers(cur.x,cur.y)) {
        if(held_==i) lost=true;
        g={};cur={};continue;
      }
      float distance=radius*2.4f;
      int hit=-1;
      for(int j=0;j<int(std::size(s.joints));++j) if(s.joints[j]) {
        double x,y;
        if(!projected.pixel(c,*s.joints[j],x,y) || !projected.covers(x,y)) continue;
        const float d=float(std::hypot(x-cur.x,y-cur.y));
        if(d<distance) {distance=d;hit=j;}
      }
      if(hit>=0 && distance<nearest) {nearest=distance;notice=hit;}
      if(hit<0 || distance>radius*(g.hover==hit?1.35f:1.f)) hit=-1;
      cur.nearPart=hit;
      if(g.hover!=hit) {g.hover=hit;g.since=v.atMs;g.touched=false;}
      if(hit>=0 && touchable(hit) && fresh && g.armed && p.curl<=.35f && !g.touched &&
         v.atMs-g.since>=90 && !active() && touch<0) {
        touch=hit;g.touched=true;
      }
      // Retain the hover tolerance while fingers curl. Ties stay with the
      // first hand so a simultaneous squeeze cannot change the winner.
      if(edge && hit>=0 && distance<bestGrip) {
        bestGrip=distance;pick=i;
      }
    }
    if(active()) {
      notice=touch=-1;
      for(auto &g:gates_) if(g.hover>=0) g.touched=true;
      if(lost || event_.device!=device || part()<0 || part()>=int(std::size(s.joints)) || !s.joints[part()]) return finish(s.now,true,sink);
      if(release) return finish(s.now,false,sink);
      const auto &h=cursors[held_];
      Vec3 next;
      const auto &p=v.palms[held_];
      const float push=relativeDepth?std::clamp(p.reach-initialReach_,-.32f,.32f):0.f;
      const float depth=depth_-cameraDepth(c,drag_.origin)+push;
      if(!projection::move(drag_,c,h.x,h.y,next,depth) || Len(next-drag_.origin)>5.f ||
          Len(next-event_.target)>.75f) return finish(s.now,true,sink);
      if(liftPending_) {
        const float dwellRadius=std::clamp(c.height*.029f,16.f,38.f);
        if(std::hypot(h.x-liftX_,h.y-liftY_)>dwellRadius || std::abs(push)>.04f) liftPending_=false;
        else if(relativeDepth && p.curl==.5f) liftStart_=s.now;
        else if(s.now>=liftStart_+liftDuration) {liftPending_=false;liftLocked_=true;}
      }
      event_.lift=liftLocked_;
      event_.target=next;
      event_.phase=Phase::Move;
      event_.at=s.now;
      if(!sink(event_)) {held_=-1;liftPending_=liftLocked_=false;}
      return;
    }
    if(pick<0) return;
    const auto &h=cursors[pick];
    const auto start=*s.joints[h.nearPart];
    if(!std::isfinite(QuatLen(s.basis)) || QuatLen(s.basis)<1.e-6f ||
       !projection::begin(drag_,c,start,h.x,h.y)) return;
    if(++nextId==0) ++nextId;
    event_={s.grant,nextId,static_cast<decltype(event_.part)>(h.nearPart),Phase::Start,start,NormQ(s.basis),s.now};
    event_.device=device;
    depth_=cameraDepth(c,start);
    initialReach_=v.palms[pick].reach;
    if(sink(event_)) {
      held_=pick;touch=notice=-1;
      liftPending_=liftable(event_.part);
      liftLocked_=false;
      liftStart_=s.now;liftX_=h.x;liftY_=h.y;
    }
  }
};
} // namespace poser::input
