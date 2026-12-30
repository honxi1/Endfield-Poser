#pragma once
#include "adapter_endfield/interaction_feet.h"

// The solver's hands and feet are on a normalized skeleton. After retargeting,
// a stationary pin can still drift as the avatar bends or the leg IK changes
// pelvis height. Resolve the residual on the actual model, before Apply writes
// local rotations. Never move the Animator or modify the bind translations.
namespace interaction_anchors {
namespace detail {
using Point = std::optional<Vec3>;
using Part = interaction::grab::Part;
struct Chain {
  int a=-1,b=-1,c=-1;
  float upper=0,lower=0;
  Point middle,end;
  Vec3 pole;
  bool support=false;

  // Smallest translation of the chain root needed to make the goal reachable.
  // A pinned elbow or knee fixes the first link's length exactly.
  Vec3 correction(Vec3 base) const {
    const Vec3 delta=(middle?*middle:*end)-base;
    const float reach=Len(delta);
    if(reach<1e-6f) return {};
    const float available=middle?upper:
      std::clamp(reach,std::abs(upper-lower)+.00015f,upper+lower-.00015f);
    return delta*((reach-available)/reach);
  }
  void solve(const mmd::RetargetProfile &p,mmd::SampledPose &pose,Vec3 shift) const {
    using mmd::terrain::SetWorld;
    const Vec3 start=pose.worldPos[a],joint=pose.worldPos[b],tip=pose.worldPos[c];
    // A stance constraint already solved by the floor driver needs no second
    // IK pass unless the pin has moved the pelvis.
    if(support && !middle && Len(shift)<1e-6f) return;
    Vec3 sa=start,sb=joint,sc=tip;
    if(middle) {
      const Vec3 to=*middle-shift-start;
      if(Len(to)>1e-5f) sb=start+Norm(to)*upper;
      sc=end?*end-shift:sb+(tip-joint);
    } else {
      const Vec3 goal=*end-shift;
      if(Len(goal-tip)<1e-5f) return;
      const Vec3 along=Norm(tip-start);
      Vec3 bend=(joint-start)-along*Dot(joint-start,along);
      // Fully extended segments have no reliable bend plane.
      if(Len(bend)<.002f) bend=pole;
      SolveTwoBone(sa,sb,sc,goal,start+Norm(bend),true);
    }
    const auto orientation=pose.worldRot[c];
    const auto upperTurn=interaction_feet::Aim(joint-start,sb-sa);
    SetWorld(p,pose,a,NormQ(upperTurn*pose.worldRot[a]));
    if(Len(sc-sb)>1e-6f) {
      const auto lowerTurn=interaction_feet::Aim(pose.worldPos[c]-pose.worldPos[b],sc-sb);
      SetWorld(p,pose,b,NormQ(lowerTurn*pose.worldRot[b]));
    }
    // Keep the engine's palm/shoe orientation, including twist corrections.
    SetWorld(p,pose,c,orientation);
  }
};
} // namespace detail

inline bool Apply(const mmd::RetargetProfile &p,mmd::SampledPose &pose,
                  const mmd::Matrix &root,Quat heading,const interaction::Frame &frame,
                  Vec3 &travel) {
  using detail::Point;
  using detail::Part;
  using mmd::terrain::Finite;
  if(std::none_of(frame.anchorWorld.begin(),frame.anchorWorld.end(),
                  [](const auto &q){return q.has_value();})) return false;
  const auto n=p.bones.size();
  const float radius=frame.travelRadius;
  if(!n || pose.localRot.size()!=n || pose.worldRot.size()!=n ||
     pose.worldPos.size()!=n || pose.worldMatrix.size()!=n || pose.write.size()!=n ||
     !Finite(travel) || !Finite(root.position()) || !(std::abs(QuatLen(heading)-1)<.001f) ||
     !std::isfinite(radius) || radius<=0) return false;

  // Subtract the large game-world origin first. Both heading * travel and
  // the fixed point are already in Unity axes. Do not reflect Z a second time.
  auto model=root;
  model.m[12]=model.m[13]=model.m[14]=0;
  mmd::Matrix inverse;
  if(!mmd::Inverse(model,inverse)) return false;
  auto pin=[&](Part part,int side=0)->Point {
    const auto &fixed=frame.anchorWorld[int(part)+side];
    if(!fixed) return {};
    const Vec3 relative=*fixed-root.position();
    if(!Finite(relative) || Len(relative)>radius+3.f) return {};
    const auto goal=mmd::terrain::Point(inverse,relative-heading*travel);
    if(!Finite(goal) || Len(goal)>100) return {};
    return goal;
  };
  auto usable=[&](int i) {
    return i>=0 && size_t(i)<n && p.bones[i].calibrated && pose.write[i] &&
           Finite(pose.worldPos[i]) && std::abs(QuatLen(pose.worldRot[i])-1)<.001f;
  };
  const int hips=p.roles[0];
  if(!usable(hips)) return false;
  const auto hip=pin(Part::Hips);
  Vec3 shift{};
  int fixedBases=0;
  if(hip) {
    shift=*hip-pose.worldPos[hips];
    fixedBases=1;
  } else {
    // Shoulder handles are the origins of the two upper arms.
    for(int side=0;side<2;++side) {
      const auto shoulder=pin(Part::LeftShoulder,side);
      const int i=p.roles[13+side];
      if(shoulder && usable(i)) {
        shift=shift+(*shoulder-pose.worldPos[i]);
        ++fixedBases;
      }
    }
    if(fixedBases) shift=shift*(1.f/fixedBases);
  }

  std::array<detail::Chain,4> chains{};
  int count=0;
  bool constrained=fixedBases>0;
  for(int limb=0;limb<4;++limb) {
    const bool leg=limb>=2;
    const int side=limb%2,role=(leg?1:13)+side;
    auto &chain=chains[count];
    chain.a=p.roles[role];chain.b=p.roles[role+2];chain.c=p.roles[role+4];
    if(!usable(chain.a) || !usable(chain.b) || !usable(chain.c)) continue;
    chain.upper=Len(pose.worldPos[chain.b]-pose.worldPos[chain.a]);
    chain.lower=Len(pose.worldPos[chain.c]-pose.worldPos[chain.b]);
    if(!(chain.upper>.001f && chain.lower>.001f &&
         chain.upper+chain.lower<10.f)) continue;
    chain.middle=pin(leg?Part::LeftKnee:Part::LeftElbow,side);
    chain.end=pin(leg?Part::LeftAnkle:Part::LeftHand,side);
    if(chain.end || chain.middle) constrained=true;
    // Preserve the *post-grounding* ankle if the foot was supporting weight.
    // An explicit ankle pin takes precedence over its old contact.
    chain.support=leg && !chain.end && ((frame.feet && frame.feet->down[side]) ||
                                       (frame.fall && frame.fall->lift[side]<.015f));
    if(chain.support) chain.end=pose.worldPos[chain.c];
    if(!chain.middle && !chain.end) continue;
    const Vec3 bend=leg?Vec3{0,0,-1}:Vec3{0,-1,.4f};
    chain.pole=mmd::terrain::Point(inverse,heading*bend);
    ++count;
  }
  if(!constrained) return false;

  // Only translate the body when an endpoint is beyond the avatar's own
  // reach. Average simultaneous violations so contradictory pins neither
  // stretch a bone nor give one side permanent priority.
  for(int iteration=0;iteration<12;++iteration) {
    Vec3 delta{};
    int violations=0;
    for(int i=0;i<count;++i) {
      const auto &chain=chains[i];
      if(fixedBases && !chain.support) continue;
      const auto push=chain.correction(pose.worldPos[chain.a]+shift);
      if(Len(push)>.00001f) {delta=delta+push;++violations;}
    }
    if(!violations) break;
    shift=shift+delta*(1.f/violations);
  }
  // This is a residual correction. Large moves belong to the physics solver.
  // Limit it in metres, independently of model scale, and respect the host
  // travel radius even when a point lies outside the reachable volume.
  Vec3 adjust=Conj(heading)*mmd::terrain::Point(model,shift);
  const float distance=Len(adjust);
  if(!std::isfinite(distance)) return false;
  if(distance>.4f) adjust=adjust*(.4f/distance);
  Vec3 result=travel+adjust;
  if(Len(result)>radius) result=Norm(result)*radius;
  shift=mmd::terrain::Point(inverse,heading*(result-travel));
  if(!Finite(shift)) return false;
  for(int i=0;i<count;++i) chains[i].solve(p,pose,shift);
  travel=result;
  return true;
}
} // namespace interaction_anchors
