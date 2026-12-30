#pragma once
#include "math/mmd_retarget.h"
#include "math/camera_face.h"
#include "math/camera_forearm.h"
#include "nlohmann/json.hpp"
#include <cstdint>
#include <optional>

namespace camera_pose {
constexpr int kSegments = 18;
constexpr double kFresh = 1.0;
inline constexpr std::array<int,9> LowerRoles{0,1,2,3,4,5,6,19,20};
inline int Role(int side, int segment) {
  return segment < 3 ? 13 + side + segment * 2 : 24 + side * 15 + segment - 3;
}
struct Frame {
  std::array<std::optional<Quat>,LowerRoles.size()> lower{};
  std::array<Quat,5> body{}; // spine, chest, neck, left/right shoulder WORLD rotations
  std::array<bool,5> bodyValid{};
  std::array<std::array<Quat, kSegments>, 2> rotation{};
  std::array<std::array<bool, kSegments>, 2> valid{};
  Quat head;
  bool headValid = false;
  bool fingersOnly = false;
  bool faceValid = false;
  camera_face::Weights face;
  uint64_t seq = 0;
  std::string session;
};
// Same reference geometry as the Python preview: anatomical left is +X,
// up is +Y, forward is -Z. No second image-space flip occurs in the plugin.
inline mmd::RigDefinition SourceRig() {
  mmd::RigDefinition rig;
  rig.name = "Camera preview v2";
  auto add = [&](int role, int parentRole, Vec3 p) {
    mmd::RigBone b;
    b.name = mmd::RoleNames()[role]; b.rest = p;
    b.parent = parentRole < 0 ? -1 : rig.find(mmd::RoleNames()[parentRole]);
    rig.names[b.name] = int(rig.bones.size()); rig.bones.push_back(b);
  };
  add(0, -1, {}); add(7, 0, {0,.10f,0}); add(8,7,{0,.24f,0});
  add(9,8,{0,.41f,0}); add(10,9,{0,.51f,0});
  const Vec3 fingers[5][4] = {
    {{.030f,0,-.025f},{.060f,0,-.050f},{.085f,0,-.068f},{.105f,0,-.080f}},
    {{.085f,0,-.035f},{.115f,0,-.035f},{.135f,0,-.035f},{.152f,0,-.035f}},
    {{.095f,0,0},{.127f,0,0},{.149f,0,0},{.167f,0,0}},
    {{.090f,0,.020f},{.120f,0,.020f},{.141f,0,.020f},{.158f,0,.020f}},
    {{.080f,0,.036f},{.104f,0,.036f},{.120f,0,.036f},{.134f,0,.036f}}};
  for(int side=0;side<2;++side) {
    float x=side?-1.f:1.f;
    add(11+side,8,{x*.06f,.37f,0}); add(13+side,11+side,{x*.17f,.37f,0});
    add(15+side,13+side,{x*.43f,.37f,0}); add(17+side,15+side,{x*.67f,.37f,0});
    for(int f=0;f<5;++f) for(int j=0;j<3;++j) {
      int role=24+side*15+f*3+j;
      auto p=fingers[f][j]; p.x=x*(.67f+p.x); p.y+=.37f;
      add(role,j?role-1:17+side,p);
    }
    add(1+side,0,{x*.09f,-.05f,0}); add(3+side,1+side,{x*.09f,-.49f,0});
    add(5+side,3+side,{x*.09f,-.91f,0}); add(19+side,5+side,{x*.09f,-.91f,-.10f});
  }
  rig.finish(); return rig;
}
inline mmd::RetargetProfile SourceProfile() {
  const auto rig=SourceRig(); mmd::RetargetProfile p; p.model=rig.name;
  for(const auto &b:rig.bones) {
    mmd::TargetBone t; t.name=b.name; t.parent=b.parent;
    t.localPos=b.parent<0?b.rest:b.rest-rig.bones[b.parent].rest; t.calibrated=true;
    for(int r=0;r<55;++r)if(t.name==mmd::RoleNames()[r])t.role=r;
    p.bones.push_back(t);
  }
  p.globals(); return p;
}
inline Quat ReadQuaternion(const nlohmann::json &j) {
  if(!j.is_array()||j.size()!=4)throw std::runtime_error("Quaternion must be [x,y,z,w]");
  for(const auto &v:j)if(!v.is_number())throw std::runtime_error("Non-numeric quaternion");
  Quat q{j[0].get<float>(),j[1].get<float>(),j[2].get<float>(),j[3].get<float>()};
  const float n=QuatLen(q);
  if(!std::isfinite(n)||n<1e-6f)throw std::runtime_error("Invalid quaternion norm");
  return NormQ(q);
}
// Snapshot semantics: an omitted side/segment is invalid in THIS frame.
// Parse into a temporary frame before changing any runtime state.
inline Frame Parse(const nlohmann::json &j) {
  if(!j.is_object()||j.value("schema_version",0)!=2||j.value("space","")!="camera_preview_v2")
    throw std::runtime_error("Use camera pose schema 2 / camera_preview_v2");
  Frame f; f.session=j.at("session_id").get<std::string>();
  if(f.session.empty()||f.session.size()>128)throw std::runtime_error("Invalid session_id");
  if(!j.at("seq").is_number_unsigned())throw std::runtime_error("seq must be unsigned");
  f.seq=j.at("seq").get<uint64_t>(); if(!f.seq)throw std::runtime_error("seq must be positive");
  f.fingersOnly=j.value("fingers_only",false);
  if(j.contains("rot")) {
    const auto &rot=j.at("rot"); if(!rot.is_object())throw std::runtime_error("rot must be an object");
    for(int side=0;side<2;++side) {
      const char *key=side?"right":"left";
      if(!rot.contains(key))continue;
      const auto &a=rot.at(key);
      if(!a.is_array()||a.size()!=kSegments)throw std::runtime_error("Expected 18 segments per side");
      for(int i=0;i<kSegments;++i)if(!a[i].is_null()) {
        f.rotation[side][i]=ReadQuaternion(a[i]); f.valid[side][i]=true;
      }
    }
  }
  if(j.contains("headRot")&&!j.at("headRot").is_null()) {
    f.head=ReadQuaternion(j.at("headRot"));f.headValid=true;
  }
  if(j.contains("bodyRot")&&!j.at("bodyRot").is_null()) {
    const auto &body=j.at("bodyRot");
    if(!body.is_array()||body.size()!=5)throw std::runtime_error("Expected 5 upper-body rotations");
    for(int i=0;i<5;++i)if(!body[i].is_null()) {f.body[i]=ReadQuaternion(body[i]);f.bodyValid[i]=!f.fingersOnly;}
  }
  if(j.contains("face")&&!j.at("face").is_null()) {f.face=camera_face::Read(j.at("face"));f.faceValid=true;}
  return f;
}
class Inbox {
public:
  Frame frame;
  double received=-1e30;
  std::string retired;
  bool hasFrame=false;
  void clear() {frame=Frame{};received=-1e30;hasFrame=false;}
  void invalidate() {received=-1e30;}
  bool accept(Frame next,double now,std::string &error) {
    if(hasFrame&&next.session!=frame.session&&fresh(now)) {error="Another camera session is active; send off first";return false;}
    if(next.session==retired) {error="Camera session has ended";return false;}
    if(hasFrame&&next.session==frame.session&&next.seq<=frame.seq) {error="Duplicate or out-of-order frame";return false;}
    if(hasFrame&&next.session!=frame.session)retired=frame.session;
    frame=std::move(next);received=now;hasFrame=true;return true;
  }
  bool fresh(double now)const {return hasFrame&&now-received<=kFresh;}
  void end() {if(hasFrame)retired=frame.session;clear();}
};
inline float SmoothAlpha(float keep,double dt) {
  keep=mmd::Clamp(keep,0.f,.95f);
  return keep<=0.f?1.f:float(1.0-std::pow(double(keep),(std::max)(0.0,dt)*30.0));
}
// Owns every object referenced by MMD Retargeter. Do not copy or move a bound instance.
class Mapper {
  mmd::RigDefinition source_=SourceRig();
  mmd::MotionClip clip_;
  mmd::RetargetProfile target_;
  mmd::Retargeter mapper_;
  std::array<int,55> sourceRoles_{};
  bool bound_=false;
  std::array<camera_forearm::Binding,2> forearms_{};
  std::array<float,2> rollHistory_{};
  std::array<bool,2> rollValid_{};
public:
  std::array<float,2> forearmRollDegrees{};
  std::array<bool,2> forearmHelpers{};
  Mapper() {sourceRoles_.fill(-1);for(int r=0;r<55;++r)sourceRoles_[r]=source_.find(mmd::RoleNames()[r]);}
  Mapper(const Mapper&)=delete; Mapper& operator=(const Mapper&)=delete;
  const mmd::RetargetProfile &profile()const{return target_;}
  const mmd::Retargeter &retargeter()const{return mapper_;}
  void bind(mmd::RetargetProfile target) {
    target.globals(); if(!target.valid())throw std::runtime_error("Incomplete MMD target calibration");
    target_=std::move(target);clip_.bones.clear();
    for(const auto &b:source_.bones) {mmd::BoneKey k;k.frame=0;clip_.bones[b.name].push_back(k);}
    mapper_.bind(source_,clip_,target_);bound_=true;
    for(int side=0;side<2;++side)forearms_[side]=camera_forearm::Bind(target_,side);
    rollValid_.fill(false);
  }
private:
  std::array<bool,55> sampleSource(const Frame &f,bool fullBody) {
    forearmRollDegrees.fill(0);forearmHelpers.fill(false);
    if(!bound_)throw std::runtime_error("Camera mapper is not bound");
    std::vector<Quat> world(source_.bones.size());std::array<bool,55> active{};
    for(int s=0;s<2;++s)for(int i=0;i<kSegments;++i) {
      const int r=Role(s,i);world[sourceRoles_[r]]=f.rotation[s][i];active[r]=f.valid[s][i];
    }
    world[sourceRoles_[10]]=f.head;active[10]=f.headValid;
    const int bodyRoles[5]={7,8,9,11,12};
    for(int i=0;i<5;++i)if(f.bodyValid[i]&&!f.fingersOnly) {
      world[sourceRoles_[bodyRoles[i]]]=f.body[i];active[bodyRoles[i]]=true;
    }
    for(size_t i=0;i<LowerRoles.size();++i)if(f.lower[i]&&!f.fingersOnly) {
      const int role=LowerRoles[i];world[sourceRoles_[role]]=*f.lower[i];active[role]=true;
    }
    // Source packets carry WORLD rotations, not VMD local rotations.
    // Always use the current parent rotation; reference-parent conversion double-counts bends.
    for(int i:source_.order) {
      const auto &b=source_.bones[i];
      int role=-1;for(int r=0;r<55;++r)if(sourceRoles_[r]==i){role=r;break;}
      bool supplied=role>=0&&active[role];
      if(!fullBody)for(int s=0;s<2;++s)for(int k=0;k<kSegments;++k)if(role==Role(s,k))supplied=true;
      if(!supplied)world[i]=b.parent<0?Quat{}:world[b.parent];
      clip_.bones[b.name][0].rotation=NormQ((b.parent<0?Quat{}:Conj(world[b.parent]))*world[i]);
    }
    mapper_.sample(0,1,true,0,mmd::IkMode::ForceOff);
    return active;
  }
public:
  mmd::SampledPose sampleFullBody(const Frame &f) {
    auto active=sampleSource(f,true);
    // DefaultSourceRoles maps the missing upper chest to chest. Keep the
    // actual MMD locals, including Spine2, instead of compensating for a live
    // idle pose or an actor root which is already in world space.
    active[54]=active[8];
    auto out=mapper_.output;
    for(size_t i=0;i<target_.bones.size();++i) {
      if(!out.write[i])continue;
      const auto &b=target_.bones[i];
      const auto twist=mapper_.armTwistRoles(int(i));
      const bool driven=b.role>=0 && b.role<55 && active[b.role] && b.calibrated;
      const bool helper=twist[0]>=0 && active[twist[0]] && active[twist[1]];
      out.write[i]=driven||helper;
    }
    return out;
  }
  mmd::SampledPose sample(const Frame &f,const std::vector<Quat> &current) {
    if(current.size()!=target_.bones.size())throw std::runtime_error("Camera mapper is not bound");
    const auto active=sampleSource(f,false);
    auto out=mapper_.output;
    const auto mappedWorld=out.worldRot;
    // Preserve undriven game bones and solve driven locals through their ACTUAL parents.
    // Root is represented in model space, as in MmdCurrentProfile.
    for(size_t i=0;i<target_.bones.size();++i) {
      const auto &b=target_.bones[i];const Quat parent=b.parent<0?Quat{}:out.worldRot[b.parent];
      const bool write=b.role>=0&&b.role<55&&active[b.role]&&b.calibrated;
      auto desired=mappedWorld[i];
      if(f.fingersOnly&&b.role>=24&&b.role<=53) {
        const int hand=target_.roles[17+(b.role>=39?1:0)];
        if(hand>=0)desired=NormQ(out.worldRot[hand]*Conj(mappedWorld[hand])*desired);
      }
      out.localRot[i]=write?NormQ(Conj(parent)*desired):current[i];out.write[i]=write;
      out.worldRot[i]=NormQ(parent*out.localRot[i]);
      out.worldMatrix[i]=(b.parent<0?mmd::Matrix{}:out.worldMatrix[b.parent])*
          mmd::TRS(b.localPos,out.localRot[i],b.localScale);
      out.worldPos[i]=out.worldMatrix[i].position();
    }
    auto rebuild=[&]() {
      for(size_t i=0;i<target_.bones.size();++i) {
        const auto &b=target_.bones[i];const Quat parent=b.parent<0?Quat{}:out.worldRot[b.parent];
        out.worldRot[i]=NormQ(parent*out.localRot[i]);
        out.worldMatrix[i]=(b.parent<0?mmd::Matrix{}:out.worldMatrix[b.parent])*mmd::TRS(b.localPos,out.localRot[i],b.localScale);
        out.worldPos[i]=out.worldMatrix[i].position();
      }
    };
    for(int side=0;side<2;++side) {
      const int lower=target_.roles[15+side],hand=target_.roles[17+side];
      if(f.fingersOnly||lower<0||hand<0||!f.valid[side][1]||!f.valid[side][2]||!out.write[lower]||!out.write[hand]) {
        rollValid_[side]=false;continue;
      }
      const Quat restRelative=NormQ(Conj(target_.bones[lower].restRot)*target_.bones[hand].restRot);
      const Quat relative=NormQ(Conj(out.worldRot[lower])*out.worldRot[hand]*Conj(restRelative));
      const Vec3 restAxis=Norm(Conj(target_.bones[lower].restRot)*(target_.bones[hand].restPos-target_.bones[lower].restPos));
      float angle=0;if(!mmd::ArmTwistAngle(relative,restAxis,angle))continue;
      angle=camera_forearm::Continuous(angle,rollHistory_[side],rollValid_[side]);
      rollHistory_[side]=angle;rollValid_[side]=true;
      // Transfer axial pronation/supination, never wrist swing or elbow flexion.
      const float roll=mmd::Clamp(angle*.85f,-2.0943951f,2.0943951f);
      forearmRollDegrees[side]=roll*57.29578f;
      const auto &binding=forearms_[side];
      if(binding.helpers[0]>=0) {
        for(int link=0;link<2;++link) {
          const int helper=binding.helpers[link];
          out.localRot[helper]=NormQ(Quat::AxisAngle(binding.axes[link],roll*.5f)*target_.bones[helper].localRot);
          out.write[helper]=true;
        }
        forearmHelpers[side]=true;rebuild();
      }else {
        const Quat handWorld=out.worldRot[hand];
        const Vec3 axis=Norm(out.worldPos[hand]-out.worldPos[lower]);
        const int parent=target_.bones[lower].parent;
        const Quat world=NormQ(Quat::AxisAngle(axis,roll)*out.worldRot[lower]);
        out.localRot[lower]=NormQ((parent<0?Quat{}:Conj(out.worldRot[parent]))*world);rebuild();
        const int handParent=target_.bones[hand].parent;
        out.localRot[hand]=NormQ((handParent<0?Quat{}:Conj(out.worldRot[handParent]))*handWorld);rebuild();
      }
    }
    return out;
  }
};
} // namespace camera_pose
