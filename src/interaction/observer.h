#pragma once
#include "interaction/grab_projection.h"
#include <optional>

namespace interaction::observer {
// Both the HMD centre and the desktop camera use this same displacement
// from the displayed hips. Reflect Z after undoing the actor's heading.
inline std::optional<Vec3> fromWorldOffset(Vec3 delta,Quat sourceToWorld) {
  const float qLength = QuatLen(sourceToWorld);
  if (!std::isfinite(qLength) || qLength<=1e-6f || Dot(delta,delta)<1e-8f) return {};
  const Vec3 local = Conj(NormQ(sourceToWorld))*delta;
  if (!std::isfinite(local.x) || !std::isfinite(local.y) || !std::isfinite(local.z)) return {};
  return Vec3{local.x,local.y,-local.z};
}

// Camera offset in solver metres, relative to the displayed hips. The caller
// supplies the same column-major view and fixed basis as the grab handles.
inline std::optional<Vec3> fromView(const float view[16],Vec3 hips,Quat sourceToWorld) {
  if (!view || !std::isfinite(hips.x) || !std::isfinite(hips.y) || !std::isfinite(hips.z))
    return {};
  for (int i=0; i<16; ++i) if (!std::isfinite(view[i])) return {};
  constexpr float eps = 10*FLT_EPSILON;
  if (std::abs(view[3])>eps || std::abs(view[7])>eps ||
      std::abs(view[11])>eps || std::abs(view[15]-1)>eps) return {};

  // For V = [A | t], solve A*(camera - hips) = -(A*hips + t) in double.
  // This preserves sub-metre offsets at distant origins and permits either
  // handedness, including Unity's reflection of the camera's forward axis.
  double a[3][4]{};
  for (int r=0; r<3; ++r) {
    for (int c=0; c<3; ++c) a[r][c] = view[4*c+r];
    if (a[r][0]*a[r][0]+a[r][1]*a[r][1]+a[r][2]*a[r][2]<1e-12) return {};
    a[r][3] = -(a[r][0]*hips.x+a[r][1]*hips.y+a[r][2]*hips.z+view[12+r]);
  }
  if (!grab::detail::solve<3>(a)) return {};
  for (const auto &row : a) if (!(std::abs(row[3])<=FLT_MAX)) return {};
  return fromWorldOffset({float(a[0][3]),float(a[1][3]),float(a[2][3])},sourceToWorld);
}
} // namespace interaction::observer
