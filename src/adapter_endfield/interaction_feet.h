#pragma once
#include "game/interaction_motion.h"
#include "math/mmd_terrain.h"

namespace interaction_feet {
// Tiny angular corrections are visible at a planted ankle. Retain the
// regular opposite-vector fallback without rounding a small bend to zero.
inline Quat Aim(Vec3 from,Vec3 to) {
  from=Norm(from);to=Norm(to);
  float w=1+Dot(from,to);
  if(w<1e-5f) return Quat::FromTo(from,to);
  const auto v=Cross(from,to);
  return NormQ({v.x,v.y,v.z,w});
}
// The Avatar's head-to-hips vector can tilt forward. Use its heading for
// displacement and mouse input, never its pitch as a walking slope.
inline Quat Level(Quat basis) {
  Vec3 x=basis*Vec3{1,0,0};
  x.y=0;
  if(Len(x)<1e-5f) return {};
  x=Norm(x);
  return mmd::Basis(x,{0,1,0},{-x.z,0,x.x});
}

// Grab coordinates keep their grant-time heading even if the game turns
// the Animator. Apply only that yaw difference to a fresh model-space pose.
// SetWorld converts through the actual hip parent and updates FK before IK.
inline Quat AlignHeading(const mmd::RetargetProfile &p,mmd::SampledPose &pose,
                         const mmd::Matrix &model,Quat heading,Quat sourceBasis) {
  const int hips=p.roles[0];
  if(hips<0 || !p.bones[hips].calibrated || !pose.write[hips]) return {};
  const Quat root=mmd::Rotation(model);
  const Quat current=Level(NormQ(root*sourceBasis));
  const Quat yaw=NormQ(heading*Conj(current));
  if(yaw.x*yaw.x+yaw.y*yaw.y+yaw.z*yaw.z<1e-12f) return {};
  const Quat correction=NormQ(Conj(root)*yaw*root);
  mmd::terrain::SetWorld(p,pose,hips,NormQ(correction*pose.worldRot[hips]));
  return correction;
}

// Project a heel or a rolling forefoot onto the floor. Bind ankle height
// includes the heel of the actor's shoe. A tall heel adds vertical height
// in stance, but does not add that height behind a reclined ankle.
inline float FallHeight(float shoe,const interaction::FallSupport &fall,int side) {
  constexpr float ankle=.082f;
  const float pitch=fall.pitch[side], c=std::cos(pitch), s=std::sin(pitch);
  const float lift=fall.lift[side];
  if(pitch<0) {
    // No mesh in an Avatar profile. Estimate the rear contact from the
    // unheeled foot, capped for small feet, as in the reference VRM rig.
    const float heel=.6f*(std::min)(shoe,ankle);
    return lift+(std::max)(0.f,shoe*c-heel*s);
  }
  // Same two roll contacts as the local solver. As the shoe tips forward,
  // the heel-height difference fades out around the ball of the foot.
  const float support=(std::max)({ankle,.076f*c+.178f*s,ankle*c+.161f*s});
  return lift+support+(shoe-ankle)*(std::max)(0.f,c-.40f*s);
}

struct Driver {
  struct Foot {
    bool planted=false;
    Vec3 anchor{}, origin{};
  };
  std::array<Foot,2> feet{};
  std::array<Quat,6> correction{},fromCorrection{};
  float height=0,fromHeight=0;
  double last=-1, transition=-1;
  uint64_t alignment=0;
  bool active=false,falling=false;

