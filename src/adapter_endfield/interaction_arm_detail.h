#pragma once
#include "game/interaction_motion.h"

// Engine poses contain a single chest and no intermediate MMD twist tracks.
// Resolve the missing axial motion on the final Endfield FK, after pin IK.
// The game's corrective_Elbow/Wrist and garment channels retain ownership.
namespace interaction_arm_detail {
struct State {
  using Helpers=std::array<camera_forearm::Binding,4>;
  struct Roll {
    float previous=0,value=0;
    bool active=false;

    // Elbow flexion near 180 degrees makes the twist projection unreliable.
    // Fade at the pole, unwrap noisy +/-180 crossings and cap the angular rate.
    float sample(Quat delta,Vec3 axis,float limit,float rate,float dt) {
      float angle=0;
      const float q=Dot(Vec3{delta.x,delta.y,delta.z},axis);
      const float confidence=mmd::Clamp((q*q+delta.w*delta.w)/.04f,0.f,1.f);
      if(!mmd::ArmTwistAngle(delta,axis,angle)) angle=0;
      if(active && std::abs(angle)>2.6f)
        angle=camera_forearm::Continuous(angle,previous,true);
      previous=angle;
      const float target=confidence*std::clamp(angle,-limit,limit);
      value=active?value+std::clamp(target-value,-dt*rate,dt*rate):target;
      active=true;
      return value;
    }
  };
  std::array<Roll,7> history{};
  double last=-1;

  template<class Available>
  bool apply(const mmd::RetargetProfile &p,mmd::SampledPose &pose,
             const Helpers &helpers,const interaction::Frame &frame,Available available) {
    const auto n=p.bones.size();
    if(!n || pose.write.size()!=n || pose.localRot.size()!=n || pose.worldRot.size()!=n ||
       pose.worldMatrix.size()!=n || pose.worldPos.size()!=n || !std::isfinite(frame.sourceTime))return false;
    const float dt=float(frame.sourceTime-last);
    if(last<0 || dt<0 || dt>.25f)history={};
    last=frame.sourceTime;
    auto valid=[&](int i){return i>=0 && size_t(i)<n && std::abs(QuatLen(pose.localRot[i])-1)<.001f;};
    auto driven=[&](int i){return valid(i) && p.bones[i].calibrated && pose.write[i] && available(i);};
    auto pair=[&](int a,int b){
      if(p.bones[b].parent!=a || !(Len(p.bones[b].localPos)>1e-5f))return false;
      const auto scale=p.bones[a].localScale;
      return scale.x>0 && std::abs(scale.x-scale.y)<.0001f*scale.x &&
             std::abs(scale.x-scale.z)<.0001f*scale.x;
    };
    // A rotation around the line between two joints cannot move the child.
    // Undo it in that child's local rotation so all descendants keep both
    // their world position and orientation, including an anchored wrist.
    auto share=[&](int a,int b,Vec3 axis,float angle){
      const auto turn=Quat::AxisAngle(axis,angle);
      pose.localRot[a]=NormQ(pose.localRot[a]*turn);
      pose.localRot[b]=NormQ(Conj(turn)*pose.localRot[b]);
    };
    bool changed=false;
    const int chest=p.roles[8],upperChest=p.roles[54];
    if(driven(chest) && driven(upperChest) && pair(chest,upperChest) &&
       std::abs(DotQ(pose.localRot[upperChest],p.bones[upperChest].localRot))>.99999f) {
      const Vec3 axis=Norm(p.bones[upperChest].localPos);
      const auto delta=Conj(p.bones[chest].localRot)*pose.localRot[chest];
      const float angle=history[6].sample(delta,axis,.65f,6.f,dt);
      share(chest,upperChest,axis,-.35f*angle);
      changed=true;
    }else history[6]={};

    for(int side=0;side<2;++side){
      const int shoulder=p.roles[11+side],upper=p.roles[13+side],lower=p.roles[15+side],hand=p.roles[17+side];
      if(!driven(upper) || !driven(lower) || !driven(hand)){
        history[side]=history[side+2]=history[side+4]={};
        continue;
      }
      // Work inwards. Removing some wrist pronation changes the amount
      // of residual roll measured at the elbow, then at the clavicle.
      for(int forearm=1;forearm>=0;--forearm) {
        const int k=2*forearm+side,a=forearm?lower:upper,b=forearm?hand:lower;
        const auto &tw=helpers[k];
        const int h0=tw.helpers[0],h1=tw.helpers[1];
        // Use only complete, pre-validated side branches. An authored twist
        // already written by the retargeter takes precedence over this pass.
        if(!pair(a,b) || !valid(h0) || !valid(h1) || pose.write[h0] || pose.write[h1] ||
           p.bones[h0].parent!=a || p.bones[h1].parent!=h0 ||
           !available(h0) || !available(h1)){
          history[k]={};
          continue;
        }
        const Vec3 axis=Norm(p.bones[b].localPos);
        const auto delta=pose.localRot[b]*Conj(p.bones[b].localRot);
        const float angle=history[k].sample(delta,axis,forearm?1.9f:1.4f,10.f,dt);
        const float transferred=angle*(forearm?.25f:.35f);
        share(a,b,axis,transferred);
        // Endfield's branches are serial. Each gets half the residual,
        // so the distal skin follows the full roll, never twice the roll.
        for(int j=0;j<2;++j){
          const int i=tw.helpers[j];
          pose.localRot[i]=NormQ(Quat::AxisAngle(tw.axes[j],.5f*(angle-transferred))*p.bones[i].localRot);
          pose.write[i]=true;
        }
        changed=true;
      }
      if(driven(shoulder) && pair(shoulder,upper)) {
        const Vec3 axis=Norm(p.bones[upper].localPos);
        const auto delta=pose.localRot[upper]*Conj(p.bones[upper].localRot);
        const float angle=history[4+side].sample(delta,axis,.9f,5.f,dt);
        share(shoulder,upper,axis,.18f*angle);
        changed=true;
      }else history[4+side]={};
    }
    if(changed)mmd::RebuildPoseWorld(p,pose);
    return changed;
  }
};
} // namespace interaction_arm_detail
