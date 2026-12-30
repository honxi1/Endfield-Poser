#pragma once
#include "math/quat_math.h"
#include <string>
#include <vector>
#include <cstddef>

namespace poser {
enum class MotionOwner { none, interaction };
// One value owns the actor's identity, pose caches and freeze settings. Copying
// or swapping a context automatically includes newly added actor fields.
template<class Bone, class AllBone, class Accessory, class Chain, size_t N>
struct BasicActorContext {
  void *animator=nullptr,*component=nullptr,*entity=nullptr,*capture=nullptr;
  bool changed=false,frozen=false,accessoriesFrozen=false;
  bool animatorEnabled=true,rest=false;
  int count=0,revision=0;
  MotionOwner motionOwner=MotionOwner::none;
  std::string key;
  Bone human[N]{};
  Quat restRot[N]{};
  Vec3 restPos[N]{};
  std::vector<AllBone> bones;
  std::vector<Accessory> accessories;
  std::vector<Chain> chains;
};
}
