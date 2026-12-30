#pragma once
#include "interaction/grab_projection.h"
#include "interaction/grab_stream.h"
#include "interaction/observer.h"
#include "../../core/include/poser/core/screen_hands.h"
#include <optional>

namespace interaction::desktop {
// Local webcam snapshots. Screen coordinates refer to a mirrored image with
// a top-left origin. Only the producer knows how to open a physical camera.
struct Palm {
  float x=0,y=0,reach=0,curl=0;
  uint32_t loss=0,opened=0;
};
struct Vision {
  // Mocap supplies confirmed grips and relative metres. Legacy reach may
  // be an absolute wrist/shoulder measurement and must not drive dragging.
  enum : uint32_t { Head=1, Left=2, Right=4, FacingKnown=8, Facing=16, Mocap=32 };
  uint32_t bytes=96,version=1;
  uint64_t producer=0,seq=0,atMs=0;
  uint32_t flags=0;
  float headX=0,headY=0,shoulders=0;
  Palm palms[2]{};

  bool fresh(uint64_t now) const {
    return bytes==sizeof(*this) && version==1 && producer && seq && !(flags&~63u) &&
      atMs && now>=atMs && now-atMs<=250;
  }
  bool tracked(int i) const {
    const auto &p=palms[i];
    return (flags&(Left<<i)) && p.x>=0 && p.x<1 && p.y>=0 && p.y<1 &&
      p.curl>=0 && p.curl<=1 && std::abs(p.reach)<=1;
  }
  bool head() const {
    return (flags&Head) && headX>=0 && headX<=1 && headY>=0 && headY<=1 &&
      shoulders>=.06f && shoulders<=1;
  }
};
static_assert(sizeof(Vision)==96 && offsetof(Vision,palms)==48 && sizeof(Palm)==24);

// Head displacement is relative to the neutral desk position, not an eye ray.
// The game camera still determines the side the user is standing on.
struct HeadAnchor {
  uint64_t producer=0;
  float x=0,y=0,width=0;
  std::optional<Vec3> sample(const Vision &v,const float *view,Vec3 hips,Quat basis) {
    if(!v.head() || !view) return {};
    if(producer!=v.producer) {
      producer=v.producer;x=v.headX;y=v.headY;width=v.shoulders;
    }
    const float dx=std::clamp((v.headX-x)*.40f/width,-.40f,.40f);
    const float dy=std::clamp((y-v.headY)*.26f/width,-.24f,.24f);
    const float forward=std::clamp((1.f-width/v.shoulders)*.8f,-.40f,.40f);
    Vec3 shift{};
    for(int k=0;k<3;++k) {
      const Vec3 axis{view[k],view[k+4],view[k+8]};
      shift=shift+axis*(k==0?dx:k==1?dy:-forward);
    }
    return observer::fromView(view,hips-shift,basis);
  }
};
struct Perception {
  uint64_t grant=0,touchId=0;
  double at=0,touchAt=0;
  int notice=-1,touch=-1;
  std::optional<bool> looking;
  std::optional<Vec3> observer;
};
struct Scene {
  grab::Camera camera;
  // The ordering agrees with Part and is independent of the user's left/right.
  std::optional<Vec3> joints[grab::HandleCount(true)];
  Quat basis{};
  uint64_t grant=0;
  double now=0;
  uint64_t ms=0;
};
using poser::input::Cursor;
class Hands : public poser::input::ScreenHands<grab::Event> {
public:
  template<class Sink> void step(const Scene &s,const Vision &v,uint64_t &nextId,Sink &&sink) {
    ScreenHands::step(s,v,nextId,sink,grab::DesktopDevice,(v.flags&Vision::Mocap)!=0,
        [](int hit) { return hit<4; },[](grab::Part part) { return part!=grab::Part::Head; });
  }
};
} // namespace interaction::desktop
