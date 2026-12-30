#pragma once
#include "adapter_endfield/interaction_feet.h"
#include "adapter_endfield/interaction_rig.h"

// Fit the last part of the reach on the retargeted character. All points
// below are from the same FK sample, in model space before root translation.
namespace interaction_cheek {
template<class Available>
bool Apply(const mmd::RetargetProfile &p,mmd::SampledPose &pose,
           const interaction_rig::Rig &rig,const interaction::Frame &frame,Available available) {
  using interaction_rig::Region;
  using mmd::terrain::Finite;
  const auto &cue=frame.cheekContact;
  if(!(cue.reach>.38f && cue.reach<=1) || (cue.side!=1 && cue.side!=-1) ||
     frame.fall || std::any_of(frame.anchorWorld.begin(),frame.anchorWorld.end(),
                              [](const auto &v){return v.has_value();}))return false;
  const auto n=p.bones.size();
  if(pose.worldPos.size()!=n || pose.worldRot.size()!=n || pose.localRot.size()!=n ||
     pose.worldMatrix.size()!=n || pose.write.size()!=n)return false;
  auto valid=[&](int i){return i>=0 && size_t(i)<n && Finite(pose.worldPos[i]);};
  const int side=cue.side>0?0:1,base=24+15*side;
  const int head=p.roles[10],hips=p.roles[0],a=p.roles[13+side],b=p.roles[15+side],w=p.roles[17+side];
  const int index=p.roles[base+5],middle=p.roles[base+8];
  for(int i:{a,b,w,head,index,middle})
    if(!valid(i) || !pose.write[i] || !p.bones[i].calibrated ||
       !(std::abs(QuatLen(pose.worldRot[i])-1)<.001f) || !available(i))return false;
  for(int j:{3,4,6,7}) {
    const int i=p.roles[base+j];
    if(!valid(i) || !pose.write[i] || !available(i))return false;
  }
  if(!valid(hips) || !valid(p.roles[13]) || !valid(p.roles[14]))return false;
  const auto &q=pose.worldPos;
  // Face markers are read-only children of the head, not Humanoid channels.
  Vec3 cheek{},lips{};
  int count=0,mouth=0;
  for(const auto &s:rig.sites) {
    if(!valid(s.index))continue;
    if(s.region==Region::Cheek && s.side==cue.side){cheek=cheek+q[s.index];++count;}
    if(s.region==Region::Lips){lips=lips+q[s.index];++mouth;}
  }
  if(!count)return false;
  cheek=cheek*(1.f/count);
  const auto rest=mmd::BodyBasis(p.bones[p.roles[13]].restPos,p.bones[p.roles[14]].restPos,
                                 p.bones[hips].restPos,p.bones[head].restPos);
  const auto facing=NormQ(pose.worldRot[head]*Conj(p.bones[head].restRot)*rest);
  const Vec3 lateral=facing*Vec3{float(cue.side),0,0},up=facing*Vec3{0,1,0},front=facing*Vec3{0,0,-1};
  const float width=Dot(cheek-q[head],lateral),depth=Dot(cheek-q[head],front);
  if(!(width>.01f && width<.11f && depth>.015f && depth<.15f))return false;
  const auto normal=Norm(lateral*width+front*depth);
  const auto tangent=Norm(lateral*depth-front*width);
  // Cheek controls sit inside the head. Estimate skin depth from the lips
  // and keep the finger centreline a pad's thickness off that skin.
  const float inset=mouth?std::clamp(.55f*Dot(lips*(1.f/mouth)-cheek,front),0.f,.019f):.01f;
  const auto target=cheek+front*inset+normal*.008f+tangent*cue.x+up*(.003f+cue.y);
  // The pad is partway along the last phalanx. Endfield exports a terminal
  // Nub after each distal joint. Use the previous link if it was stripped.
  const auto fingerPad=[&](int i,int previous){
    Vec3 link=q[i]-q[previous];
    if(valid(i+1) && p.bones[i+1].parent==i && p.bones[i+1].name.find("Nub")!=std::string::npos &&
       Len(q[i+1]-q[i])>.005f && Len(q[i+1]-q[i])<.045f)link=q[i+1]-q[i];
    return q[i]+link*.55f;
  };
  const auto padIndex=fingerPad(index,p.roles[base+4]),padMiddle=fingerPad(middle,p.roles[base+7]);
  const auto pad=(padIndex+padMiddle)*.5f-q[w];
  Quat hand;
  if(!Finite(target) || !(Len(pad)>.045f && Len(pad)<.22f) ||
     !mmd::PalmBasis(q[w],q[w]+pad,padIndex,padMiddle,hand))return false;
  // Orient the pads toward the face. Palm handedness reverses on the
  // opposite arm. Keep the heel of the hand outside the lower jaw.
  const auto fingers=Norm(up-normal*.20f-tangent*.14f);
  const auto across=Norm(Cross(normal,fingers))*float(cue.side);
  auto turn=NormQ(mmd::Basis(fingers,across,Cross(fingers,across))*Conj(hand));
  const float upper=Len(q[b]-q[a]),lower=Len(q[w]-q[b]);
  if(!(upper>.04f && lower>.04f && upper+lower<1.5f))return false;
  // When the head turns toward the shoulder, pivot about the contact so
  // the wrist never needs to fold the elbow completely shut.
  const auto line=target-q[a],rotated=turn*pad;
  const float d=Len(line),minimum2=(upper-lower)*(upper-lower)+.27f*upper*lower;
  if(!(d>1e-4f))return false;
  const auto axis=line*(1.f/d);
  const float limit=(d*d+Dot(pad,pad)-minimum2)/(2*d);
  if(Dot(rotated,axis)>limit && limit>-Len(pad)){
    const auto projected=rotated-axis*Dot(rotated,axis);
    if(Len(projected)>1e-5f) {
      const auto pivot=axis*limit+Norm(projected)*std::sqrt((std::max)(0.f,Dot(pad,pad)-limit*limit));
      turn=NormQ(interaction_feet::Aim(rotated,pivot)*turn);
    }
  }
  const float t=(cue.reach-.38f)/.62f,blend=t*t*(3-2*t);
  const auto wrist=NormQ(Quat::Slerp({},turn,blend)*pose.worldRot[w]);
  const auto end=q[w]+(target-turn*pad-q[w])*blend+normal*(.09f*blend*(1-blend));
  if(!Finite(end) || !(std::abs(QuatLen(wrist)-1)<.001f))return false;
  // Retain the in-flight elbow plane and settle the elbow below the hand
  // instead of allowing a tightly folded arm to swing out to shoulder level.
  const auto along=Norm(q[w]-q[a]);
  const auto bend=q[b]-q[a];
  const auto pole=Norm(bend-along*Dot(bend,along))*(1-blend)+(lateral*.28f-up+front*.25f)*blend;
  Vec3 start=q[a],elbow=q[b],tip=q[w];
  SolveTwoBone(start,elbow,tip,end,start+pole,true);
  auto aim=[&](int i,int j,Vec3 delta){
    const auto change=interaction_feet::Aim(q[j]-q[i],delta);
    mmd::terrain::SetWorld(p,pose,i,NormQ(change*pose.worldRot[i]));
  };
  aim(a,b,elbow-start);
  aim(b,w,tip-elbow);
  mmd::terrain::SetWorld(p,pose,w,wrist);
  return true;
}
} // namespace interaction_cheek
