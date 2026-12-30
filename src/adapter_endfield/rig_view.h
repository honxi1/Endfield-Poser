#pragma once
#include <algorithm>

namespace endfield_rig {
// Mat4Compose supplies a column-major rigid transform with +Z forward.
// Unity's camera space looks down -Z, so flip the last row of [R^T | -R^T t].
inline void CameraView(const float world[16], float view[16]) {
  float result[16]{};
  for (int row = 0; row < 3; ++row) {
    const float sign = row == 2 ? -1.f : 1.f;
    double translation = 0;
    for (int col = 0; col < 3; ++col) {
      const float axis = sign * world[4 * row + col];
      result[4 * col + row] = axis;
      translation -= double(axis) * world[12 + col];
    }
    result[12 + row] = float(translation);
  }
  result[15] = 1;
  std::copy_n(result, 16, view);
}
} // namespace endfield_rig
