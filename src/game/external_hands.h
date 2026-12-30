#pragma once
#include "core/base.h"
#include "core/game_hooks.h"
#include "game/skeleton.h"
#include "math/camera_retarget.h"
#include "game/camera_face.h"

#include "game/camera_actor_state.h"

// Camera and offline probe use the same MMD mapper; no image-space flips or human calibration.
namespace external_hands {
static void Write(size_t i,Quat q) {
  auto &state=Current();
  void *t=state.bones[i];SetBoneLocalRot(t,q);
  for(int h=0;h<s_humanBoneCount;++h)if(s_humanBones[h].transform==t)s_humanBones[h].localRot=q;
}
static void ClearBinding() {
  auto &state=Current();
  camera_expression::Release();
  state.actor=nullptr;state.revision=-1;state.bones.clear();state.start.clear();state.previous.clear();state.owned.clear();
  state.calibrated[0]=state.calibrated[1]=false;state.enabled=false;state.releasing=false;state.appliedSeq=0;
  state.mapper.forearmRollDegrees.fill(0);state.mapper.forearmHelpers.fill(false);
}
static bool BindingAlive() {
  auto &state=Current();
  if(state.actor!=g_charAnimator||state.revision!=s_bonesRev||!CharAnimatorAlive()||state.bones.size()!=s_allBones.size())return false;
  for(size_t i=0;i<state.bones.size();++i)if(state.bones[i]!=s_allBones[i].transform||!UnityObjAlive(state.bones[i]))return false;
  return true;
}
// Editor selection never retargets the camera stream. Retain this actor's rig
// and face before the editor rebuilds its transient caches.
static bool OnCharacterChanging() {
  auto &state=Current();
  if((!state.switchOn&&!state.actor&&!g_frozen)||!CharAnimatorAlive())return false;
  state.rig=std::make_shared<MmdEditorContext>();
  state.rigReferences=std::make_shared<GripReferences>();
  auto retain=[&](void *object){if(object&&il2cpp_gchandle_new){auto h=il2cpp_gchandle_new(object,false);if(h)state.rigReferences->handles.push_back(h);}};
  retain(g_charAnimator);retain(g_mainCharEntity);retain(GetCharRootTransform());
  for(const auto &bone:s_allBones)retain(bone.transform);
  for(const auto &bone:s_accessoryBones){retain(bone.transform);for(auto component:bone.physicsComps)retain(component);}
  auto &face=*state.rig->face;
  face.actor=g_charAnimator;face.root=GetCharRootTransform();face.bones=s_allBones;face.revision=s_bonesRev;face.frozen=g_frozen;
  if(!face.retainedCore&&face.confirmedSMC&&il2cpp_gchandle_new)face.retainedCore=il2cpp_gchandle_new(face.confirmedSMC,false);
  if(MmdOwnsCurrentActor())return false; // The MMD handoff retains this same face next.
  face.automation=s_smcAutomation;s_smcAutomation={};
  face.gaze=std::move(poser_gaze::editor);poser_gaze::editor={};
  s_retainedSMC[state.identity]=&face;
  s_editorSMCPtr=std::make_shared<SMCActorState>();s_activeSMC=nullptr;
  return g_frozen;
}
static void OnRigRebuilt() {
  auto &state=Current();state.label=CurrentCharModelKey();
  if(!state.rig)return;
  s_retainedSMC.erase(state.identity);
  bool same=state.rig->bones.size()==s_allBones.size();
  for(size_t i=0;same&&i<s_allBones.size();++i)same=state.rig->bones[i].transform==s_allBones[i].transform;
  for(size_t i=0;same&&i<state.bones.size();++i)same=state.bones[i]==s_allBones[i].transform;
  if(same) {
    s_editorSMCPtr=state.rig->face;s_activeSMC=nullptr;
    s_smcAutomation=s_editorSMC.automation;s_editorSMC.automation={};
    poser_gaze::editor=std::move(s_editorSMC.gaze);s_editorSMC.gaze={};
    state.revision=s_bonesRev;
    s_editorSMC.revision=s_bonesRev;s_editorSMC.bones=s_allBones;s_editorSMC.frozen=g_frozen;
    state.rig.reset();state.rigReferences.reset();
  } else {
    {StateScope selected(state);RigScope rig(state);ClearBinding();ResetSMCState(CharAnimatorAlive());}
    state.rig.reset();state.rigReferences.reset();state.references.reset();
    state.inbox.invalidate();state.status=u8"角色骨架已变化，等待新帧重新绑定";
  }
}
static bool Bind() {
  auto &state=Current();
  if(!g_frozen||!CharAnimatorAlive()||s_allBones.empty())return false;
  // A calibration selected/generated in the shared panel takes precedence
  // over older files for the same hierarchy (including manual fallback files).
  const bool cached=g_mmd.profileAnimator==g_charAnimator&&g_mmd.profileRevision==s_bonesRev&&g_mmd.profile.valid();
  auto p=cached?g_mmd.profile:MmdCurrentProfile();const bool saved=!cached&&MmdLoadCalibration(p);
  if(!cached&&!saved&&!MmdBindCalibration(p)) {
    const auto status=std::string(u8"无法读取 MMD 角色标定：")+s_mmdCalibrationDetail;
    if(state.status!=status)Log("[CAM] target calibration failed: %s",s_mmdCalibrationDetail.c_str());
    state.status=status;return false;
  }
  void *root=GetCharRootTransform();if(!root||!UnityObjAlive(root))return false;
  const Vec3 up=Conj(GetBoneWorldRot(root))*Vec3{0,1,0};
  if(!mmd::CalibrationTPoseValid(p,up)&&!mmd::MakeCalibrationTPose(p,up)) {
    state.status=u8"MMD 参考姿态不完整，无法绑定摄像头";return false;
  }
  try {state.mapper.bind(std::move(p));}catch(const std::exception &e) {state.status=e.what();return false;}
  state.bones.clear();state.start.clear();
  for(const auto &b:s_allBones) {state.bones.push_back(b.transform);state.start.push_back(GetBoneLocalRot(b.transform));}
  if(!state.start.empty())state.start[0]={};
  state.references=std::make_shared<GripReferences>();
  if(il2cpp_gchandle_new)for(auto bone:state.bones) {auto handle=il2cpp_gchandle_new(bone,false);if(handle)state.references->handles.push_back(handle);}
  state.previous=state.start;state.owned.assign(state.bones.size(),false);state.actor=g_charAnimator;state.revision=s_bonesRev;
  state.calibrationSerial=s_mmdCalibrationSerial;state.tickAt=FrameNow();state.enabled=true;
  const auto &target=state.mapper.profile();
  for(int s=0;s<2;++s)state.calibrated[s]=target.roles[13+s]>=0&&target.roles[15+s]>=0;
  state.status=u8"已自动绑定 MMD 角色标定，无需真人摆姿标定";
  Log("[CAM] MMD target bound actor=%p revision=%d calibration=%s id=%s",state.actor,state.revision,
    cached?"mmd-current":saved?"saved":"avatar",target.fingerprint.c_str());return true;
}
static bool Release(float alpha) {
  auto &state=Current();
  bool moving=false;
  for(size_t i=0;i<state.bones.size();++i)if(state.owned[i]) {
    Quat q=Quat::Slerp(state.previous[i],state.start[i],alpha);
    if(Quat::Angle(q,state.start[i])<.0087f) {q=state.start[i];state.owned[i]=false;}else moving=true;
    Write(i,q);state.previous[i]=q;
  }
  return moving;
}
static void RequestCalibration() {
  auto &state=Current();state.resetPending=true;state.retryAt=0;}
static void RequestDefaultPose() {
  auto &state=Current();RequestCalibration();state.previewPending=true;}
static bool Submit(const std::string &body) {
  State *target=DesiredTarget();
  if(!target)target=s_target.get();
  if(!target){ForActor(g_charAnimator).error="No camera target selected";return false;}
  StateScope selected(*target);
  try {
    const auto j=nlohmann::json::parse(body);
    if(!j.is_object())throw std::runtime_error("Expected a JSON object");
    if(j.contains("control")) {
      if(j.value("schema_version",0)!=2)throw std::runtime_error("Control requires schema 2");
      const auto session=j.at("session_id").get<std::string>();
      if(session.empty())throw std::runtime_error("Control requires session_id");
      if(Current().inbox.hasFrame&&session!=Current().inbox.frame.session)throw std::runtime_error("Control session mismatch");
      const auto command=j.at("control").get<std::string>();
      if(command=="off") {Current().inbox.end();Current().inbox.retired=session;Current().releasing=Current().actor!=nullptr;Current().status=u8"摄像头已退出，正在恢复起始姿态";}
      else if(command=="reset")RequestCalibration();else throw std::runtime_error("Unknown camera control");
      Current().error.clear();return true;
    }
    if(!Current().switchOn)throw std::runtime_error("Enable camera driver in the game panel first");
    auto f=camera_pose::Parse(j);float smooth=Current().smooth;bool head=Current().headEnabled;
    if(j.contains("smooth")) {smooth=j.at("smooth").get<float>();if(!std::isfinite(smooth)||smooth<0||smooth>.95f)throw std::runtime_error("Invalid smooth");}
    if(j.contains("head"))head=j.at("head").get<bool>();
    bool face=Current().face.enabled;if(j.contains("face_enabled"))face=j.at("face_enabled").get<bool>();
    std::string error;if(!Current().inbox.accept(std::move(f),FrameNow(),error))throw std::runtime_error(error);
    Current().smooth=smooth;Current().headEnabled=head;Current().face.enabled=face;Current().error.clear();return true;
  }catch(const std::exception &e) {Current().error=e.what();return false;}
}
static void TickOne() {
  auto &state=Current();
  if(!state.switchOn&&!state.actor)return;
  const double now=FrameNow();
  const double dt=state.tickAt<0?1.0/30.0:(std::min)(.1,(std::max)(0.0,now-state.tickAt));state.tickAt=now;
  const float alpha=camera_pose::SmoothAlpha(state.smooth,dt);
  if(state.actor&&!BindingAlive()) {ClearBinding();state.status=u8"角色骨架已失效，等待重新绑定";}
  if(!g_frozen||MmdOwnsCurrentActor()||(g_mmd.preview&&g_mmd.session.animator==state.identity)||(state.identity==s_editorIdentity&&IkOwnsPose())) {
    if(state.actor)ClearBinding();
    state.status=!g_frozen?u8"请先冻结角色":u8"请停止 MMD / 已启用的肢体 IK 后再使用摄像头";return;
  }
  if(!state.switchOn||state.releasing||(!state.inbox.fresh(now)&&!state.previewPending)) {
    camera_expression::Release();
    if(state.actor) {
      state.releasing=true;state.status=u8"视觉数据已失效，正在恢复起始姿态";
      if(Release(alpha))return;ClearBinding();
    }
    state.status=state.switchOn?u8"等待新鲜视觉数据，已恢复起始姿态":u8"已关闭";return;
  }
  if(state.resetPending||(state.actor&&state.calibrationSerial!=s_mmdCalibrationSerial&&g_mmd.profileAnimator==state.identity)) {
    if(state.actor) {Release(1);ClearBinding();}state.resetPending=false;
  }
  if(!state.actor) {if(now<state.retryAt)return;state.retryAt=now+1;if(!Bind())return;}
  state.nextFrameError=0;
  for(size_t i=0;i<state.bones.size();++i)if(state.owned[i])state.nextFrameError=(std::max)(state.nextFrameError,
      Quat::Angle(state.previous[i],GetBoneLocalRot(state.bones[i]))*57.29578f);
  auto frame=state.inbox.frame;if(!state.headEnabled){frame.headValid=false;frame.bodyValid[2]=false;}
  const bool faceApplied=frame.faceValid&&state.face.enabled?camera_expression::Apply(frame.face):false;
  if(!faceApplied)camera_expression::Release();
  if(state.previewPending) {
    frame.bodyValid.fill(false);
    for(int s=0;s<2;++s)for(int k=0;k<18;++k){frame.rotation[s][k]={};frame.valid[s][k]=true;}
    frame.head={};frame.headValid=state.headEnabled;state.previewPending=false;
  }
  for(int h=0;h<s_humanBoneCount;++h)if(s_humanBones[h].locked) {
    const int r=int(s_humanBones[h].humanBone);
    for(int s=0;s<2;++s)for(int k=0;k<18;++k)if(camera_pose::Role(s,k)==r)frame.valid[s][k]=false;
    if(r==10)frame.headValid=false;
    const int bodyRoles[5]={7,8,9,11,12};
    for(int i=0;i<5;++i)if(r==bodyRoles[i])frame.bodyValid[i]=false;
  }
  std::vector<Quat> current;current.reserve(state.bones.size());
  for(size_t i=0;i<state.bones.size();++i)current.push_back(i==0?Quat{}:GetBoneLocalRot(state.bones[i]));
  auto pose=state.mapper.sample(frame,current);state.immediateError=0;int writes=0;
  for(size_t i=0;i<pose.write.size();++i) {
    if(pose.write[i]) {
      const auto &bone=state.mapper.profile().bones[i];
      // Read parents AFTER smoothing/releasing them this frame, not the mapper's unsmoothed pose.
      const Quat rootWorld=GetBoneWorldRot(GetCharRootTransform());
      Quat desired=NormQ(rootWorld*pose.worldRot[i]);
      if(frame.fingersOnly&&bone.role>=24&&bone.role<=53) {
        const int hand=state.mapper.profile().roles[17+(bone.role>=39?1:0)];
        if(hand>=0)desired=NormQ(GetBoneWorldRot(state.bones[hand])*Conj(pose.worldRot[hand])*pose.worldRot[i]);
      }
      const Quat parentWorld=bone.parent<0?Quat{}:GetBoneWorldRot(state.bones[bone.parent]);
      const Quat local=NormQ(Conj(parentWorld)*desired);
      auto q=Quat::Slerp(state.owned[i]?state.previous[i]:current[i],local,alpha);
      Write(i,q);state.previous[i]=q;state.owned[i]=true;++writes;
      state.immediateError=(std::max)(state.immediateError,Quat::Angle(q,GetBoneLocalRot(state.bones[i]))*57.29578f);
    }else if(state.owned[i]) {
      auto q=Quat::Slerp(state.previous[i],state.start[i],alpha);Write(i,q);state.previous[i]=q;
      if(Quat::Angle(q,state.start[i])<.0087f){Write(i,state.start[i]);state.owned[i]=false;}
    }
  }
  ++state.frames;if(writes||faceApplied) {++state.applied;state.appliedSeq=frame.seq;}
  state.status=writes||faceApplied?u8"驱动中（MMD 共用重定向）":u8"当前帧没有有效驱动段";
  if(now>=state.logAt) {
    state.logAt=now+1;Log("[CAM] actor=%p rev=%d accepted=%llu applied=%llu bones=%d immediate=%.2f next-frame=%.2f deg",
      state.actor,state.revision,(unsigned long long)state.inbox.frame.seq,(unsigned long long)state.appliedSeq,
      writes,state.immediateError,state.nextFrameError);
  }
}
static void MaintainDetachedActors() {
  for(auto &entry:s_states) {
    auto &state=*entry.second;
    if(!state.rig||state.identity==g_charAnimator||s_target.get()==&state)continue;
    bool alive=false;
    {StateScope selected(state);RigScope rig(state);
      alive=rig.matches(state)&&CharAnimatorAlive();
      if(alive&&g_frozen&&!MmdOwnsCurrentActor())MaintainFreeze();
      if(!alive)ResetSMCState(false);
    }
    if(!alive){s_retainedSMC.erase(state.identity);state.rig.reset();state.rigReferences.reset();state.references.reset();state.switchOn=false;}
  }
}
static void Tick() {
  s_editorIdentity=g_charAnimator;
  MaintainDetachedActors();
  if(!s_target)s_target=s_requested;
  if(!s_target)return;
  {
    StateScope selected(*s_target);RigScope rig(*s_target);
    if(!rig.matches(*s_target)) {
      Current().status=u8"等待指定角色骨架，编辑角色不会自动接管摄像头";
      return;
    }
    if(!CharAnimatorAlive()) {
      ClearBinding();Current().switchOn=false;Current().status=u8"指定角色已离场，驱动已停止";
    } else {MaintainFreeze();TickOne();
      if(!Current().switchOn&&!Current().actor&&g_frozen)SaveCharStateOnSwitch();
    }
  }
  // The retiring target restores before the new target receives any writes.
  if(!s_target->switchOn&&!s_target->actor) {
    if(s_target->rig&&!s_target->rig->frozen) {
      s_retainedSMC.erase(s_target->identity);
      {StateScope selected(*s_target);RigScope rig(*s_target);ResetSMCState(CharAnimatorAlive());}
      s_target->rig.reset();s_target->rigReferences.reset();
    }
    s_target->references.reset();
    s_target=s_requested&&s_requested->switchOn?s_requested:nullptr;
    if(s_target&&s_target->rig)s_retainedSMC[s_target->identity]=s_target->rig->face.get();
  }
}
static void MmdStoppedCurrent() {
  auto &state=Current();
  if(state.rig) {
    state.rig->frozen=g_frozen;state.rig->accessoriesFrozen=g_freezeAccessories;state.rig->animatorEnabled=g_animatorWasEnabled;
    state.rig->face->frozen=g_frozen;
    if(g_frozen)s_retainedSMC[state.identity]=state.rig->face.get();
  }
}
static void SuspendCurrent() {
  auto &state=Current();StateScope selected(state);
  if(state.actor&&BindingAlive())Release(1);
  ClearBinding();state.inbox.invalidate();
}
static void Shutdown() {
  if(s_target) {
    StateScope selected(*s_target);RigScope rig(*s_target);
    if(BindingAlive()&&!MmdOwnsCurrentActor())Release(1);
    ClearBinding();
    if(s_target->rig){ResetSMCState(CharAnimatorAlive());FreeGripHandle(SMCActiveState()->retainedCore);SMCActiveState()->retainedCore=0;}
  }
  for(auto &entry:s_states)if(entry.second->rig) {
    StateScope selected(*entry.second);RigScope rig(*entry.second);
    if(g_frozen&&CharAnimatorAlive()&&!MmdOwnsCurrentActor())UnfreezeCharacter();
    ResetSMCState(CharAnimatorAlive());
  }
  s_retainedSMC.clear();s_target.reset();s_requested.reset();s_states.clear();
}
static nlohmann::json CurrentStatus() {
  auto &state=Current();

  return {{"target_name",state.label},{"target_actor",reinterpret_cast<uintptr_t>(state.identity)},{"editor_actor",reinterpret_cast<uintptr_t>(g_charAnimator)},{"status",state.status},{"error",state.error},{"enabled",state.enabled},{"switch",state.switchOn},
    {"calibrated",{state.calibrated[0],state.calibrated[1]}},{"frozen",state.identity==g_charAnimator?g_frozen:state.rig&&state.rig->frozen},
    {"applied",state.applied},{"frames",state.frames},{"schema_version",2},{"space","camera_preview_v2"},
    {"accepted_seq",state.inbox.hasFrame?state.inbox.frame.seq:0},{"applied_seq",state.appliedSeq},
    {"session_id",state.inbox.fresh(FrameNow())?state.inbox.frame.session:""},{"revision",state.revision},
    {"calibration_id",state.actor?state.mapper.profile().fingerprint:std::string{}},
    {"face_enabled",state.face.enabled},{"face_active",state.face.active},
    {"face_mapped",state.face.mapped},{"face_status",state.face.status},
    {"forearm_roll_deg",state.mapper.forearmRollDegrees},{"forearm_twist_helpers",state.mapper.forearmHelpers},
    {"immediate_error_deg",state.immediateError},{"next_frame_error_deg",state.nextFrameError}};
}
static nlohmann::json Status() {
  if(auto target=DesiredTarget()){StateScope selected(*target);return CurrentStatus();}
  if(s_target){StateScope selected(*s_target);return CurrentStatus();}
  StateScope selected(Current());return CurrentStatus();
}
} // namespace external_hands