  // Keep the FK slide and knee bend through a fall. Shorten the horizontal
  // reach only when the new height would otherwise stretch the actor's leg.
  bool recoveryTargets(const mmd::RetargetProfile &p,const mmd::SampledPose &pose,
                       const mmd::Matrix &model,const interaction::FallSupport &fall,
                       Vec3 &shift,mmd::terrain::Output &targets) const {
    using mmd::terrain::Point;
    auto joint=[&](int role){return Point(model,pose.worldPos[p.roles[role]]);};
    auto rest=[&](int role){return Point(model,p.bones[p.roles[role]].restPos);};
    const float base=(std::min)(rest(5).y,rest(6).y);
    const float floor=base>0 && base<.4f ? 0.f : base-.082f;
    // Scale the standing correction away as the pelvis approaches the
    // floor. An absolute drop copied from a shorter avatar leaves a gap.
    const float standing=fall.hip-shift.y;
    const float u=mmd::Clamp((fall.hip-.082f)/(std::max)(.01f,standing-.082f),0.f,1.f);
    const float blend=u*u*(3-2*u);
    const float low=floor+fall.hip-joint(0).y;
    shift.y=low+(shift.y+fromHeight-low)*blend;
    std::array<float,2> reach{};
    for(int side=0;side<2;++side) {
      const Vec3 hip=joint(1+side),knee=joint(3+side),ankle=joint(5+side);
      reach[side]=(Len(hip-knee)+Len(ankle-knee))*.999f;
      if(!(reach[side]>.05f)) return false;
      auto &goal=targets.ankle[side];
      goal=ankle;
      goal.y=floor+FallHeight(rest(5+side).y-floor,fall,side);
      shift.y=(std::min)(shift.y,goal.y+reach[side]-hip.y);
      targets.solve[side]=true;
    }
    if(!std::isfinite(shift.y) || std::abs(shift.y)>1.5f) return false;
    for(int side=0;side<2;++side) {
      auto &goal=targets.ankle[side];
      goal.y-=shift.y;
      const Vec3 hip=joint(1+side);
      const float dx=goal.x-hip.x,dz=goal.z-hip.z,dy=goal.y-hip.y;
      const float r2=(std::max)(0.f,reach[side]*reach[side]-dy*dy);
      if(dx*dx+dz*dz>r2) {
        const float k=std::sqrt(r2/(dx*dx+dz*dz));
        goal.x=hip.x+dx*k;
        goal.z=hip.z+dz*k;
      }
    }
    return true;
  }

  bool walkingTargets(const mmd::RetargetProfile &p,const mmd::SampledPose &pose,
                      const mmd::Matrix &model,const interaction::FootContacts &contact,
                      Vec3 origin,Quat heading,Vec3 travel,Vec3 &shift,mmd::terrain::Output &targets,
                      float travelRadius) {
    using mmd::terrain::Point;
    const Vec3 pelvis=Point(model,p.bones[p.roles[0]].restPos);
    const float ground=(std::min)(contact.ankle[0].y,contact.ankle[1].y);
    std::array<float,2> ceiling;
    for(int side=0;side<2;++side) {
      auto &foot=feet[side];
      const int a=p.roles[1+side],b=p.roles[3+side],c=p.roles[5+side];
      const Vec3 hip=Point(model,pose.worldPos[a]);
      const Vec3 knee=Point(model,pose.worldPos[b]);
      const Vec3 ankle=Point(model,pose.worldPos[c]);
      const float length=Len(knee-hip)+Len(ankle-knee);
      if(!(length>.05f)) return false;
      const float lift=contact.down[side]?0:contact.ankle[side].y-ground;
      auto &goal=targets.ankle[side];
      goal=pelvis+heading*(travel+contact.ankle[side]);
      goal.y=Point(model,p.bones[c].restPos).y+lift;
      if(contact.down[side]) {
        if(!foot.planted || Len(foot.origin-origin)>.1f) foot={true,goal,origin};
        goal=foot.anchor+(foot.origin-origin);
      } else foot={};
      targets.solve[side]=true;
      // The source legs can be longer than the actor's. Lower only the visual
      // hips so both chains can reach, preserving the source's knee softness.
      const float dx=goal.x-hip.x-shift.x,dz=goal.z-hip.z-shift.z;
      const float reach=(std::min)(.997f*length,Len(ankle-hip));
      const float vertical=std::sqrt((std::max)(0.f,reach*reach-dx*dx-dz*dz));
      ceiling[side]=goal.y+vertical-hip.y;
    }
    // Round off the crossover of the two legs' reach limits over 4 mm.
    const float overlap=(std::max)(0.f,.004f-std::abs(ceiling[0]-ceiling[1]));
    const float desired=(std::min)(ceiling[0],ceiling[1])-overlap*overlap/.016f;
    if(!std::isfinite(desired) || std::abs(desired-travel.y)>.25f) return false;
    const float limit=std::sqrt((std::max)(0.f,travelRadius*travelRadius-shift.x*shift.x-shift.z*shift.z));
    shift.y=mmd::Clamp(desired,-limit,limit);
    for(auto &goal:targets.ankle) goal=goal-shift;
    return true;
  }

