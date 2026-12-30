#pragma once
#include "interaction/grab_stream.h"
#include <algorithm>
#include <cmath>
#include "../../core/include/poser/core/surface_picker.h"

// Approximate the visible body with projected joint discs, limb capsules and
// a tapered torso. The solver still receives one of its original world joints.
// The zone identifies where the pointer touched the skin between those joints.
namespace interaction_touch {
using interaction::grab::Part;
constexpr int Count=interaction::grab::HandleCount(true,true);
using poser::picking::Point;
using poser::picking::Hit;

inline Hit Pick(const Point (&points)[Count],float x,float y,unsigned fixed,
                bool touchOnly,float uiScale=1.f) {
  if(!std::isfinite(x) || !std::isfinite(y)) return {};
  poser::picking::SurfacePicker picker(x,y,uiScale,touchOnly?.022f:0.f);
  const auto valid=poser::picking::usable;
  using poser::picking::mix;
  auto pinned=[&](int i){return (fixed & (1u<<i))!=0;};
  const int head=int(Part::Head),chest=int(Part::Chest),hips=int(Part::Hips);
  const int left=int(Part::LeftShoulder),right=int(Part::RightShoulder);
  const auto &h=points[head],&c=points[chest],&pelvis=points[hips];
  const bool shoulders=valid(points[left]) && valid(points[right]);
  const Point top=shoulders?mix(points[left],points[right],.5f):c;
  // Screen-space down follows the torso, including when the actor is tilted.
  float downX=0,downY=1;
  const float height=std::hypot(pelvis.x-top.x,pelvis.y-top.y);
  const bool trunk=valid(top) && valid(pelvis) && height>.10f*top.ppm;
  if(trunk) {
    downX=(pelvis.x-top.x)/height;
    downY=(pelvis.y-top.y)/height;
  }
  auto headZone=[&]() {
    const float across=std::abs((x-h.x)*downY-(y-h.y)*downX)/h.ppm;
    const float down=((x-h.x)*downX+(y-h.y)*downY)/h.ppm;
    if(down<-.04f) return "hair";
    if(down>.10f) return "neck";
    if(down>.065f) return "chin";
    if(down>.018f && down<.05f && across<.027f) return "lips";
    if(down>-.015f && across>.035f) return "cheek";
    return "forehead";
  };
  auto jointZone=[&](int i) {
    switch(Part(i)) {
      case Part::Hips: return "waist";
      case Part::Chest: return "chest";
      case Part::Head: return headZone();
      case Part::LeftHand: case Part::RightHand: return "palm";
      case Part::LeftShoulder: case Part::RightShoulder: return "shoulder";
      case Part::LeftElbow: case Part::RightElbow: return "elbow";
      case Part::LeftKnee: case Part::RightKnee: return "knee";
      default: return "boot";
    }
  };

  // A fixed marker stays selectable through a crossing limb. Do not let a
  // wide touch region turn the whole limb into a handle for its pinned end.
  for(int i=0;i<Count;++i) if(valid(points[i]) && pinned(i))
    picker.pin(i,jointZone(i),points[i]);
  if(picker.hit().index>=0) return picker.hit();

  auto consider=[&](int i,const char *zone,const Point &p,float radius,bool joint=false) {
    if(valid(points[i]) && !pinned(i)) picker.consider(i,zone,p,radius,joint);
  };
  for(int i=0;i<Count;++i) if(valid(points[i])) {
    const float radius=i==head?.17f:i==hips?.142f:i==chest?.132f:
      (i==left||i==right)?.087f:i>=int(Part::LeftAnkle)?.096f:.074f;
    consider(i,jointZone(i),points[i],radius,true);
  }

  if(trunk && valid(c)) {
    // Use the bilateral shoulder axis when available. Fallback chest-only
    // rigs have a much lower upper endpoint, so retain the chest at t=0.
    const float u=((x-top.x)*downX+(y-top.y)*downY)/height;
    const Point centre=mix(top,pelvis,std::clamp(u,0.f,1.f));
    const float breadth=shoulders?std::hypot(points[left].x-points[right].x,
        points[left].y-points[right].y)/top.ppm:.34f;
    const float radius=std::clamp(.48f*breadth,.138f,.205f);
    if(u>=-.20f && u<=1.f) {
      const bool waist=u>.77f;
      const char *zone=waist?"waist":u>.53f?"belly":!shoulders?"chest":
                       u<-.045f?"neck":u<.10f?"collar":"chest";
      const float size=u<-.045f?.072f:u>.53f?.141f:radius;
      consider(waist?hips:chest,zone,centre,size);
    }
  }

  auto limb=[&](int start,int end,const Point &a,const char *zone,float radius) {
    picker.segment(start,end,a,points[end],zone,radius,pinned(start),pinned(end));
  };
  for(int side=0;side<2;++side) {
    const int shoulder=left+side,elbow=int(Part::LeftElbow)+side,hand=int(Part::LeftHand)+side;
    const int knee=int(Part::LeftKnee)+side,ankle=int(Part::LeftAnkle)+side;
    limb(shoulder,elbow,points[shoulder],"upperArm",.062f);
    limb(elbow,hand,points[elbow],"forearm",.052f);
    const auto &w=points[hand],&e=points[elbow];
    if(valid(w) && valid(e)) {
      const float length=std::hypot(w.x-e.x,w.y-e.y);
      if(length>.075f*w.ppm) {
        const float beyond=(picker.along(e,w)-1.f)*length/w.ppm;
        if(beyond>.058f && beyond<.18f) {
          Point fingertip=w;
          fingertip.x+=(w.x-e.x)*beyond*w.ppm/length;
          fingertip.y+=(w.y-e.y)*beyond*w.ppm/length;
          consider(hand,"fingers",fingertip,.047f);
        }
      }
    }
    // Estimate each hip socket from shoulder breadth. The native handles
    // expose only the pelvis centre, so a centre-to-knee line misses thighs.
    Point hip=pelvis;
    if(shoulders && valid(hip)) {
      hip.x+=.54f*(points[shoulder].x-top.x);
      hip.y+=.54f*(points[shoulder].y-top.y);
    }
    limb(hips,knee,hip,"thigh",.085f);
    limb(knee,ankle,points[knee],"shin",.068f);
  }
  return picker.hit();
}
} // namespace interaction_touch
