#pragma once
#include "interaction/grab_projection.h"
#include <cstdint>
#include <optional>
#include <vector>

namespace interaction_view {
// One final camera and the displayed rig it observed. Accessed only under
// the pose lock. No Unity handles or borrowed matrix pointers survive a tick.
struct Frame {
  float view[16]{}, projection[16]{};
  interaction::grab::Viewport rect{};
  std::vector<std::optional<Vec3>> points;
  double at=0;
  uint64_t grant=0;
  int revision=-1;
  bool manager=false;
  bool fresh(double now,uint64_t sessionGrant,int rig) const {
    return at>0 && now>=at && now-at<=.15 && grant==sessionGrant && revision==rig;
  }
  interaction::grab::Camera camera(float width,float height) const {
    return {view,projection,width,height,rect};
  }
  bool project(size_t i,float width,float height,float &x,float &y) const {
    return i<points.size() && points[i] &&
           interaction::grab::project(camera(width,height),*points[i],x,y);
  }
};
} // namespace interaction_view
