#pragma once
#include "math/first_person.h"
#include <array>
#include "core/game_hooks.h"
#include "game/char_state.h"
#include "math/quat_math.h"
#include "math/first_person_follow.h"

#include <atomic>
#include <memory>
#include <map>
#include <chrono>

struct GripReferences;

// 第一人称视角（借用游戏相机，插件不碰输入）
// ---------------------------------------------------------------
// 把游戏主相机搬到明确绑定的角色头骨位置。
//   - 鼠标环视、WASD 移动继续由游戏自己处理，插件不读也不发任何输入；
//   - 跟随关闭时使用游戏朝向，开启时使用绑定角色的 Avatar 标准朝向；
//   - 和 MMD 镜头共用接管/还原，可明确选择谁优先。
// UI 线程在 g_poseMutex 下改 settings 并 Publish() 出不可变快照；相机回调
// 不持锁，只读快照和 desired（对齐 mmd_camera 的 published 机制）。
namespace first_person {
constexpr float kPi = 3.14159265358979f;

// 眼睛偏移默认值（右/上/前，米）：实机调出来的对齐值。
static const Vec3 kDefaultOffset{0.f, 0.07f, -0.045f};

struct Target {
  void *actor=nullptr,*head=nullptr;
  uint32_t actorRef=0,headRef=0;
  Quat headingBias{};
  bool headingReady=false;
  ~Target() {
    if(!RuntimeClosing()&&il2cpp_gchandle_free) {
      if(headRef)il2cpp_gchandle_free(headRef);
      if(actorRef)il2cpp_gchandle_free(actorRef);
    }
  }
};

struct ActorSettings : Settings {
  bool pinTarget = false;
  bool preferFirstPerson = false;
  uint64_t targetRequest = 0;
  void *requestedActor = nullptr;
  int requestedRevision = -1;
  std::shared_ptr<const Target> target;
  // 相对视线的偏移（右/上/前，米）：把相机从"头骨原点"挪到眼睛。
  // 自动朝向之后的微调（度）。
  // 把头部骨骼缩到 0，避免镜头切在头脸网格里。
  // 镜头朝向跟着头骨走（摄像头驱动转头时画面一起转）。默认关：只挪位置、朝向还是游戏的。
  float smoothingSeconds = .10f;
  uint64_t followGeneration = 0;
};

static ActorSettings settings; // Active camera settings, independent of editor selection.
static std::map<std::string,ActorSettings> actorSettings;
static std::string viewActor;
static ActorSettings &EditorSettings(){return actorSettings[CurrentCharKey()];}
static std::shared_ptr<const ActorSettings> published = std::make_shared<const ActorSettings>();
static std::atomic<bool> desired{false};
// Called only while the requested actor owns the live skeleton context.
static bool (*calibrateHeading)(Quat &bias)=nullptr;

// 在持有 g_poseMutex 时调用（面板勾选 / 滑条 / 复位）。
static void Publish(bool realign=false) {
  auto previous=std::atomic_load(&published);
  if (realign || !previous || previous->enabled!=settings.enabled || previous->followHead!=settings.followHead)
    ++settings.followGeneration;
  desired.store(settings.enabled);
  std::atomic_store(&published, std::make_shared<const ActorSettings>(settings));
}
static ActorSettings Snapshot() {
  auto p = std::atomic_load(&published);
  return p ? *p : ActorSettings{};
}

// Resolve/retain Unity objects on the game thread, never from the GUI callback.
static std::string targetStatus;
static uint64_t handledTargetRequest=0;
static void TickBinding() {
  PruneCharStates();
  for(auto it=actorSettings.begin();it!=actorSettings.end();) {
    if(g_actorRegistry.contains(it->first)){++it;continue;}
    it=actorSettings.erase(it);
  }
  if(!viewActor.empty()&&!g_actorRegistry.contains(viewActor)) {
    viewActor.clear();settings.enabled=false;settings.target.reset();
    targetStatus=u8"绑定角色已离场，第一人称已停止";Publish(true);
  }
  if(!settings.enabled||!settings.pinTarget) {
    if(settings.target){settings.target.reset();Publish(true);}
    return;
  }
  if(handledTargetRequest==settings.targetRequest)return;
  handledTargetRequest=settings.targetRequest;
  settings.target.reset();
  if(CharacterSwitchInProgress()||settings.requestedActor!=g_charAnimator||settings.requestedRevision!=s_bonesRev||!CharAnimatorAlive()) {
    targetStatus=u8"角色已变化，请重新固定目标";Publish(true);return;
  }
  void *head=GetHumanoidBone(Head);
  if(!head||!UnityObjAlive(head)||!il2cpp_gchandle_new||!il2cpp_gchandle_free) {
    targetStatus=u8"目标头骨未就绪，请重新固定目标";Publish(true);return;
  }
  auto target=std::make_shared<Target>();target->actor=g_charAnimator;target->head=head;
  target->actorRef=il2cpp_gchandle_new(target->actor,false);
  target->headRef=il2cpp_gchandle_new(head,false);
  if(!target->actorRef||!target->headRef) {
    targetStatus=u8"无法保留目标，请重新固定目标";Publish(true);return;
  }
  target->headingReady=calibrateHeading&&calibrateHeading(target->headingBias);
  settings.target=target;
  targetStatus=target->headingReady?u8"已固定目标并读取角色标准朝向；切换编辑角色不会改绑视角":
      u8"已固定头骨，但标准朝向读取失败；可关闭跟随或重新绑定";
  // Actor parameters do not own retained targets. Only the active viewport and
  // its immutable snapshots retain Unity objects.
  Publish(true);
}
static void RequestTarget() {
  settings.requestedActor=g_charAnimator;settings.requestedRevision=s_bonesRev;++settings.targetRequest;
  settings.target.reset();targetStatus=u8"等待游戏线程固定当前角色";Publish(true);
}

// One viewport, with independent parameters for every actor. Enabling another
// observer explicitly transfers the viewport; selecting an editor does not.
static void PublishEditor(bool realign=false) {
  const auto key=CurrentCharKey();
  auto &edit=actorSettings[key];
  if(key.empty()){edit=ActorSettings{};return;}
  if(edit.enabled||edit.mmdEnabled) {
    if(!viewActor.empty()&&viewActor!=key)actorSettings[viewActor].enabled=actorSettings[viewActor].mmdEnabled=false;
    bool changed=viewActor!=key||(!settings.enabled&&!settings.mmdEnabled);
    const auto target=changed?std::shared_ptr<const Target>{}:settings.target;
    const auto generation=settings.followGeneration,request=settings.targetRequest;
    viewActor=key;settings=edit;settings.pinTarget=true;
    settings.target=target;settings.followGeneration=generation;settings.targetRequest=request;
    if(changed||!settings.target)RequestTarget();else Publish(realign);
    edit=settings;edit.target.reset();
  } else if(viewActor==key) {
    settings=edit;settings.enabled=settings.mmdEnabled=false;settings.target.reset();Publish(true);viewActor.clear();
  }
}
static void RequestEditorTarget() {
  auto &edit=EditorSettings();edit.enabled=true;edit.pinTarget=true;
  const auto request=settings.targetRequest;
  PublishEditor(true);
  if(settings.targetRequest==request)RequestTarget();
  edit=settings;edit.target.reset();
}
static first_person_math::HeadFollow follow; // camera callback only
static first_person_math::PoseSmoothing smoothing;
static void ResetFollow() {follow.reset();smoothing.reset();}


// 当前角色的头骨变换。切人中 / 没头骨都算失败。
static void *HeadTransform(const ActorSettings &s) {
  if(s.pinTarget) {
    if(s.target&&UnityObjAlive(s.target->actor)&&UnityObjAlive(s.target->head))return s.target->head;
    return nullptr; // Never silently bind a different character after destruction.
  }
  if (CharacterSwitchInProgress())
    return nullptr;
  void *head = GetHumanoidBone(Head);
  return (head && UnityObjAlive(head)) ? head : nullptr;
}

static bool HeadWorldPosition(const ActorSettings &s,Vec3 &out) {
  void *head = HeadTransform(s);
  if (!head)
    return false;
  Vec3 p = GetBoneWorldPos(head);
  if (!Finite(p) || (std::fabs(p.x) < 1e-4f && std::fabs(p.y) < 1e-4f &&
                     std::fabs(p.z) < 1e-4f))
    return false;
  out = p;
  return true;
}

// 相机回调只读取绑定时生成的朝向标定，不读取当前编辑角色的骨架。
static bool Solve(void *cameraTransform, const ActorSettings &s, Vec3 &position,
                  Quat &rotation) {
  Vec3 head{};
  if (!HeadWorldPosition(s,head)) {
    ResetFollow();
    return false;
  }
  void *headTransform=HeadTransform(s);
  if(s.followHead&&(!s.target||!s.target->headingReady)) {
    ResetFollow();return false;
  }
  Quat q;
  if (!follow.solve(s.followHead,s.followGeneration,headTransform,cameraTransform,s.pinTarget&&s.target?s.target->actor:g_charAnimator,
                    headTransform?GetBoneWorldRot(headTransform):Quat{},GetBoneWorldRot(cameraTransform),s.pitch,q,
                    s.target?s.target->headingBias:Quat{},s.yaw,s.roll)) {
    ResetFollow();return false;
  }
  rotation = q;
  position = head + q * s.offset;
  const double now=std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
  void *actor=s.pinTarget&&s.target?s.target->actor:g_charAnimator;
  void *root=SafeGetComponentTransform(actor);
  if(!UnityObjAlive(root)) {ResetFollow();return false;}
  return smoothing.solveAttached(s.followGeneration,actor,headTransform,cameraTransform,
                                 now,s.smoothingSeconds,s.followHead,GetBoneWorldPos(root),
                                 GetBoneWorldRot(root),position,rotation);
}
static std::atomic<bool> active{false},headHolding{false};
static std::atomic<const char*> status{u8"第一人称未开启"};
struct PlaybackTarget {
  void *actor=nullptr,*head=nullptr;
  Quat headToView;
  bool oriented=false;
  std::shared_ptr<GripReferences> references;
};
struct Context {
  bool playback=false,squad=false,blocked=false;
  uint64_t session=0;
  void *owner=nullptr;
  std::array<PlaybackTarget,4> targets;
};
static std::shared_ptr<const Context> context;
static void ClearPlayback() {std::atomic_store(&context,std::shared_ptr<const Context>{});}
static void Disable() {
  for(auto &entry:actorSettings)entry.second.enabled=entry.second.mmdEnabled=false;
  settings.enabled=settings.mmdEnabled=false;settings.target.reset();viewActor.clear();
  Publish(true);ClearPlayback();
}
static void PublishContext(const Context &next) {
  auto old=std::atomic_load(&context);
  bool same=old&&old->session==next.session&&old->owner==next.owner&&old->blocked==next.blocked&&
    old->playback==next.playback&&old->squad==next.squad;
  if(same)for(int i=0;i<4;++i) {
    const auto &a=old->targets[i],&b=next.targets[i];
    if(a.actor!=b.actor||a.head!=b.head||a.oriented!=b.oriented||a.references!=b.references||
        Quat::Angle(a.headToView,b.headToView)>.001f){same=false;break;}
  }
  if(!same)std::atomic_store(&context,std::make_shared<const Context>(next));
}
// An explicitly chosen empty slot must never fall back to another character.
static const PlaybackTarget *Select(const Context &c,const ActorSettings &s,void *controlled) {
  if(c.blocked||!c.playback||!s.mmdEnabled||!Valid(s))return nullptr;
  if(!c.squad)return c.targets[0].actor?&c.targets[0]:nullptr;
  if(s.member>=0)return c.targets[s.member].actor?&c.targets[s.member]:nullptr;
  for(const auto &target:c.targets)if(target.actor&&target.actor==controlled)return &target;
  return nullptr;
}
} // namespace first_person
