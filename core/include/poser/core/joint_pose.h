#pragma once
#include "quat_math.h"

namespace poser {

// Angular tolerance in radians, distance in the adapter's local units.
struct JointTolerance {
  float angle, distance;
};

// One local joint, scoped to one grant. The adapter validates its handle and
// performs all I/O. Only remember a write after the adapter confirms it.
class JointPose {
public:
  bool ownsRotation() const { return rotated_; }
  bool ownsPosition() const { return moved_; }
  Quat target() const { return target_; }

  Quat observe(Quat actual, JointTolerance tolerance) {
    if (!rotated_ || Quat::Angle(actual,written_) > tolerance.angle) original_ = actual;
    return original_;
  }

  // Call observe before writing (possibly during a whole-skeleton read).
  template<class Write>
  bool rotate(Quat target, float weight, Write write) {
    const auto value = Quat::Slerp(original_,target,weight);
    if (!write(value)) return false;
    remember(target,value);
    return true;
  }

  template<class Write>
  bool apply(Quat target, Vec3 actualPos, Vec3 targetPos, float weight,
             JointTolerance tolerance, Write write) {
    if (!moved_ || Len(actualPos-writtenPos_) > tolerance.distance) originalPos_ = actualPos;
    const auto pos = originalPos_ + (targetPos-originalPos_)*weight;
    const auto rot = Quat::Slerp(original_,target,weight);
    if (!write(pos,rot)) return false;
    writtenPos_ = pos;
    moved_ = true;
    remember(target,rot);
    return true;
  }

  // Another writer may have changed just one channel. Preserve that channel
  // and relinquish both claims, even if the value could not be restored.
  template<class ReadPos, class WritePos, class ReadRot, class WriteRot>
  void restore(JointTolerance tolerance, ReadPos readPos, WritePos writePos,
               ReadRot readRot, WriteRot writeRot) {
    if (moved_ && Len(readPos()-writtenPos_) <= tolerance.distance) writePos(originalPos_);
    if (rotated_ && Quat::Angle(readRot(),written_) <= tolerance.angle) writeRot(original_);
    forget();
  }
  void forget() { rotated_ = moved_ = false; }

private:
  void remember(Quat target, Quat value) {
    target_ = target;
    written_ = value;
    rotated_ = true;
  }
  Quat original_{}, written_{}, target_{};
  Vec3 originalPos_{}, writtenPos_{};
  bool rotated_ = false, moved_ = false;
};

} // namespace poser
