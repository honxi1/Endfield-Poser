#pragma once
#include "core/web_server.h"
#include "game/interaction_motion.h"
#include "../../core/include/poser/core/joint_pose.h"
#include "game/secondary_body_settings.h"
#include "adapter_endfield/interaction_rig.h"
#include "adapter_endfield/interaction_arm_detail.h"
#include "adapter_endfield/interaction_local_motion.h"
#include "adapter_endfield/interaction_face.h"
#include "adapter_endfield/interaction_feet.h"
#include "adapter_endfield/interaction_anchors.h"
#include "adapter_endfield/interaction_cheek.h"
#include "adapter_endfield/interaction_freeze.h"
#include "adapter_endfield/interaction_view.h"
#include "adapter_endfield/local_solver.h"
#include "adapter_endfield/companion_panel.h"
#include "interaction/observer.h"
#include "interaction/vr_grab.h"
#include "interaction/desktop_view.h"

namespace interaction_pose_service {
struct Desktop {
  bool enabled=false,freeView=false,resetView=true,cameraActive=false;
  bool tracking=false,online=false,member=false,focusLost=false;
  double inputAt=0,checkAt=0;
  uint64_t touches=0,holds=0;
  interaction::desktop::Keys keys{};
  interaction::desktop::Vision vision{};
  interaction::desktop::HeadAnchor anchor{};
  interaction::desktop::Hands hands{};
  interaction::desktop::Perception sensed{};
};
struct Bone {
  void *transform = nullptr;
  poser::JointPose pose;
  bool driven = false;
};
constexpr poser::JointTolerance JointTolerance{.0035f,.001f};
struct VisualRoot {
  void *hips = nullptr, *parent = nullptr;
  Quat sourceToWorld{};
  Vec3 target{};
};
struct Binding {
  struct OverlaySample {
    double at=0;
    int visible=0, draggable=0, joints=0;
    const char *camera="none";
    bool focused=false, alt=false, cursor=false;
  } overlay;
  camera_pose::Mapper mapper;
  interaction_face::Driver face;
  interaction_feet::Driver legs;
  interaction_freeze::Lease freeze;
  std::unique_ptr<MmdSession> physics;
  bool preparing=false, lastMmdFreeze=false;
  double restoreStarted=-1;
  struct FootStats {
    unsigned samples=0;
    float maxSlide=0,maxHeightError=0;
  } footStats;
  struct PoseStats {
    double begin=0,lastTick=0,lastSample=0,gap=0,latency=0,work=0;
    unsigned ticks=0,stalls=0,packets=0;
  } performance;
  std::vector<Bone> bones;
  std::array<camera_forearm::Binding, 4> twistHelpers{};
  interaction_arm_detail::State armDetail;
  interaction_detail::Motion detail;
  interaction_rig::Rig rig;
  interaction::Timeline timeline;
  poser::PoseSession poseSession{interaction::Timing};
  uint64_t grabStarts = 0;
  interaction::grab::VrGrab vrGrip;
  Desktop desktop;
  uint64_t vrStarts=0;
  double vrSample=-1;
  bool vrTracked=false;
  bool vrFresh() const { return local && vrSample>=0 && interaction::Now()-vrSample<=.25; }
  int maxHandles = 0;
  void *animator = nullptr, *actorRoot = nullptr;
  unsigned clothSlot = ClothActorCount;
  interaction::Control control;
  interaction::Control suspendedExternal;
  std::string message;
  VisualRoot visual;
  std::shared_ptr<interaction_local::Session> local;
  void *requestedActor=nullptr;
  int requestedRevision=-1;
  std::string requestedKey;
  bool chooseEngine=false,invite=true,fear=false,aversion=false,touchOnly=false;
  bool engineBones=false,engineHandles=false;
  decltype(interaction::Frame::anchorWorld) fixedWorld{};
  struct Restart {
    void *actor;
    int revision;
    std::string key;
    bool desktop,freeView;
    poser::EngineHandoff handoff;
  };
  std::optional<Restart> restart;
  std::unique_ptr<interaction_local::RoleCard> switchingCard;
  std::string switchingActor;
  double lastCamera=0;
  interaction_view::Frame view;
};
static Binding s_binding;
// Keep the pose editor's preference separate from in-game interaction.
static bool EngineActive() { return s_binding.local && s_binding.local->engine; }
static bool ShowSkeleton() {
  return EngineActive()?s_binding.engineBones && !s_binding.touchOnly:g_showBones;
}
static void SkeletonCheckbox() {
  ImGui::BeginDisabled(EngineActive() && s_binding.touchOnly);
  ImGui::Checkbox(u8"显示骨骼",EngineActive()?&s_binding.engineBones:&g_showBones);
  ImGui::EndDisabled();
}
static bool s_fullBodyPreview = false;
static interaction::Channel &ActiveBus() {
  return s_binding.local?s_binding.local->bus:interaction::Bus();
}
static void StopLocal() {
  auto &s=s_binding;
  s.desktop={};
  s.vrGrip={};
  s.vrSample=-1;
  s.vrTracked=false;
  if(s.local) {
    s.local->mind->close();
    s.local->stop=true;
    s.control=std::move(s.suspendedExternal);
  }
  s.local.reset();
  s.fixedWorld={};
  s.requestedActor=nullptr;
  s.requestedRevision=-1;
  s.requestedKey.clear();
  s.lastCamera=0;
  s.view={};
  s.preparing=false;
  s.restoreStarted=-1;
}
static bool OnGameThread() { return ClothOnMainThread() && !RuntimeClosing(); }
static bool SameActor() {
  const auto &s = s_binding;
  return s.animator && s.animator == g_charAnimator &&
         s.poseSession.matches(g_curCharKey,s_bonesRev) && CharAnimatorAlive();
}
static bool Busy() {
  const auto *camera = external_hands::DesiredTarget();
  return MmdOwnsCurrentActor() || MmdSquadBusy() || g_mmd.loading || g_mmd.preview ||
         g_blenderEditing || poser_recording::busy || (!s_binding.freeze.owned && IkOwnsPose()) ||
         (camera && camera->identity == g_charAnimator);
}
static bool LocalActor() {
  const auto &s=s_binding;
  return s.local && s.animator && s.animator==g_charAnimator && s.control.actor==g_curCharKey;
}
static bool AutomaticFreeze() { return s_binding.freeze.owned && LocalActor(); }
static bool LocalPhysics() { return s_binding.physics && LocalActor(); }
static void OnUnfreeze() {
  auto &s=s_binding;
  if(LocalActor()) {
    if(s.physics) g_freezeAccessories=s.physics->freezeAccessories;
    s.freeze.unfreezing();
  }
  else if(s.local && !s.animator && s.requestedActor==g_charAnimator && s.requestedRevision==s_bonesRev)
    StopLocal();
}
static bool FreezeBody() {
  if(!LocalActor() || !SameActor() || g_captureEntity!=g_mainCharEntity) return false;
  return s_binding.freeze.begin(g_frozen,[] {
    // Keep editor baselines, per-bone locks and accessory physics untouched.
    // Only suppress components whose original enabled state was captured.
    if(!RegisterCurrentGrip(true)) return false;
    MaintainFrozenGrips();
    bool enabled=true;
    if(!ReadBehaviourEnabled(g_charAnimator,enabled) || enabled) {
      ReleaseGripFor(g_charAnimator);
      ResetFreezeWriters();
      return false;
    }
    Log("[INTERACTION] automatic body freeze grant=%llu",s_binding.control.grant);
    return true;
  });
}
static void Write(void *transform, Quat value) {
  SetBoneLocalRot(transform,value);
}
static void Publish() {
  auto &s = s_binding;
  auto &bus = ActiveBus();
  if (bus.control.publish(s.control) && s.control.state == "granted" &&
      bus.connected.load() == s.control.session && bus.disconnect.load() != s.control.session)
    bus.accepting.store(s.control.grant);
}
static void Revoke(const char *reason, double now) {
  auto &s = s_binding;
  if (!s.animator || !s.poseSession.revoke(now)) return;
  ActiveBus().accepting.store(0);
  if(s.local) {s.local->mind->close();s.local->stop=true;}
  s.control.state = "revoked";
  s.control.reason = reason;
  Log("[INTERACTION] revoke grant=%llu reason=%s rig=%d current=%d received=%d",
      s.control.grant,reason,s.poseSession.rig(),s_bonesRev,int(s.poseSession.displayed()));
  if(s.local && (s.control.reason=="stream_timeout" || s.control.reason=="disconnected")) {
    s.message=s.local->engine ? u8"Engine 没有返回姿态，已停止。可切回旧版重新开始。"
                              : u8"本机求解器没有返回姿态，已停止。请重新开始本机交互。";
    if(s.local->done.load()) Log("[INTERACTION] local stopped: %s",s.local->error.c_str());
  } else if (s.control.reason=="actor_changed" || s.control.reason=="actor_unavailable")
    s.message=u8"角色或骨架已变化。确认当前角色后，请重新授权。";
  else if (s.control.reason=="stream_timeout")
    s.message=u8"超过 500 毫秒没有收到姿态。确认网页仍在运行后，请重新授权。";
  ++s.control.revision;
  Publish();
}
static void RestoreBone(Bone &bone) {
  if (!bone.pose.ownsRotation() && !bone.pose.ownsPosition()) return;
  auto *t = bone.transform;
  if (!UnityObjAlive(t)) { bone.pose.forget(); return; }
  bone.pose.restore(JointTolerance,
      [t] { return GetBoneLocalPos(t); }, [t](Vec3 p) { SetBoneLocalPos(t,p); },
      [t] { return GetBoneLocalRot(t); }, [t](Quat q) { Write(t,q); });
}
static bool MayAdjustAccessory(void *transform) {
  const auto &s = s_binding;
  if (!s.animator || s.animator != g_charAnimator || s.clothSlot != s_clothActorIndex ||
      !ClothMayAdjustAccessory(transform,s.actorRoot)) return false;
  for (const auto &bone : s.bones) if ((bone.pose.ownsRotation() || bone.driven) && bone.transform == transform) return false;
  return transform != s.visual.hips;
}
static void ReleaseCloth() {
  auto &s = s_binding;
  if (s.clothSlot >= ClothActorCount) return;
  ClothActorScope scope(s.clothSlot);
  s.clothSlot = ClothActorCount;
  auto &request = s_ClothActorRequest.Get();
  if (request.animator != s.animator || !request.live.release(s.control.grant)) return;
  Log("[INTERACTION] cloth end slot=%u forces=%llu readbacks=%llu failedReads=%llu",
      s_clothActorIndex,s_clothTurn.submissions,s_clothTurn.readbacks,s_clothTurn.readbackFailures);
  // Restore the pre-stream native state. A separate editor freeze may request
  // its own preparation again in MmdTick, with no stale impulses or timeout.
  ClothRequestPlayback(false);
}
static bool CurrentClothActor() {
  return s_clothActorIndex && s_clothActorIndex==s_selectedMmd->clothSlot &&
      ClothHostAnimator()==s_binding.animator && ClothHostEntity() && ClothHostEntity()==g_mainCharEntity;
}
static bool StartPhysics() {
  auto &s=s_binding;
  if(s.physics) {
    if(s.lastMmdFreeze!=g_mmd.freezeCloth) {
      s.lastMmdFreeze=g_mmd.freezeCloth;
      MmdUpdateAccessoryFreeze(s.lastMmdFreeze);
    }
    return true;
  }
  if(!LocalActor() || !CurrentClothActor() || !SameActor() || s.actorRoot!=GetCharRootTransform()) return false;
  auto body=std::make_unique<MmdSession>();
  MmdCaptureOwner(*body);
  MmdCaptureBody(*body);
  s.physics=std::move(body);
  s.lastMmdFreeze=g_mmd.freezeCloth;
  if(!MmdBeginBodyPhysics(*s.physics,s.lastMmdFreeze,false,false,FreezeBody)) {
    ClothRequestPlayback(false);
    return false;
  }
  MmdPrepareSecondary(*s.physics,s.mapper.profile());
  Log("[INTERACTION] MMD physics start slot=%u components=%zu preFrozen=%d clothFrozen=%d secondary=%d catalog=%s compatible=%d configured=%d issue=%s",
      s_clothActorIndex,s.physics->components.size(),int(s.physics->wasFrozen),int(g_freezeAccessories),
      int(poser_secondary::enabled),s_clothBoneCatalogSource,int(ClothSourceAvailable()),
      int(ClothEnhancementSetting().load()),s_clothCompatibilityIssue.load()?s_clothCompatibilityIssue.load():"none");
  return true;
}
static bool PrepareCloth(bool hasHips) {
  auto &s = s_binding;
  if (!interaction::ClothMotion::eligible(s.visual.hips != nullptr,hasHips,g_frozen,g_freezeAccessories) ||
      !CurrentClothActor()) {
    ReleaseCloth();
    return false;
  }
  if (s.clothSlot != s_clothActorIndex) ReleaseCloth();
  auto &live = s_ClothActorRequest.Get().live;
  const bool starting = !live.active();
  if (!live.claim(s.control.grant)) return false;
  s.clothSlot = s_clothActorIndex;
  if (starting) {
    Log("[INTERACTION] cloth begin slot=%u frozen=%d enhanced=%d",s.clothSlot,int(g_frozen),int(ClothEnhancementEnabled()));
    if(!s.physics || !s_clothRequested) BeginActorCloth(s.actorRoot);
  }
  return true;
}
static void SubmitPhysics(double seconds,float weight,const interaction::Frame *sample) {
  auto &s=s_binding;
  auto &live=s_ClothActorRequest.Get().live;
  const bool cloth=s.clothSlot==s_clothActorIndex && live.grant==s.control.grant;
  if(!cloth && !s.physics) return;
  const bool fading=!sample;
  if(s.physics) {
    auto &secondary=s.physics->secondary;
    // On disconnect the last displayed offset fades with the same body pose.
    if(sample) secondary.chestOffset=sample->chestOffset;
    secondary.chestWeight=weight;
  }
  if(cloth) {
    if(fading) live.fade(seconds);
    else live.sample(seconds,s.timeline.alignment);
  }
  const uint64_t epoch=cloth?live.revision:s.timeline.alignment*2+uint64_t(fading);
  SubmitActorPhysics(s.mapper.profile(),MayAdjustAccessory,cloth?live.seconds:seconds,epoch,true,nullptr,s.physics.get(),cloth);
}
static bool Locked(void *transform);
static bool DetailAllowed(int i) {
  auto &s=s_binding;
  if(s.freeze.released || i<0 || i>=int(s.bones.size()))return false;
  const auto &b=s.bones[i];
  if(b.pose.ownsRotation() || b.driven || !b.transform || Locked(b.transform))return false;
  for(const auto &accessory:s_accessoryBones)
    if(accessory.transform==b.transform && accessory.locked)return false;
  return true;
}
static void ReplayPhysics() {
  auto &s=s_binding;
  if(s.physics && OnGameThread() && SameActor() && !s.freeze.released) {
    poser_secondary::Replay(s.physics->secondary);
    if(EngineActive() && !s.poseSession.releasing())s.detail.replay(s_allBones,DetailAllowed);
  }
}
static void StopPhysics(bool same) {
  auto &s=s_binding;
  if(!s.physics) return;
  auto &body=*s.physics;
  const bool owned=LocalActor();
  const bool manual=s.freeze.released;
  poser_secondary::Stop(body.secondary,same);
  if(s.freeze.shouldRelease(owned,g_frozen)) UnfreezeCharacter();
  // Explicit unfreeze already returned ownership to the editor. Never
  // re-disable its Animator or overwrite a later manual freeze.
  if(owned && !manual) {
    if(UnityObjAlive(body.animator) && UnityObjAlive(body.root)) MmdRestoreComponents(body);
    if(same) {
      MmdRestoreEditorPhysics(body);
      if(g_frozen && g_freezeAccessories) ApplyAccessorySnapshot();
    } else {
      g_freezeAccessories=body.freezeAccessories;
    }
  }
  Log("[INTERACTION] MMD physics stop same=%d userReleased=%d frozen=%d",int(same),int(manual),int(g_frozen));
  s.physics.reset();
  s.preparing=false;
}
static void Finish(bool restore) {
  auto &s = s_binding;
  if (!s.animator) {StopLocal();return;}
  const bool same=restore && SameActor();
  s.detail.reset(s_allBones,same);
  s.rig={};
  s.face.release(same);
  s.face={};
  s.overlay={};
  ReleaseCloth();
  if (same) for (auto &bone : s.bones) RestoreBone(bone);
  StopPhysics(same);
  s.freeze={};
  if (s.animator == g_charAnimator && s.control.actor == g_curCharKey)
    g_actorContext.motionOwner = poser::MotionOwner::none;
  // Keep the local actor and grant until face, bones and cloth have released.
  StopLocal();
  s.animator = nullptr;
  s.actorRoot = nullptr;
  s.legs={};
  s.footStats={};
  s.visual = {};
  s.bones.clear();
  s.timeline = {};
  s.poseSession.finish();
}
static void ReleaseNow(const char *reason) {
  if (!OnGameThread()) return;
  s_binding.restart.reset();
  s_binding.switchingCard.reset();
  Revoke(reason,interaction::Now());
  Finish(true);
}

static bool Grant() {
  if (!OnGameThread()) return false;
  auto &s = s_binding;
  auto reject=[&](const char *why) {
    s.message=why;
    Log("[INTERACTION] grant rejected rig=%d reason=%s",s_bonesRev,why);
    return false;
  };
  if (s.animator || Busy()) return reject(u8"当前角色正在被其他功能控制。");
  if (!poser_agreement::Allowed()) return reject(u8"请先确认用户协议。");
  if (CharacterSwitchInProgress() || !MmdCharacterReady() || g_curCharKey.empty() || s_allBones.empty())
    return reject(u8"角色骨架正在重建，请稍后重新授权。");
  auto &bus = ActiveBus();
  const bool fullBody=s.local || s_fullBodyPreview;
  const auto session = bus.connected.load();
  if (!session || bus.disconnect.load() == session) return reject(u8"连接已断开，请重新配对。");
  try {
    auto *root = GetCharRootTransform();
    if (!root || !UnityObjAlive(root)) return reject(u8"当前模型还未就绪，请稍后重新授权。");
    if (fullBody) {
      if (!MmdPrepareProfile()) return reject(g_mmd.calibrationStatus.c_str());
      s.mapper.bind(g_mmd.profile);
    } else {
      const bool cached = g_mmd.profileAnimator == g_charAnimator &&
                          g_mmd.profileRevision == s_bonesRev && g_mmd.profile.valid();
      auto profile = cached ? g_mmd.profile : MmdCurrentProfile();
      if (!cached && !MmdLoadCalibration(profile) && !MmdBindCalibration(profile))
        throw std::runtime_error("calibration_missing");
      const Vec3 up = Conj(GetBoneWorldRot(root))*Vec3{0,1,0};
      if (!mmd::CalibrationTPoseValid(profile,up) && !mmd::MakeCalibrationTPose(profile,up))
        throw std::runtime_error("calibration_incomplete");
      s.mapper.bind(std::move(profile));
    }
    if (s.mapper.profile().bones.size() != s_allBones.size())
      throw std::runtime_error("calibration_rig_changed");
    s.twistHelpers={};
    s.armDetail={};
    for (int side=0;side<2;++side) {
      s.twistHelpers[side]=camera_forearm::BindUpperArm(s.mapper.profile(),side);
      s.twistHelpers[2+side]=camera_forearm::Bind(s.mapper.profile(),side);
    }
    s.bones.clear();
    for (const auto &bone : s_allBones) s.bones.push_back({bone.transform});
    if (fullBody) {
      const auto &rig = s.mapper.profile();
      for (int role = 0; role <= 6; ++role) {
        const int index = rig.roles[role];
        if (index < 0 || !rig.bones[index].calibrated || !UnityObjAlive(s_allBones[index].transform))
          throw std::runtime_error("full_body_calibration_incomplete");
      }
      auto *hips = s_allBones[rig.roles[0]].transform;
      // Offset the visible skeleton through its hips, never the Animator's root object.
      auto *parent = g_transform_get_parent ? Invoke(g_transform_get_parent,hips) : nullptr;
      if (hips == root || !UnityObjAlive(parent)) throw std::runtime_error("visual_hips_unavailable");
      s.visual = {hips,parent,NormQ(GetBoneWorldRot(root)*s.mapper.retargeter().sourceBasis())};
      if(s.local) s.visual.sourceToWorld=interaction_feet::Level(s.visual.sourceToWorld);
      s.actorRoot = root;
      if(EngineActive()){
        s.detail.bind(s_allBones);
        auto roles=rig.roles;
        for(int role=24;role<=53;++role){
          const int j=roles[role];
          if(j<0 || j>=int(rig.bones.size()) || !rig.bones[j].calibrated)roles[role]=-1;
        }
        s.rig.bind(s_allBones,roles,poser_secondary::ModelKey(rig.model));
        for(const auto &site:s.detail.sites()){
          using K=interaction_detail::Kind;
          using R=interaction_rig::Region;
          const R region=site.kind==K::Cheek?R::Cheek:site.kind==K::Ear?R::Ear:
                         site.kind==K::Tail?R::Tail:R::Hair;
          s.rig.sites.push_back({site.index,site.parent,site.side,region});
        }
        Log("[INTERACTION] Endfield rig model=%s fingers=%d local=%d chest=%d",rig.model.c_str(),
            s.rig.fingers,int(s.detail.sites().size()),int(s.rig.left>=0));
      }
    }
  } catch (const std::exception &e) {
    return reject(e.what());
  }
  const auto grant = s.poseSession.begin(g_curCharKey,s_bonesRev,session,interaction::Now());
  if (!grant) return reject(u8"无法为当前角色建立交互会话。");
  s.animator = g_charAnimator;
  s.control.session = session;
  s.control.grant = grant;
  s.performance={};
  s.control.grab = fullBody && bus.grabSession.load() == session;
  s.grabStarts = 0;
  s.vrStarts=0;
  s.vrGrip={};
  s.vrSample=-1;
  s.vrTracked=false;
  s.maxHandles = 0;
  s.overlay={};
  ++s.control.revision;
  s.control.actor = g_curCharKey;
  s.control.model = CurrentCharModelKey();
  s.control.state = "granted";
  s.control.reason = "user";
  if(s.local && s.switchingCard && s.switchingActor==s.control.actor)
    s.switchingCard->restore(*s.local->mind);
  s.switchingCard.reset();
  s.message.clear();
  g_actorContext.motionOwner = poser::MotionOwner::interaction;
  Log("[INTERACTION] grant=%llu rig=%d full=%d grab=%d source=%s version=%s",s.control.grant,s.poseSession.rig(),int(fullBody),
      int(s.control.grab),!s.local?"external":s.local->engine?"AwakenCore":"local",
      s.local?s.local->engineVersion.c_str():"");
  Publish();
  return true;
}
static bool Locked(void *transform) {
  for (int i = 0; i < s_humanBoneCount; ++i)
    if (s_humanBones[i].transform == transform) return s_humanBones[i].locked;
  return false;
}
static Vec3 VisualOffset(const VisualRoot &visual) {
  mmd::Matrix parent, worldToParent;
  if (!UnityObjAlive(visual.parent) ||
      !MmdReadMatrix(g_transform_get_localToWorldMatrix,visual.parent,&parent) ||
      !mmd::Inverse(parent,worldToParent)) return {};
  const Vec3 world = visual.sourceToWorld * visual.target;
  return (worldToParent*mmd::TRS(world,{})).position()-worldToParent.position();
}
static void Apply(const mmd::SampledPose *pose, float weight) {
  auto &s = s_binding;
  const bool fullBody = s.visual.hips != nullptr;
  const auto &profile = s.mapper.profile();
  for (size_t i = 0; i < s.bones.size(); ++i) {
    auto &bone = s.bones[i];
    const auto &bind = profile.bones[i];
    if (!bone.transform || bone.transform == s.actorRoot || bind.parent < 0) continue;
    const bool write = pose && pose->write[i] && (fullBody || interaction::SupportedRole(bind.role));
    bool neutralTwist = false;
    if (fullBody && pose && !write) {
      for (int k=0;k<4 && !neutralTwist;++k) {
        const auto &tw = s.twistHelpers[k];
        if (tw.helpers[0]!=int(i) && tw.helpers[1]!=int(i)) continue;
        const int ownerIdx = profile.roles[(k<2?13:15)+(k&1)];
        neutralTwist = ownerIdx>=0 && pose->write[ownerIdx] && !Locked(s.bones[ownerIdx].transform);
      }
    }
    if (pose && !write && !neutralTwist) {
      RestoreBone(bone);
      continue;
    }
    if ((!pose && !bone.pose.ownsRotation()) || !UnityObjAlive(bone.transform)) continue;
    const auto twist = s.mapper.retargeter().armTwistRoles(int(i));
    bool locked = Locked(bone.transform);
    if (twist[0] >= 0) for (int role : twist) {
      const int link = profile.roles[role];
      if (link >= 0 && Locked(s.bones[link].transform)) locked = true;
    }
    if (locked) { RestoreBone(bone); continue; }
    const Quat rotation = pose ? (write ? pose->localRot[i] : bind.localRot) : bone.pose.target();
    auto *t = bone.transform;
    if (fullBody) {
      bone.pose.observe(GetBoneLocalRot(t),JointTolerance);
      const Vec3 actual = GetBoneLocalPos(t);
      Vec3 target = bind.localPos;
      if (t == s.visual.hips) target = target + VisualOffset(s.visual);
      bone.pose.apply(rotation,actual,target,weight,JointTolerance,
          [t](Vec3 p, Quat q) { MmdRawPose(t,p,q); return true; });
    } else {
      bone.pose.rotate(rotation,weight,[t](Quat q) { Write(t,q); return true; });
    }
  }
}
static void GroundLocal(mmd::SampledPose &pose,const interaction::Frame &sample) {
  auto &s=s_binding;
  const auto &p=s.mapper.profile();
  mmd::Matrix model;
  if(Locked(s.visual.hips) || !UnityObjAlive(s.visual.hips) ||
     !MmdReadMatrix(g_transform_get_localToWorldMatrix,s.actorRoot,&model)) {s.legs={};return;}
  const auto correction=interaction_feet::AlignHeading(p,pose,model,s.visual.sourceToWorld,
                                                        s.mapper.retargeter().sourceBasis());
  for(int r=0;r<=6;++r) {
    const int i=p.roles[r];
    if(i<0 || Locked(s.bones[i].transform) || !UnityObjAlive(s.bones[i].transform)) {
      s.legs={};return;
    }
  }
  s.legs.apply(p,pose,model,s.visual.sourceToWorld,sample,s.timeline.alignment,s.visual.target,correction);
  if(!s.local->engine) return;
  s.fixedWorld=sample.anchorWorld;
  if(std::none_of(s.fixedWorld.begin(),s.fixedWorld.end(),[](const auto &v){return v.has_value();})) return;
  auto constraints=sample;
  for(int side=0;side<2;++side) {
    for(int role=13+side;role<=17+side;role+=2) {
      const int i=p.roles[role];
      if(i>=0 && i<int(s.bones.size()) && UnityObjAlive(s.bones[i].transform) &&
         !Locked(s.bones[i].transform)) continue;
      for(auto part:{interaction::grab::Part::LeftHand,interaction::grab::Part::LeftElbow,
                     interaction::grab::Part::LeftShoulder})
        constraints.anchorWorld[int(part)+side].reset();
      break;
    }
  }
  interaction_anchors::Apply(p,pose,model,s.visual.sourceToWorld,constraints,s.visual.target);
}
static void MeasureContacts() {
  auto &s=s_binding;
  if(s.poseSession.weight()<1 || !s.legs.active || (s.legs.transition>=0 && s.legs.last-s.legs.transition<.12)) return;
  for(int i=0;i<2;++i) {
    const auto &foot=s.legs.feet[i];
    if(!foot.planted) continue;
    const auto &bone=s.bones[s.mapper.profile().roles[5+i]];
    if(!bone.pose.ownsRotation() || !UnityObjAlive(bone.transform)) continue;
    const auto error=(GetBoneWorldPos(bone.transform)-foot.origin)-foot.anchor;
    ++s.footStats.samples;
    s.footStats.maxSlide=(std::max)(s.footStats.maxSlide,std::hypot(error.x,error.z));
    s.footStats.maxHeightError=(std::max)(s.footStats.maxHeightError,std::abs(error.y));
  }
}
static void StartLocal() {
  auto &s=s_binding;
  if(!OnGameThread() || s.animator || s.local || Busy() || !MmdCharacterReady() ||
     CharacterSwitchInProgress() || !poser_agreement::Allowed() || g_curCharKey.empty()) return;
  try {
    HMODULE module=nullptr;
    if(!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS|GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
       reinterpret_cast<LPCWSTR>(&StartLocal),&module)) throw std::runtime_error("missing plugin");
    std::wstring file(32768,L'\0');
    const auto length=GetModuleFileNameW(module,file.data(),DWORD(file.size()));
    if(!length || length>=file.size()) throw std::runtime_error("invalid plugin directory");
    file.resize(length);
    const auto script=std::filesystem::path(file).parent_path()/L"poser-local"/L"src"/
                      (s.chooseEngine?L"engine-solver.mjs":L"local-solver.mjs");
    s.local=interaction_local::Start(script.wstring());
    if(!s.local) {s.message=u8"求解器正在退出，请稍后重试。";return;}
    s.suspendedExternal=std::move(s.control);
    s.control={};
    s.requestedActor=g_charAnimator;
    s.requestedRevision=s_bonesRev;
    s.requestedKey=g_curCharKey;
    s.local->invite=s.invite;
    s.local->fear=s.fear;
    s.local->aversion=s.aversion;
    s.message.clear();
  } catch(...) {StopLocal();s.message=u8"本机求解器未能启动，请检查安装。";}
}
static void SelectSolver(bool engine) {
  auto &s=s_binding;
  if(s.chooseEngine==engine || s.restart || s.poseSession.releasing() || bool(s.local)!=bool(s.animator)) return;
  s.chooseEngine=engine;
  s.message.clear();
  if(!s.local) return;
  const double now=interaction::Now();
  // The old grant owns its pipe, input queue, dialogue and body until Finish.
  // Save only the actor identity and user preferences, never live input.
  s.restart=Binding::Restart{s.animator,s.poseSession.rig(),s.control.actor,s.desktop.enabled,s.desktop.freeView,{now+6,2,.05}};
  s.switchingCard=std::make_unique<interaction_local::RoleCard>(*s.local->mind);
  s.switchingActor=s.control.actor;
  Revoke("solver_changed",now);
}
static void ResumeSolver(bool enabled) {
  auto &s=s_binding;
  if(!s.restart || s.local) return;
  auto &pending=*s.restart;
  const bool eligible=enabled && pending.actor==g_charAnimator && pending.revision==s_bonesRev &&
      pending.key==g_curCharKey && !s.animator && !Busy() && MmdCharacterReady() &&
      poser_agreement::Allowed();
  // Never reacquire the output until the old pipe is gone and native writers
  // have restored the actor. All game and cloth queries stay on this thread.
  const bool busy=eligible && (interaction_local::running.load() || s_cloth.releasing ||
      ClothBonePending() || ClothBoneLeased() || ClothSquadRestoring());
  const int frame=eligible && !busy && s_clothUnity.frame ? ClothFrame() : -1;
  const auto result=pending.handoff.poll(interaction::Now(),eligible,busy,frame);
  if(result==poser::EngineHandoff::Result::Wait) return;
  if(result==poser::EngineHandoff::Result::Cancel) {
    s.restart.reset();
    s.switchingCard.reset();
    s.message=u8"切换已取消，请确认角色可用后重新开始。";
    return;
  }
  const bool desktop=pending.desktop,freeView=pending.freeView;
  s.restart.reset();
  StartLocal();
  if(s.local) {
    s.desktop.enabled=desktop;
    s.desktop.freeView=freeView;
    s.desktop.resetView=true;
  }
}
static const interaction_view::Frame *CurrentView() {
  const auto &s=s_binding;
  if(!s.local || !SameActor() || !s.view.fresh(interaction::Now(),s.control.grant,s.poseSession.rig())) return nullptr;
  return &s.view;
}
static bool ReadView(void *camera,interaction_view::Frame &frame) {
  if(!UnityObjAlive(camera) ||
     !mmd_camera::Read(g_camera_get_worldToCameraMatrix,camera,frame.view)) return false;
  frame.rect={};
  if(g_camera_get_rect && !mmd_camera::Read(g_camera_get_rect,camera,frame.rect)) return false;
  interaction::grab::detail::Projection validation;
  auto readProjection=[&](void *method) {
    return mmd_camera::Read(method,camera,frame.projection) && validation.prepare(frame.camera(4096,4096));
  };
  return readProjection(g_camera_get_stableProjection) || readProjection(g_camera_get_projectionMatrix);
}
static void CaptureView(double now,void *camera,bool manager) {
  auto &s=s_binding;
  auto &frame=s.view;
  frame.at=0;
  s.lastCamera=now;
  interaction_local::View sample{now};
  if(!ReadView(camera,frame)) {
    // Only Unity's designated main camera may substitute for CameraManager.
    void *main=nullptr;
    if(!mmd_camera::Call(g_camera_get_main,nullptr,nullptr,&main) || !ReadView(main,frame)) {
      s.local->views.publish(sample);
      return;
    }
    manager=false;
  }
  frame.points.assign(s.bones.size(),std::nullopt);
  auto capture=[&](int index) {
    if(index<0 || index>=int(s.bones.size()) || frame.points[index]) return;
    auto *t=s.bones[index].transform;
    Vec3 world;
    if(UnityObjAlive(t) && mmd_camera::Read(g_transform_get_position,t,world)) frame.points[index]=world;
  };
  const auto &rig=s.mapper.profile();
  // The first 19 roles include the physical handles. Read local touch
  // sites only during Alt input. The skeleton display reuses these samples.
  for(int role=0;role<=18;++role) capture(rig.roles[role]);
  if(s.local->engine && (GetAsyncKeyState(VK_MENU)&0x8000))
    for(const auto &site:s.rig.sites)capture(site.index);
  if(g_guiVisible && ShowSkeleton() && s.bones.size()==s_allBones.size())
    for(size_t i=0;i<s.bones.size();++i)
      if(RigShowBone(s.bones[i].transform,s_allBones[i].name,g_fullBones)) capture(int(i));
  const auto &hips=frame.points[rig.roles[0]];
  if(hips) {
    sample.observer=interaction::observer::fromView(frame.view,*hips,s.visual.sourceToWorld);
    if(s.poseSession.displayed() && sample.observer) {
      frame.grant=s.control.grant;
      frame.revision=s.poseSession.rig();
      frame.manager=manager;
      frame.at=now;
    }
  }
  s.local->views.publish(sample);
}
static void AfterCamera(void *camera) {
  auto &s=s_binding;
  if(s.desktop.cameraActive && s.desktop.freeView && s.desktop.enabled &&
     s.view.fresh(interaction::Now(),s.control.grant,s.poseSession.rig())) return;
  if(!s.local || !s.animator || s.poseSession.releasing() || !OnGameThread() ||
     CharacterSwitchInProgress() || !SameActor()) return;
  if(EngineActive() && !s.freeze.released)s.detail.replay(s_allBones,DetailAllowed);
  CaptureView(interaction::Now(),camera,true);
}
static void PublishCamera(double now) {
  auto &s=s_binding;
  if(s.desktop.cameraActive && s.desktop.enabled && s.desktop.freeView &&
     s.view.fresh(now,s.control.grant,s.poseSession.rig())) return;
  if(!s.local || s.poseSession.releasing() || !s.visual.hips || now-s.lastCamera<1./120) return;
  // Bootstrap before the solver's first pose, or fall back on builds
  // without a final CameraManager callback. Never mix samples.
  if(s.view.manager && s.view.at>0 && now-s.view.at<.10) return;
  CaptureView(now,nullptr,false);
}
static void Tick(bool enabled) {
  if (!OnGameThread() || CharacterSwitchInProgress()) return;
  auto &s = s_binding;
  ResumeSolver(enabled);
  if(s.local && !s.animator) {
    if(!enabled || s.requestedActor!=g_charAnimator || s.requestedRevision!=s_bonesRev ||
        s.requestedKey!=g_curCharKey || Busy() ||
        CharacterSwitchInProgress()) {StopLocal();return;}
    if(s.local->done.load()) {
      Log("[INTERACTION] local startup failed: %s",s.local->error.c_str());
      s.message=s.local->engine ? u8"Engine 启动失败，请检查 poser-local 及 AwakenCore 版本。可切回旧版重新开始。"
                                : u8"本机求解器启动失败，请检查 Node.js 和 poser-local 文件。";
      StopLocal();return;
    }
    if(!s.local->ready.load()) return;
    if(!Grant()) {StopLocal();return;}
  }
  auto &bus = ActiveBus();
  if (!s.animator) {
    // Retry a revocation snapshot if the transport held the other slot.
    Publish();
    return;
  }
  const double now = interaction::Now();
  if(s.freeze.released) {
    ReleaseNow("manual_unfreeze");
    return;
  }
  if (!SameActor() || !enabled || Busy()) {
    ReleaseNow(!enabled ? "disabled" : "actor_unavailable");
    return;
  }
  const bool disconnected = bus.connected.load() != s.control.session;
  if(EngineActive())s.detail.undo(s_allBones);
  if (disconnected) bus.accepting.store(0);
  if (!s.poseSession.releasing()) {
    interaction::Timeline incoming;
    if (bus.poses.read(incoming) && incoming.count &&
        s.poseSession.accepts(g_curCharKey,s_bonesRev,incoming.session,incoming.grant))
      s.timeline = std::move(incoming);
    if (s.timeline.expired(s.poseSession.grantedAt(),now))
      Revoke(disconnected ? "disconnected" : "stream_timeout",now);
  }
  Publish();
  if (s.poseSession.releaseComplete(now)) {
    Finish(true);
    return;
  }
  if (!s.timeline.count) {PublishCamera(now);return;}
  const bool fullBody = s.visual.hips != nullptr;
  std::vector<Quat> reference;
  if (!fullBody) {
    reference.reserve(s.bones.size());
    for (auto &bone : s.bones) {
      const bool root = s.mapper.profile().bones[reference.size()].parent < 0;
      Quat q = !root && bone.transform && UnityObjAlive(bone.transform) ? GetBoneLocalRot(bone.transform) : Quat{};
      reference.push_back(bone.pose.observe(q,JointTolerance));
    }
  }
  if (s.poseSession.releasing()) {
    const float weight = s.poseSession.releaseWeight(now);
    Apply(nullptr,weight);
    if (fullBody) s.face.update(s.timeline.skeleton,nullptr,weight,s.mapper.profile());
    if(s.clothSlot<ClothActorCount) PrepareCloth(true);
    if(fullBody) SubmitPhysics(s.poseSession.releaseElapsed(now),weight,nullptr);
    return;
  }
  if (fullBody && !s.timeline.skeleton.hasFullBody()) {
    s.message = u8"全身原型需要腰、双腿和双脚的骨架数据。";
    ReleaseNow("full_body_skeleton_required");
    return;
  }
  const auto sample = s.timeline.sample(now);
  const auto source = interaction::CameraFrame(s.timeline.skeleton,sample,fullBody);
  if(s.local && !s.physics && (ClothSquadRestoring() || s_cloth.releasing)) {
    if(s.restoreStarted<0) s.restoreStarted=now;
    if((now-s.restoreStarted)*1000>=kMmdClothGateTimeoutMs) {
      s.message=u8"上一段衣物物理尚未恢复，已取消本机交互。";
      ReleaseNow("physics_restore_pending");
      return;
    }
    s.preparing=true;
    PublishCamera(now);
    return;
  }
  if(s.local && (!CurrentClothActor() || !source.lower.front() || !StartPhysics())) {
    s.message=u8"角色物理未就绪，已交还角色。";
    ReleaseNow("physics_unavailable");
    return;
  }
  auto pose = fullBody ? s.mapper.sampleFullBody(source) : s.mapper.sample(source,reference);
  if(s.local) for(size_t i=0;i<s.bones.size();++i) s.bones[i].driven=pose.write[i]!=0;
  const bool cloth=fullBody && PrepareCloth(source.lower.front().has_value());
  // Only the displayed body waits for MMD's first-pose admission. The
  // solver, camera heartbeat and packet timeout continue on the live clock.
  if(s.local && cloth && ClothBlockFirstBodyPose("single-preparation",MayAdjustAccessory)) {
    s.preparing=true;
    PublishCamera(now);
    return;
  }
  s.preparing=false;
  if (s.poseSession.display(now)) {
    Log("[INTERACTION] first pose grant=%llu channels=%d",s.control.grant,int(s.timeline.skeleton.expressionCount));
  }
  const float weight = s.poseSession.weight();
  if (fullBody) s.visual.target = interaction::BodySourcePosition(sample.rootPosition);
  if (s.local && fullBody) GroundLocal(pose,sample);
  if(EngineActive() && fullBody) {
    const auto available=[&](int i){
      if(i<0 || i>=int(s.bones.size()))return false;
      const auto *t=s.bones[i].transform;
      for(const auto &a:s_accessoryBones)if(a.transform==t && a.locked)return false;
      return UnityObjAlive(s.bones[i].transform) && !Locked(s.bones[i].transform);
    };
    interaction_cheek::Apply(s.mapper.profile(),pose,s.rig,sample,available);
    s.armDetail.apply(s.mapper.profile(),pose,s.twistHelpers,sample,available);
  }
  Apply(&pose,weight);
  if (s.local && fullBody) MeasureContacts();
  PublishCamera(now);
  if (fullBody) s.face.update(s.timeline.skeleton,&sample,weight,s.mapper.profile());
  if (fullBody) SubmitPhysics(sample.sourceTime,weight,&sample);
  if(fullBody && EngineActive())s.detail.apply(s_allBones,now,weight,DetailAllowed);
  if(s.local) {
    auto &p=s.performance;
    const auto &latest=s.timeline.frames[s.timeline.count-1];
    if(!p.ticks) {p.begin=now;p.packets=s.local->frames.load();}
    else {
      p.gap=(std::max)(p.gap,now-p.lastTick);
      if(sample.sourceTime<=p.lastSample)++p.stalls;
    }
    p.lastTick=now;p.lastSample=sample.sourceTime;++p.ticks;
    p.latency=(std::max)(p.latency,latest.received-latest.sourceTime);
    p.work=(std::max)(p.work,interaction::Now()-now);
    if(now-p.begin>=5.) {
      Log("[INTERACTION] cadence grant=%llu source=%s bodyHz=%.1f solverHz=%.1f heldFrames=%u maxGapMs=%.1f maxSolveMs=%.1f maxApplyMs=%.1f nativeCloth=%d fallback=%d forces=%llu",
        s.control.grant,EngineActive()?"engine":"legacy",(p.ticks-1)/(now-p.begin),
        (s.local->frames.load()-p.packets)/(now-p.begin),p.stalls,1000*p.gap,1000*p.latency,1000*p.work,
        int(s_cloth.active),int(g_clothPlaybackGate.Fallback()),s_clothTurn.submissions);
      p={};
    }
  }
}
static bool DrawSolverChoice() {
  auto &s=s_binding;
  if(!s.local && s.animator) return false; // An external source owns the actor.
  ImGui::TextUnformatted(u8"本机求解器");
  ImGui::SameLine();
  ImGui::BeginDisabled(s.restart.has_value() || (s.local && (!s.animator || s.poseSession.releasing())));
  if(ImGui::RadioButton(u8"旧版##local",!s.chooseEngine)) SelectSolver(false);
  ImGui::SameLine();
  if(ImGui::RadioButton(u8"Engine##local",s.chooseEngine)) SelectSolver(true);
  ImGui::EndDisabled();
  if(s.restart) {
    ImGui::TextDisabled(u8"正在释放旧姿态，准备切换到 %s…",s.chooseEngine?"Engine":u8"旧版");
    if(ImGui::SmallButton(u8"取消切换并停止")) {
      s.restart.reset();
      s.switchingCard.reset();
    }
    return true;
  }
  if(s.local && s.animator && !s.poseSession.releasing()) {
    const auto &solver=*s.local;
    std::string state;
    s.local->state.read(state);
    ImGui::TextDisabled(u8"%s %s · %s · %u 帧",solver.engine?"AwakenCore":u8"旧版",
        solver.engineVersion.c_str(),state.empty()?u8"准备中":state.c_str(),solver.frames.load());
    ImGui::TextWrapped(u8"直接点选可切换。切换会松开抓点并结束本轮对话，保留角色卡。");
  }
  return false;
}
static void DrawEngineControls() {
  auto &s=s_binding;
  auto &solver=*s.local;
  ImGui::TextUnformatted(u8"牵行步态");
  const int gait=solver.gait.load();
  if(ImGui::RadioButton(u8"A 原版##gait",gait==0)) solver.gait=0;
  ImGui::SameLine();
  if(ImGui::RadioButton(u8"B 步态##gait",gait==1)) solver.gait=1;
  ImGui::SameLine();
  if(ImGui::RadioButton(u8"C 全身##gait",gait==2)) solver.gait=2;
  ImGui::TextDisabled("%s",solver.guidedWalking.load()?u8"自然牵行中":u8"单手平稳前行时启用 B / C，急拉和锁定沿用原版");
  ImGui::Checkbox(u8"仅触摸",&s.touchOnly);
  ImGui::SameLine();
  ImGui::TextDisabled(s.touchOnly?u8"按住 Alt，左键轻点或滑动，不抓取":u8"可触摸、拖动和固定 · 移动半径 5 米");
  ImGui::TextDisabled(u8"终末地适配 · 指节 %d/30 · 局部触点 %d · 胸部%s",
    s.rig.fingers,int(s.detail.sites().size()),s.rig.left>=0?u8"双侧":u8"通用");
  if(s.touchOnly)ImGui::TextWrapped(u8"轻抚脸颊，轻点嘴唇，或按住下巴上托。已固定时保留固定点，只做局部反馈。");
  poser_secondary::LoadSettings();
  if(ImGui::Checkbox(u8"第二骨骼物理增强##engine",&poser_secondary::enabled))poser_secondary::SaveSettings();
  if(ImGui::IsItemHovered())ImGui::SetTooltip(u8"与 MMD 共用开关及强度。支持的角色在胸前滑动时会有局部位移。");
  if(poser_secondary::enabled && s.physics) {
    const auto &body=s.physics->secondary;
    ImGui::TextWrapped("%s",poser_secondary::strength<=0 || poser_secondary::settings.offsetLimit<=0?
      u8"局部位移为零，请检查 MMD 强度与位移上限":body.status.c_str());
  }
  if(ImGui::Checkbox(u8"悬停伸手",&s.invite)) solver.invite=s.invite;
  ImGui::SameLine();
  if(ImGui::Checkbox(u8"害怕模式",&s.fear)) {
    solver.fear=s.fear;
    if(!s.fear) {s.aversion=false;solver.aversion=false;}
  }
  ImGui::SameLine();
  ImGui::BeginDisabled(!s.fear);
  if(ImGui::Checkbox(u8"厌恶反应",&s.aversion)) solver.aversion=s.aversion;
  ImGui::EndDisabled();
  if(s.fear) ImGui::TextWrapped(u8"空闲时按住 Alt，不按左键，从侧面移向角色。请给她留出躲避空间。");
  const bool canFlirt=s.animator && s.poseSession.displayed() && !s.poseSession.releasing() && s.control.grant && SameActor();
  if(!canFlirt || !s.touchOnly || s.fear)solver.romanceGrant=0;
  bool romance=canFlirt && solver.romanceGrant.load()==s.control.grant;
  ImGui::BeginDisabled(!canFlirt);
  if(ImGui::Checkbox(u8"暧昧互动（确认当前角色已满 18 岁）",&romance)) {
    if(romance) {
      s.touchOnly=true;
      s.fear=s.aversion=false;
      solver.aversion=false;
      solver.fear=false;
    }
    solver.romanceGrant=romance?s.control.grant:0;
  }
  ImGui::EndDisabled();
  if(!canFlirt)ImGui::TextDisabled(u8"等待当前角色就绪。");
  else if(!romance && (!s.touchOnly || s.fear))
    ImGui::TextWrapped(u8"勾选后切到「仅触摸」，同时关闭害怕和厌恶。");
  if(romance){
    if(s.desktop.enabled)ImGui::TextWrapped(u8"松开手势抓取后，按住 Alt 用鼠标触摸。");
    ImGui::TextWrapped(u8"轻托下巴，或按住嘴唇约半秒再松手。慢抚耳侧、颈部和锁骨，来回轻划腰侧，或停在掌心。");
    ImGui::TextDisabled(u8"仅本次有效。换角色或切换求解器后关闭。");
  }
  using interaction_local::Action;
  ImGui::BeginDisabled(solver.action.load()!=Action::None);
  if(ImGui::SmallButton(u8"伸手##engine")) solver.action=Action::Offer;
  ImGui::SameLine();
  if(ImGui::SmallButton(u8"挥手##engine")) solver.action=Action::Wave;
  ImGui::SameLine();
  if(ImGui::SmallButton(u8"点头##engine")) solver.action=Action::Nod;
  ImGui::EndDisabled();
  int count=0;
  for(auto bits=solver.anchors.load();bits;bits&=bits-1) ++count;
  ImGui::TextDisabled(u8"固定点 %d",count);
  ImGui::SameLine();
  ImGui::BeginDisabled(!count);
  if(ImGui::SmallButton(u8"全部解除")) {
    interaction::grab::Event clear{};
    clear.grant=s.control.grant;
    clear.at=interaction::Now();
    clear.phase=interaction::grab::Phase::End;
    clear.anchor=interaction::grab::Anchor::Clear;
    ActiveBus().grabs.push(clear);
  }
  ImGui::EndDisabled();
  interaction_local::Feedback reaction;
  if(solver.feedback.read(reaction)) {
    if(romance)if(const char *label=interaction_local::RomanceLabel(reaction.romance))
      ImGui::TextColored(ImVec4(1.f,.65f,.72f,1.f),u8"暧昧 · %s",label);
    if(!reaction.held.empty()) {
      ImGui::SameLine();
      ImGui::TextDisabled(u8"%s · %s",reaction.rigid?u8"提拉锁定":u8"抓取",reaction.held.c_str());
    }
    if(!reaction.faceGesture.empty()){
      const auto &face=reaction.faceGesture;
      const auto *name=face=="cheek"?u8"蹭脸":face=="rub"?u8"揉脸":face=="lips"?u8"抿唇":u8"托下巴";
      ImGui::TextDisabled(u8"反应 · %s%s",name,count?u8"（保留固定）":"");
    }else if(!reaction.touch.empty())
      ImGui::TextDisabled(u8"%s · %s",!reaction.stroking?u8"触碰":reaction.touch=="chest"?u8"揉动":u8"轻抚",interaction_local::TouchLabel(reaction.touch));
    else if(s.fear && std::abs(reaction.evade)>.001f)
      ImGui::TextDisabled(u8"正在躲避 · %.2f 米/秒",std::abs(reaction.evade));
    else if(!reaction.cue.empty() && interaction::Now()-reaction.cueAt<4) {
      const auto &cue=reaction.cue;
      const char *name=cue=="touch-heart"?u8"轻触胸口":cue=="touch-cover"?u8"护住胸口":
                       cue=="touch-comb"?u8"顺着头发轻抚":cue=="touch-backtrack"?u8"来回摸头":
                       cue=="touch-circle"?u8"头顶画圈":cue=="touch-rest"?u8"手放在头上":
                       cue=="touch-pause"?u8"停下轻抚":cue=="touch-resume"?u8"继续轻抚":
                       cue=="touch-lift-away"?u8"松手抬头":cue=="touch-cheek"?u8"轻点脸颊":
                       cue=="touch-lips"?u8"轻点嘴唇":cue=="touch-chin"?u8"触碰下巴":
                       cue=="touch-caress"?u8"摸头":cue=="touch-waist"?u8"触碰腰部":cue.c_str();
      ImGui::TextWrapped(u8"反应 · %s",name);
    }
  }
}
static void Draw() {
  if (!OnGameThread()) return;
  if (!ImGui::CollapsingHeader(u8"交互源", ImGuiTreeNodeFlags_DefaultOpen)) return;
  const auto session = interaction::Bus().connected.load();
  const bool disconnecting = session && interaction::Bus().disconnect.load() == session;
  const bool bound = s_binding.animator != nullptr;
  if(DrawSolverChoice()) return;
  if (s_binding.local) {
    if(!bound) {
      ImGui::TextDisabled(u8"正在启动本机求解器…");
      if(ImGui::Button(u8"取消启动")) StopLocal();
      return;
    }
    ImGui::TextDisabled("%s",s_binding.poseSession.releasing()?u8"正在交还角色":
        s_binding.preparing?u8"本机交互 · 等待 MMD 衣物准备或恢复":
        !s_binding.poseSession.displayed()?u8"本机交互 · 等待首帧":
        s_binding.desktop.cameraActive?u8"本机全身交互 · 独立视点":
#ifndef POSER_DESKTOP_ONLY
        s_binding.local->observingVr.load()?u8"本机全身交互 · VR 头显视点":
#endif
        s_binding.local->observing.load()?u8"本机全身交互 · 游戏镜头":u8"本机全身交互 · 等待游戏镜头");
    if(s_binding.freeze.owned) ImGui::TextDisabled(u8"身体已自动冻结 · 解冻将停止交互");
    if(!s_binding.poseSession.releasing() && s_binding.poseSession.displayed()) {
      if(s_binding.local->engine) DrawEngineControls();
      auto &d=s_binding.desktop;
#ifndef POSER_DESKTOP_ONLY
      ImGui::BeginDisabled(s_binding.vrFresh() && !d.enabled);
#endif
      if(ImGui::Checkbox(u8"桌面体感",&d.enabled)) {
        d.resetView=true;
        d.freeView=d.enabled;
        d.focusLost=false;
        d.checkAt=0;
        d.anchor={};
      }
#ifndef POSER_DESKTOP_ONLY
      ImGui::EndDisabled();
#endif
      if(d.enabled) {
        ImGui::SameLine();
        if(ImGui::Checkbox(u8"独立视点",&d.freeView)) {d.resetView=true;d.focusLost=false;}
        if(d.focusLost) ImGui::TextWrapped(u8"镜头已交还游戏。回到游戏窗口后，可重新勾选独立视点。");
        if(d.freeView) {
          if(ImGui::SmallButton(u8"回到游戏镜头位置")) d.resetView=true;
          ImGui::TextWrapped(u8"方向键移动，PageUp / PageDown 升降，按住右键拖动转向。Esc 退出独立视点。");
          if(!d.cameraActive) ImGui::TextDisabled(u8"等待可用镜头，请关闭第一人称和固定跟随。");
        }
        if(!d.member) ImGui::TextWrapped(u8"等待确认当前主控或队友，请检查选角和镜头。");
        else if(!d.online) ImGui::TextWrapped(u8"等待手势。本机可启动 Mocap 游戏手势或摄像头助手，远程请启动手势接收端。");
        else {
          if(d.vision.flags&interaction::desktop::Vision::Mocap)
            ImGui::TextDisabled(u8"AwakenCore Mocap · 先张手再握拳 · 前伸推远，收手拉近 · 一次抓一个部位");
          ImGui::TextDisabled("%s",d.hands.active()?
            (d.hands.liftLocked()?u8"悬空已锁定 · 拖动悬空 · 张手松开":u8"正在抓取 · 原地握拳 0.6 秒锁定悬空 · 张手松开"):
            d.tracking?u8"左手青色，右手橙色 · 靠近部位显圆 · 握拳抓起全身部位 · 按住 Alt 离合续控":u8"请让手掌完整入镜");
          ImGui::TextDisabled(u8"轻触 %llu · 牵手 %llu",d.touches,d.holds);
          if(ImGui::SmallButton(u8"重设头部参考位置")) d.anchor={};
          if(d.sensed.looking) {
            ImGui::SameLine();
            ImGui::TextDisabled("%s",*d.sensed.looking?u8"头朝屏幕（估计）":u8"头已转开（估计）");
          }
        }
      }
    }
#ifndef POSER_DESKTOP_ONLY
    if(s_binding.vrFresh() && !s_binding.desktop.enabled) {
      ImGui::TextDisabled("%s",s_binding.vrGrip.active()?u8"VR · 正在牵手，松开后继续本机交互":
          s_binding.vrTracked?u8"VR · 靠近当前角色的手腕，按住侧握键牵手":u8"VR · 等待手柄或手部跟踪");
    }
#endif
    if(s_binding.physics) {
      if(g_freezeAccessories) ImGui::TextDisabled(u8"MMD 头发和衣物已冻结");
      else if(g_clothPlaybackGate.Fallback())
        ImGui::TextWrapped(u8"衣物碰撞增强未通过校验 · %s",s_cloth.releasing || !s_cloth.active?
          u8"等待原生物理恢复":s_clothTurn.status);
      else if(!ClothEnhancementEnabled())
        ImGui::TextDisabled(u8"MMD 原生衣物 · 碰撞增强未启用");
      else {
        s_collisionInspect.store(true);
        const auto ui=CollisionGetUi();
        const int applied=ui.authoredApplied+ui.autoConnectionsApplied+ui.autoSkinApplied+ui.autoPartialApplied;
        if(ui.session && ui.session==s_cloth.owner.session && applied && !ui.boneRestoring)
          ImGui::TextDisabled(u8"MMD 衣物 · 已增强 %d 个部位",applied);
        else if(ui.autoPreparing || g_clothPlaybackGate.Holding(1u,s_clothRequestGeneration))
          ImGui::TextDisabled(u8"MMD 衣物 · 正在匹配当前服装");
        else ImGui::TextDisabled(u8"MMD 原生衣物 · 暂无已增强部位");
      }
    }
  } else if(!bound) {
    const bool busy=Busy();
    ImGui::BeginDisabled(busy || !MmdCharacterReady() || g_curCharKey.empty() || interaction_local::running.load());
    if(ImGui::Button(u8"开始本机交互")) StartLocal();
    ImGui::EndDisabled();
    if(s_binding.local) return;
    ImGui::TextWrapped("%s",busy?u8"请先停止使用此角色的其他功能。":u8"在顶部选择主控或队友，再开始本机交互。"
#ifndef POSER_DESKTOP_ONLY
      u8"接入 VR 时使用头显视点，无需配对。"
#endif
    );
  } else ImGui::TextDisabled("%s",s_binding.poseSession.releasing()?u8"正在交还角色":u8"外部交互源已接管角色");
  if (bound && s_binding.visual.hips && s_binding.poseSession.displayed()) {
    const auto &s=s_binding;
    if (!s.timeline.skeleton.expressionCount) ImGui::TextWrapped(u8"交互源未声明表情。");
    else if (s.face.rejected) ImGui::TextWrapped(u8"中性脸校验失败，已暂停接管表情。请收回后刷新骨骼，再重新授权。");
    else if (s.face.active) ImGui::TextDisabled(s.face.neutral?u8"MMD 表情 · %d 路 · Avatar 基准":u8"MMD 表情 · %d 路",s.face.mapped);
    else ImGui::TextDisabled(s_faceBonesCaptured ? u8"等待可用的表情映射" : u8"等待 MMD 面部基线");
  }
  if (bound && s_binding.control.grab && !s_binding.poseSession.releasing()) {
    const auto &o=s_binding.overlay;
    const bool engine=s_binding.local && s_binding.local->engine;
    SkeletonCheckbox();
    if(engine) {
      ImGui::SameLine();
      ImGui::BeginDisabled(s_binding.touchOnly);
      ImGui::Checkbox(u8"显示抓点",&s_binding.engineHandles);
      ImGui::EndDisabled();
    }
    ImGui::SameLine();
    ImGui::TextDisabled(u8"抓点 %d / %d",o.visible,interaction::grab::HandleCount(bool(s_binding.local),engine));
    if (s_binding.poseSession.displayed() && !o.visible)
      ImGui::TextWrapped(u8"请让角色进入游戏镜头，退出第一人称视角。");
    else if (o.visible && !o.draggable)
      ImGui::TextWrapped(u8"灰色抓点未接管或已锁定。请检查骨骼锁定。");
    else {
      if(s_binding.local) ImGui::TextDisabled("%s",engine?u8"头、肩、肘、手腕、胸、腰、膝、脚踝":u8"头、肩、肘、手腕、腰、膝、脚踝");
      if(engine && s_binding.touchOnly)
        ImGui::TextWrapped(u8"按住 Alt 移动鼠标查看触摸部位，左键轻点或小幅来回滑动。关闭「仅触摸」可重新抓取。");
      else if(engine) ImGui::TextWrapped(u8"按住 Alt，左键轻抚或拖动，滚轮调远近。隐藏抓点时也可以操作。");
      else ImGui::TextWrapped(u8"按住 Alt，左键拖动，滚轮调远近。收起面板后，按住 Alt 只显示抓点。");
      if(engine && !s_binding.touchOnly) ImGui::TextWrapped(u8"按住 Alt 和左键，停留 0.6 秒锁定提拉，再停留 0.75 秒或按住 Shift 松手固定。"
        u8"拖动可调整固定点，双击解除，Esc 全部解除。头和胸只能拖动。");
    }
  }
  if (bound) {
    ImGui::BeginDisabled(s_binding.poseSession.releasing());
    if (ImGui::Button(s_binding.local?u8"停止本机交互":u8"收回")) Revoke("user",interaction::Now());
    ImGui::EndDisabled();
  }
  if (!s_binding.message.empty()) ImGui::TextWrapped("%s", s_binding.message.c_str());
  if (s_binding.local) {
    if(!s_binding.poseSession.releasing() && s_binding.poseSession.displayed()) companion::Panel(*s_binding.local->mind);
    return;
  }
  if (!bound && !ImGui::TreeNode(u8"外部交互源")) return;
  if (!bound) {
    const auto &code=InteractionPairCode();
    ImGui::Text(u8"配对码 %s",code.empty()?"-":code.c_str());
    ImGui::Checkbox(u8"全身原型（含视觉位移）",&s_fullBodyPreview);
    ImGui::BeginDisabled(!session || disconnecting || Busy() || g_curCharKey.empty());
    if(ImGui::Button(u8"交给交互源")) Grant();
    ImGui::EndDisabled();
  }
  if(session) {
    ImGui::SameLine();
    ImGui::BeginDisabled(disconnecting);
    if (ImGui::Button(u8"断开连接")) {
      if (s_binding.control.session == session) Revoke("panel_disconnect",interaction::Now());
      interaction::Bus().requestDisconnect(session);
    }
    ImGui::EndDisabled();
  }
  if(!bound) ImGui::TreePop();
}
} // namespace interaction_pose_service
