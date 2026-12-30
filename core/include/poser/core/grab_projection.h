#pragma once
#include "quat_math.h"
#include <algorithm>
#include <cfloat>
#include <cmath>

namespace poser::projection {
// Viewport rectangle, normalized from the bottom left of the client area.
struct Viewport {
  float x = 0, y = 0, width = 1, height = 1;
};
// Borrowed for one call. Column-major view and projection, -Z forward in
// view space. Pixels and client size use a top-left origin.
struct Camera {
  const float *view = nullptr, *proj = nullptr;
  float width = 0, height = 0;
  Viewport rect{};
};
struct Drag {
  Vec3 origin{}, normal{}, last{};
  double offsetX = 0, offsetY = 0;
};

namespace detail {
inline bool inside(const Camera &c,double x,double y) {
  return x>=0 && x<c.width && y>=0 && y<c.height;
}

// Scaled partial pivoting. Reject degenerate cameras and rays parallel to
// the drag plane instead of manufacturing a very distant target.
template<int N> inline bool solve(double (&a)[N][N+1]) {
  for (auto &row : a) {
    double scale = 0;
    for (int i=0; i<N; ++i) scale = (std::max)(scale,std::abs(row[i]));
    if (!(scale>0)) return false;
    for (double &value : row) value /= scale;
  }
  for (int i=0; i<N; ++i) {
    int pivot = i;
    for (int r=i+1; r<N; ++r)
      if (std::abs(a[r][i])>std::abs(a[pivot][i])) pivot=r;
    if (std::abs(a[pivot][i])<1e-10) return false;
    if (pivot!=i) std::swap(a[pivot],a[i]);
    const double d = a[i][i];
    for (int k=i; k<=N; ++k) a[i][k] /= d;
    for (int r=0; r<N; ++r) if (r!=i) {
      const double factor = a[r][i];
      for (int k=i; k<=N; ++k) a[r][k] -= factor*a[i][k];
    }
  }
  return true;
}

struct Projection {
  double clip[4][4]{}; // world -> homogeneous clip, stored by row
  double left = 0, top = 0, width = 0, height = 0;
  bool covers(double x,double y) const {
    return x>=left && x<left+width && y>=top && y<top+height;
  }
  bool prepare(const Camera &c) {
    if (!c.view || !c.proj || !std::isfinite(c.width) || !std::isfinite(c.height) ||
        c.width<1 || c.height<1) return false;
    const auto &r = c.rect;
    if (!(r.x>=0 && r.y>=0 && r.width>0 && r.height>0 &&
          r.x+r.width<=1 && r.y+r.height<=1)) return false;
    left = c.width*r.x;
    width = c.width*r.width;
    height = c.height*r.height;
    top = c.height-c.height*r.y-height;
    if (width<1 || height<1) return false;
    for (int i=0; i<16; ++i)
      if (!std::isfinite(c.view[i]) || !std::isfinite(c.proj[i])) return false;
    // Matrix inversion can leave float noise in the affine row. Snap that
    // row to [0,0,0,1] so distant world coordinates cannot amplify the error.
    constexpr float eps = 10*FLT_EPSILON;
    if (std::abs(c.view[3])>eps || std::abs(c.view[7])>eps ||
        std::abs(c.view[11])>eps || std::abs(c.view[15]-1)>eps) return false;
    double rank[4][5]{};
    for (int row=0; row<4; ++row) for (int col=0; col<4; ++col) {
      if (col==3) rank[row][col] = c.proj[12+row];
      for (int k=0; k<3; ++k)
        rank[row][col] += double(c.proj[4*k+row])*c.view[4*col+k];
      clip[row][col] = rank[row][col];
    }
    // Dropping the affine view translation preserves rank and keeps a far
    // world origin from dominating the pivot scales.
    for (int row=0; row<4; ++row) rank[row][3]=c.proj[12+row];
    return solve<4>(rank);
  }
  bool pixel(const Camera &c,double px,double py,double pz,double &x,double &y) const {
    if (!std::isfinite(px) || !std::isfinite(py) || !std::isfinite(pz)) return false;
    const double z = c.view[2]*px + c.view[6]*py + c.view[10]*pz + c.view[14];
    if (!(z<0)) return false;
    auto dot = [&](int row) {
      const auto &r = clip[row];
      return r[0]*px+r[1]*py+r[2]*pz+r[3];
    };
    const double w = dot(3);
    if (!(w>1e-6) || std::abs(dot(2))>w) return false;
    x = left+(1+dot(0)/w)*.5*width;
    y = top+(1-dot(1)/w)*.5*height;
    // An active drag may cross a camera border while still inside the client.
    return inside(c,x,y);
  }
  bool pixel(const Camera &c,Vec3 p,double &x,double &y) const {
    return pixel(c,p.x,p.y,p.z,x,y);
  }
};
} // namespace detail

inline bool project(const Camera &c,Vec3 world,float &x,float &y,float *pixelsPerMetre=nullptr) {
  detail::Projection p;
  double sx,sy;
  if (!p.prepare(c) || !p.pixel(c,world,sx,sy) || !p.covers(sx,sy)) return false;
  if (pixelsPerMetre) {
    // Vertical screen scale at the selected joint's depth, in client
    // pixels. clip.w also handles orthographic and asymmetric viewports.
    const auto &r=p.clip[3];
    const double w=r[0]*world.x+r[1]*world.y+r[2]*world.z+r[3];
    *pixelsPerMetre=float(std::clamp(std::abs(.5*p.height*c.proj[5]/w),1.,20000.));
  }
  x=float(sx); y=float(sy);
  return true;
}

inline bool begin(Drag &drag,const Camera &c,Vec3 joint,float mouseX,float mouseY) {
  detail::Projection p;
  double x,y;
  if (!detail::inside(c,mouseX,mouseY) || !p.prepare(c) || !p.covers(mouseX,mouseY) ||
      !p.pixel(c,joint,x,y) || !p.covers(x,y)) return false;
  const Vec3 normal = Norm({-c.view[2],-c.view[6],-c.view[10]});
  if (!(Len(normal)>.99f)) return false;
  drag = {joint,normal,joint,x-mouseX,y-mouseY};
  return true;
}

// depthMeters is absolute relative to the original plane. Positive pushes
// away from the starting camera. On failure neither drag nor target changes.
inline bool move(Drag &drag,const Camera &c,float mouseX,float mouseY,Vec3 &target,
                 float depthMeters=0,bool clampOffset=false) {
  detail::Projection p;
  if (!detail::inside(c,mouseX,mouseY) || !std::isfinite(depthMeters) || !p.prepare(c)) return false;
  double x=mouseX+drag.offsetX, y=mouseY+drag.offsetY;
  // Surface picks can begin well away from the joint centre. Keep this
  // offset from dropping an active grip before the cursor leaves the client.
  if (clampOffset) {
    x=std::clamp(x,.5,double(c.width)-.5);
    y=std::clamp(y,.5,double(c.height)-.5);
  }
  if (!detail::inside(c,x,y)) return false;
  // The two constraints clip.xy = ndc.xy * clip.w describe a line for
  // perspective, off-axis and orthographic projections alike. Intersect
  // that line with the fixed world plane, without sampling the actor again.
  const double nx=2*(x-p.left)/p.width-1, ny=1-2*(y-p.top)/p.height;
  double a[3][4]{};
  for (int k=0; k<4; ++k) {
    a[0][k] = p.clip[0][k]-nx*p.clip[3][k];
    a[1][k] = p.clip[1][k]-ny*p.clip[3][k];
  }
  a[0][3] *= -1; a[1][3] *= -1;
  a[2][0]=drag.normal.x; a[2][1]=drag.normal.y; a[2][2]=drag.normal.z;
  a[2][3]=a[2][0]*drag.origin.x+a[2][1]*drag.origin.y+a[2][2]*drag.origin.z+depthMeters;
  if (!detail::solve<3>(a)) return false;
  for (const auto &row : a) if (!(std::abs(row[3])<=FLT_MAX)) return false;
  // Test the plane intersection before narrowing to a float position.
  // Far from the origin a single float step can span several screen pixels.
  double sx,sy;
  if (!p.pixel(c,a[0][3],a[1][3],a[2][3],sx,sy) || std::abs(sx-x)>.5 || std::abs(sy-y)>.5) return false;
  const Vec3 next{float(a[0][3]),float(a[1][3]),float(a[2][3])};
  if (!p.pixel(c,next,sx,sy)) return false;
  target=drag.last=next;
  return true;
}
} // namespace poser::projection