  // Inputs are from a single interpolated sample. Work relative to the model
  // origin to preserve millimetres even far from the game's world origin.
  bool apply(const mmd::RetargetProfile &p,mmd::SampledPose &pose,
             const mmd::Matrix &root,Quat heading,const interaction::Frame &sample,
             uint64_t epoch,Vec3 &travel,Quat headingCorrection={}) {
    using namespace mmd::terrain;
    const double time=sample.sourceTime;
    if(epoch!=alignment || time<last || time-last>.25) *this={};
    alignment=epoch;
    const bool walking=sample.feet.has_value();
    const bool recovery=sample.fall.has_value() && !walking;
    if(last>=0 && (walking!=active || recovery!=falling)) {
      transition=time;
      fromCorrection=correction;
      fromHeight=height;
    }
    active=walking;
    falling=recovery;
    last=time;
    const float blend=transition<0?1.f:mmd::Clamp(float((time-transition)/.12),0.f,1.f);
    const float weight=blend*blend*(3-2*blend);
    if(!walking) feet={};
    if(!walking && !recovery && weight>=1) {height=0;correction={};return false;}
    for(int r=0;r<=6;++r) {
      int i=p.roles[r];
      if(i<0 || !pose.write[i] || !p.bones[i].calibrated) {*this={};return false;}
    }
    if(!walking && !recovery) {
      // Release the *correction*, never freeze a knee or hold a shoe through a fall.
      for(int r=1;r<=6;++r) {
        auto &q=pose.localRot[p.roles[r]];
        correction[r-1]=Quat::Slerp(fromCorrection[r-1],{},weight);
        q=NormQ(q*correction[r-1]);
      }
      height=fromHeight*(1-weight);
      travel.y+=height;
      Rebuild(p,pose);
      return false;
    }
    auto model=root;
    const Vec3 origin=root.position();
    model.m[12]=model.m[13]=model.m[14]=0;
    Vec3 shift=heading*travel;
    Output targets;
    const bool valid=recovery
        ? recoveryTargets(p,pose,model,*sample.fall,shift,targets)
        : walkingTargets(p,pose,model,*sample.feet,origin,heading,travel,shift,targets,sample.travelRadius);
    if(!valid) {*this={};return false;}
    std::array<Quat,6> original;
    for(int r=1;r<=6;++r) original[r-1]=pose.localRot[p.roles[r]];
    if(!SolveFeet(p,pose,model,targets,Aim)) {*this={};return false;}
    // Preserve the actor's shoe angle. Map the source's yaw and toe lift
    // around the level walking axes instead of the tilted head-to-hip axis.
    const auto rest=[&](int role){return p.bones[p.roles[role]].restPos;};
    const Quat basis=mmd::BodyBasis(rest(13),rest(14),rest(0),rest(10));
    // The hips already carry the turn. Rotate both the shoe's reference
    // and its motion axes with them so the turn is applied exactly once.
    const Quat level=NormQ(Conj(mmd::Rotation(model))*heading*Conj(headingCorrection*basis));
    for(int side=0;side<2;++side) {
      const int i=p.roles[5+side],parent=p.bones[i].parent;
      const Quat bind=headingCorrection*p.bones[i].restRot;
      const Quat ankle=level*(pose.worldRot[i]*Conj(bind))*Conj(level)*bind;
      pose.localRot[i]=NormQ((parent<0?Quat{}:Conj(pose.worldRot[parent]))*ankle);
    }
    for(int r=1;r<=6;++r) {
      auto &q=pose.localRot[p.roles[r]];
      if(weight<1) q=Quat::Slerp(NormQ(original[r-1]*fromCorrection[r-1]),q,weight);
      correction[r-1]=Quat::Delta(original[r-1],q);
    }
    height=fromHeight*(1-weight)+(shift.y-travel.y)*weight;
    travel.y+=height;
    // Retain the same root limit that was used to decode the sampled pose.
    const float radius2=(std::max)(0.f,sample.travelRadius*sample.travelRadius-travel.y*travel.y);
    const float flat2=travel.x*travel.x+travel.z*travel.z;
    if(flat2>radius2) {
      const float k=std::sqrt(radius2/flat2);
      travel.x*=k;travel.z*=k;
    }
    Rebuild(p,pose);
    return true;
  }
};
} // namespace interaction_feet
