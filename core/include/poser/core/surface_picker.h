#pragma once
#include <algorithm>
#include <cmath>
#include <limits>

namespace poser::picking {
struct Point {
  float x=0,y=0,ppm=0,depth=0; // client pixels, pixels/metre, depth increasing away from camera
  bool active=false;
};
struct Hit {
  int index=-1;
  const char *zone="";
  float surface=(std::numeric_limits<float>::max)();
};

inline bool usable(const Point &p) {
  return p.active && p.ppm>0 && std::isfinite(p.ppm) && std::isfinite(p.depth) &&
         std::isfinite(p.x) && std::isfinite(p.y);
}
inline Point mix(const Point &a,const Point &b,float t) {
  return {a.x+t*(b.x-a.x),a.y+t*(b.y-a.y),a.ppm+t*(b.ppm-a.ppm),
          a.depth+t*(b.depth-a.depth),true};
}

// Resolve projected discs and segments in front-to-back order at the cursor.
// The host supplies radii in metres and stable zone names, and chooses which
// joints are eligible. An explicit pin takes priority over ordinary surfaces.
class SurfacePicker {
  float x,y,pixel,margin;
  float nearest=(std::numeric_limits<float>::max)(),best=nearest;
  Hit result{};
  float distance(const Point &p) const { return std::hypot(x-p.x,y-p.y); }
public:
  SurfacePicker(float px,float py,float scale,float extra)
      : x(px),y(py),pixel(std::clamp(scale,.5f,3.f)),margin(extra) {}
  Hit hit() const { return result; }
  void pin(int i,const char *zone,const Point &p) {
    if(!usable(p)) return;
    const float d=distance(p);
    if(d<nearest && d<=(std::max)(16.f*pixel,.055f*p.ppm)) {
      nearest=d;
      result={i,zone};
    }
  }
  void consider(int i,const char *zone,const Point &p,float radius,bool joint=false) {
    if(nearest<(std::numeric_limits<float>::max)() || !usable(p) || !(radius>=0)) return;
    const float d=distance(p);
    if(d>(std::max)((joint?14.f:7.f)*pixel,(radius+margin)*p.ppm)) return;
    const float r=d/p.ppm;
    const float front=std::sqrt((std::max)(0.f,radius*radius-r*r));
    const bool direct=joint && d<=(std::max)(10.f*pixel,.043f*p.ppm);
    const float score=p.depth-front+.28f*r-(direct?.078f:0.f);
    if(score<best) {best=score;result={i,zone,p.depth-front};}
  }
  float along(const Point &a,const Point &b) const {
    const float vx=b.x-a.x,vy=b.y-a.y;
    const float length2=vx*vx+vy*vy;
    return length2>1.f?((x-a.x)*vx+(y-a.y)*vy)/length2:0.f;
  }
  void segment(int start,int end,const Point &a,const Point &b,const char *zone,float radius,
               bool startFixed=false,bool endFixed=false) {
    if(!usable(a) || !usable(b) || (startFixed && endFixed)) return;
    const float t=along(a,b);
    if(t<=0.f || t>=1.f) return;
    consider(startFixed?end:endFixed?start:t<.5f?start:end,zone,mix(a,b,t),radius);
  }
};
} // namespace poser::picking
