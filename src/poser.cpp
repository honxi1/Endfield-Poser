// Endfield Poser 插件壳。
// 依赖: core/base.h, core/il2cpp_api.h, core/gui_overlay.h, config.h
// 负责：DLL 入口、Applepie 插件协议导出、IL2CPP 解析与 GUI 线程启动。
// 后续阶段的冻结/角色捕获/相机等通过 GameFrameTick() 接入（见 Task 2.1+）。

#include <cstdint>

#include "core/build_features.h"
#include "core/base.h"
#include "core/il2cpp_api.h"
#ifdef POSER_APPLEPIE
#include <applepie_endfield_adapters.h>
#endif
#include "core/runtime_bootstrap.h"
#include "core/runtime_shutdown.h"
#include "core/gui_overlay.h"
#include "core/game_hooks.h"
#include "game/skeleton.h"
#include "game/accessory.h"
#include "game/freeze.h"
#include "game/char_state.h"
#include "game/morph.h"
#include "game/smc_morph.h"
#include "editor/selection.h"
#include "editor/rig_gizmo.h"
#include "editor/panel_bones.h"
#include "editor/ik_control.h"
static void PrepareCharacterHandoff(void *nextEntity=nullptr);
static void RebuildCapturedCharacter();
#include "game/roster.h"
#include "editor/panel_library.h"
#include "editor/panel_morph.h"
#include "editor/panel_mmd.h"
#include "editor/panel_mmd_squad.h"
#include "editor/panel_mmd_motion_calibration.h"
#include "editor/panel_agreement.h"
#include "game/secondary_body_runtime.h"
#include "config.h"
#include "game/cloth_init.h"
#include "game/jelly_party.h"
// 角色列表换编辑目标时，把该角色真正的 Entity 找回来（按 animator 反查当前小队）。
// 布料增强要求 host 是 Beyond.Gameplay.Core.Entity；只有 Animator 时衣物准备会直接
// 失败，而失败会把 MMD 播放时钟永久按住（表现就是"动作卡在第一帧"）。
static void *RosterFindEntityForAnimator(void *animator) {
  if (!animator)
    return nullptr;
  const auto roster = poser_squad::Read();
  for (int n = 0; n < roster.count; ++n)
    if (roster.members[n].animator == animator && roster.members[n].entity) {
      Log("[ROSTER] edit target entity resolved from squad slot %d", n + 1);
      return roster.members[n].entity;
    }
  Log("[ROSTER] edit target is not in the current squad; cloth enhancement unavailable");
  return nullptr;
}


#include "game/frame_limit.h"
#include "game/clean_view.h"
#include "editor/panel_capture.h"
#include "editor/panel_recording.h"

// 手动刷新骨骼（面板按钮 / WebUI /api/refresh 共用）
// 面板里的「打开日志」：弹资源管理器并选中 poser_log.txt —— 让非技术用户
// 一步就能把日志拖给作者（路径：<游戏目录>\plugin\poser_log.txt）
static void OpenLogInExplorer() {
  char path[MAX_PATH] = {};
  HMODULE m = GetModuleHandleA("poser.dll");
  if (!m || !GetModuleFileNameA(m, path, MAX_PATH))
    return;
  char *slash = strrchr(path, '\\');
  if (!slash)
    return;
  *slash = 0; // ...\plugin
  char cmd[MAX_PATH + 64] = {};
  snprintf(cmd, sizeof(cmd), "explorer.exe /select,\"%s\\poser_log.txt\"", path);
  Log("[POSER] open log folder: %s", path);
  WinExec(cmd, SW_SHOWNORMAL);
}

static void RefreshCharacterBones();
static std::atomic<bool> g_gameSideReady{false};
static void RequestToolClose();
static void ToolCloseMaintenance();

#include "game/blender_bridge.h"
static void DrawBlenderSquadControls() {
  ImGui::TextWrapped("%s",poser_blender::status.c_str());
  ImGui::TextWrapped(u8"在 Blender 选择“小队（最多 4 人）”并连接；参与成员由本面板勾选，共用时间轴与镜头。每人动作、表情与修正层独立。");
  if(g_blenderEditing&&ImGui::Button(u8"断开 Blender 并恢复全队"))poser_blender::localCommand=3;
  ImGui::TextWrapped(u8"导出后，在“队员与动作 → 选择动作”分别加载各角色的 .epmotion；文件已包含站位，加载时将该位置的额外偏移归零。可混合使用 VMD 与 Blender 动作。");
  ImGui::BeginDisabled(poser_blender::loading||g_mmd.loading||g_mmd.session.active||MmdSquadBusy());
  if(ImGui::Button(u8"加载 Blender 镜头"))poser_blender::OpenEditedMotion(true);
  ImGui::EndDisabled();
  if(g_mmd.editedCamera)ImGui::TextWrapped("%s",g_mmd.editedCameraFile.c_str());
}
static void DrawBlenderControls() {
  ImGui::TextWrapped("%s",poser_blender::status.c_str());
  ImGui::TextWrapped(u8"在 Blender 的 Endfield 页签连接编辑。动作和镜头分别导出、分别加载，共用下方播放控制。");
  if(g_blenderEditing&&ImGui::Button(u8"断开 Blender 并恢复"))poser_blender::localCommand=3;
  ImGui::BeginDisabled(poser_blender::loading||g_mmd.loading||g_mmd.session.active||MmdSquadBusy());
  if(ImGui::Button(u8"加载 Blender 动作 / 表情"))poser_blender::OpenEditedMotion(false);
  ImGui::SameLine();if(ImGui::Button(u8"加载 Blender 镜头"))poser_blender::OpenEditedMotion(true);
  if(g_mmd.editedBody&&ImGui::Button(u8"移除 Blender 动作")) {
    g_mmd.editedBody.reset();g_mmd.editedBodyFile.clear();MmdUpdateDuration();
  }
  ImGui::EndDisabled();
  if(g_mmd.editedBody)ImGui::TextWrapped(u8"骨架：%s",g_mmd.editedBodyFile.c_str());
  if(g_mmd.editedCamera)ImGui::TextWrapped(u8"镜头：%s",g_mmd.editedCameraFile.c_str());
}
static std::atomic<bool> g_actorRestoreRequested{false};
// Abandoned file imports remain owned until ready; destroying an async future
// can join its worker, so never destroy a pending one on the game callback.
struct RetiredImports {
  std::vector<std::future<MmdLoadResult>> motion;
  std::vector<std::future<MmdFaceLibraryResult>> face;
};
static RetiredImports &g_retiredImports=*new RetiredImports;
static void CollectRetiredImports() {
  auto collect=[](auto &futures) {
    futures.erase(std::remove_if(futures.begin(),futures.end(),[](auto &future) {
      return !future.valid()||future.wait_for(std::chrono::seconds(0))==std::future_status::ready;
    }),futures.end());
  };
  collect(g_retiredImports.motion);collect(g_retiredImports.face);
}

#include "game/pose_service.h"
#include "core/web_server.h"

// ---- Applepie 插件协议（与 {EIEM}/src/applepie_mgr.h 一致）----
#define APPLEPIE_PLUGIN_API_VERSION 1
#ifdef APPLEPIE_PLUGIN_IMPL
  #define APPLEPIE_PLUGIN_EXPORT extern "C" __declspec(dllexport)
#else
  #define APPLEPIE_PLUGIN_EXPORT extern "C" __declspec(dllimport)
#endif

#ifndef POSER_APPLEPIE
struct AP_PluginInfo {
  int apiVersion;
  const char *id;
  const char *displayName;
  const char *description;
  const char *configFile;
  bool supportsHotDisable;
};
struct AP_HotkeyInfo {
  const char *name;
  const char *configKey;
  int currentVK;
};

static AP_PluginInfo g_info = {
    APPLEPIE_PLUGIN_API_VERSION, "poser", "Endfield Poser",
    "Game photography posing tool (FK/IK + morph keys + camera)",
    "plugin\\poser_config.txt", true};

APPLEPIE_PLUGIN_EXPORT AP_PluginInfo *AP_GetPluginInfo() { return &g_info; }
#endif
#ifndef POSER_DESKTOP_ONLY
// Optional camera bridge. The VR module discovers these exports dynamically;
// the ordinary experimental build does not load any VR runtime by itself.
APPLEPIE_PLUGIN_EXPORT uint32_t EP_VR_GetBridgeVersion() { return 1; }
APPLEPIE_PLUGIN_EXPORT uint64_t EP_VR_GetRecenterRequestV1() {
  return mmd_camera::vrRecenterRequest.load();
}
APPLEPIE_PLUGIN_EXPORT void EP_VR_SetSessionActiveV1(bool active) {
  if(active && !RuntimeClosing() && g_editorEnabled.load() && g_gameSideReady.load())
    mmd_camera::vrSession.heartbeat(GetTickCount64());
  else mmd_camera::vrSession.stop();
}
APPLEPIE_PLUGIN_EXPORT bool EP_VR_PrepareCameraV1(void *camera,int32_t unityFrame) {
  if(!g_editorEnabled.load() || !g_gameSideReady.load())return false;
  return mmd_camera::PrepareVrCamera(camera,unityFrame);
}
#endif
static std::mutex g_pluginLifecycleMutex;
#ifdef POSER_APPLEPIE
static std::atomic<bool> g_pluginEnabled{false};
#else
static std::atomic<bool> g_pluginEnabled{true};
#endif
static bool g_pluginInitialized = false;
#ifndef POSER_APPLEPIE
APPLEPIE_PLUGIN_EXPORT bool AP_PluginEnable() {
  std::lock_guard<std::mutex> lock(g_pluginLifecycleMutex);
  if (RuntimeClosing() || poser_close::Closing()) return false;
  g_pluginEnabled = true;g_editorEnabled.store(true);
  // Match APH re-enable. Imports stay cancelled until the editor is live again.
  s_mmdClosing.store(false);
  poser_blender::closing.store(false);
  if (g_pluginInitialized) StartGuiThread();
  return true;
}
APPLEPIE_PLUGIN_EXPORT bool AP_PluginDisable() {
  std::lock_guard<std::mutex> lock(g_pluginLifecycleMutex);
  g_pluginEnabled = false;g_editorEnabled.store(false);
  if (g_pluginInitialized) StopGuiThread();
  return true;
}
APPLEPIE_PLUGIN_EXPORT bool AP_ReloadConfig() {
  std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
  if(poser_close::Closing())return false;
  const bool ok=LoadPoserConfig();g_ikFeatureEnabled=g_ikEnabled;return ok;
}
APPLEPIE_PLUGIN_EXPORT int AP_GetHotkeys(AP_HotkeyInfo *out, int max) {
  if(poser_close::Closing())return 0;
  // 向管理器声明的热键：管理器面板会列出它们，并按其 configKey 写回 poser_config.txt
  // （改完由管理器调用 AP_ReloadConfig 生效）。
  // 截图热键不声明：插件内没有实现（截图走 tools/screenshot.ps1），
  // 免得管理器里出现一个按了没反应的键；实现好了再加回来。
  const int n = 7;
  if (max < n) return n;
  out[0] = {"Toggle Poser GUI", "gui_toggle_key", g_guiToggleVK};
  out[1] = {"Freeze / Unfreeze", "freeze_key", g_freezeVK};
  const char *labels[] = {"MMD Play", "MMD Pause", "MMD Stop", "MMD Reset"};
  for(int i=0;i<4;++i) out[2+i]={labels[i],k_mmdHotkeyKeys[i],g_mmdHotkeyVK[i]};
  out[6]={"Hide / Restore Game UI","clean_view_key",g_cleanViewVK};
  return n;
}
APPLEPIE_PLUGIN_EXPORT void AP_SetLanguage(const char *) {}
#endif

// ---- 光标状态：只读游戏状态（游戏自带 Alt 呼出光标），不再强行改写 ----

static int CursorLockState() {
  if (!g_cursor_get_lockState)
    return 0;
  __try {
    void *boxed = Invoke(g_cursor_get_lockState, nullptr);
    return boxed ? *(int *)((char *)boxed + 16) : 0;
  } __except (1) {
    return 0;
  }
}

static bool CursorVisible() {
  if (!g_cursor_get_visible)
    return true;
  __try {
    void *boxed = Invoke(g_cursor_get_visible, nullptr);
    return boxed ? *(bool *)((char *)boxed + 16) : true;
  } __except (1) {
    return true;
  }
}

// ---- 每帧更新（阶段 2+：冻结维持、骨骼列表维护、IK 写回、相机）----
static void PrepareCharacterHandoff(void *nextEntity) {
  if(poser_close::Closing())return;
  // A selection can precede its Animator capture. The first handoff already
  // saved and released this actor; do not retire the cleared cache twice.
  if (g_charAnimator && g_curCharKey.empty() && s_humanBoneCount == 0) return;
  // Called before replacing any current actor handle, including delayed
  // captures. Save cached values; never query the outgoing skeleton for them.
  void *oldAnimator = g_charAnimator;
  bool oldAlive = CharAnimatorAlive();
  interaction_pose_service::ReleaseNow("actor_changed");
  IkSaveActorState();
  if(first_person::settings.enabled) {
    if(!first_person::settings.pinTarget) {first_person::settings.pinTarget=true;first_person::RequestTarget();}
    first_person::TickBinding();
  }
  MmdRememberEditorFace();
  const bool retainedRig=external_hands::OnCharacterChanging();
  const bool retainedDance=oldAlive&&MmdRetainForEditorChange();
  MmdCharacterChanging(nextEntity);
  SaveCharStateOnSwitch();
  if (retainedDance||retainedRig) {
    g_frozen=false;
  } else if (g_preserveGripOnHandoff && g_frozen) {
    // The old actor remains posed through its retained writer grip. Physics and
    // facial automation return to the game before their per-target caches move.
    if (g_freezeAccessories && oldAlive) SetAllPhysicsEnabled(true);
    g_frozen = false;
  } else UnfreezeCharacter();
  if (!g_preserveGripOnHandoff&&!retainedDance&&!retainedRig) ReleaseGripFor(oldAnimator);
  ResetFreezeWriters();
  ResetSMCState(oldAlive);
  g_curCharKey.clear();
  s_humanBoneCount = 0;
  s_allBones.clear();
  s_accessoryBones.clear();
  s_accessoryChains.clear();
  s_blendShapes.clear();
  s_restCaptured = false;
  ++s_bonesRev;
  SelectTransform(nullptr, nullptr);
  Log("[CHAR] outgoing actor released: %p", oldAnimator);
}
static void RebuildCapturedCharacter() {
  if (CharacterSwitchInProgress() || g_captureEntity != g_mainCharEntity) return;
  interaction_pose_service::ReleaseNow("actor_changed");
  const bool changed = g_charChanged;
  g_curCharKey=CurrentCharKey();
  MmdSelectActor();
  g_charChanged = false;
  s_restCaptured = false;
  if(!s_mmdEditorContext) {g_mmd.profileRevision = -1;g_mmd.profileAnimator = nullptr;}
  SelectTransform(nullptr, nullptr);
  RebuildAllBones();
  RebuildHumanBones();
  RebuildAccessories();
  RebuildBlendShapes();
  ResetSMCState();
  if (s_humanBoneCount > 0) {
    CaptureRestPose();
    IkOnCharacterChanged();
    if (changed)
      RestoreCharStateOnSwitch();
    external_hands::OnRigRebuilt();
    MmdRestoreEditorFace();
    if(!g_mmd.session.active)g_mmd.status = u8"角色骨架已就绪，可校准或播放已导入的动作";
    if(!g_mmd.profile.valid())g_mmd.calibrationStatus = u8"当前角色待校准；播放时优先读取该角色保存的校准";
  }
}
static void UpdateOverlayCursor() {
    // 光标完全交给游戏自己管：按 Alt 显示光标是游戏自带行为，插件不改它的
    // lockState/visible（强行改写会和系统按线程计数的 ShowCursor 状态打架，
    // 表现为"光标没了"）。我们只读取状态：lockState==None 视为光标可用，
    // 面板/关节才吃鼠标。
    {
      int lockNow = CursorLockState();
      bool visNow = CursorVisible();
      // 系统光标被游戏隐藏时补一个软光标（Windows 的显示计数按线程算，指针压在
      // 游戏窗口上时可能画不出来）；游戏自己显示了就不重复画。
      bool osShown = false;
      __try {
        CURSORINFO ci;
        ci.cbSize = sizeof(ci);
        osShown = GetCursorInfo(&ci) && (ci.flags & CURSOR_SHOWING) != 0;
      } __except (1) {
      }
      // Confined keeps a visible cursor inside the client area but still
      // allows precise pointing. Locked (1) stays with the game.
      g_cursorFreeNow = lockNow == 0 || (lockNow == 2 && (visNow || osShown));
      ImGui::GetIO().MouseDrawCursor = g_cursorFreeNow && !osShown;
    }
}
static void PublishFirstPersonContext() {
  first_person::Context context;
  context.blocked=g_blenderEditing||g_mmd.preview;
  auto target=[](void *actor,const std::vector<AllBone> &bones,const mmd::RetargetProfile &profile,
      const std::shared_ptr<GripReferences> &refs) {
    first_person::PlaybackTarget out;out.actor=actor;out.references=refs;
    int index=profile.roles[Head];
    if(index>=0&&index<int(bones.size())) {
      out.head=bones[index].transform;out.oriented=first_person::HeadBasis(profile,out.headToView);
    } else if(actor==g_charAnimator) {
      for(int n=0;n<s_humanBoneCount;++n)if(s_humanBones[n].humanBone==Head){out.head=s_humanBones[n].transform;break;}
    }
    return out;
  };
  if(g_squad.active) {
    context.playback=context.squad=true;context.owner=g_squad.cameraOwner;context.session=g_squad.cameraSession;
    for(int i=0;i<4;++i)if(g_squad.actors[i]) {
      const auto &a=*g_squad.actors[i];context.targets[i]=target(a.member.animator,a.bones,a.profile,a.saved.references);
    }
  } else if(!context.blocked) {
    const auto settings=first_person::Snapshot();
    auto &player=settings.target?MmdPlayerForActor(settings.target->actor):g_mmd;
    const auto &session=player.session;
    if(session.active) {
      const auto &bones=session.animator==g_charAnimator?s_allBones:
          (player.context?player.context->bones:s_allBones);
      context.playback=true;context.owner=session.animator;context.session=session.cameraSession;
      context.targets[0]=target(session.animator,bones,player.profile,session.references);
    }
  }
  first_person::PublishContext(context);
}
static void GameFrameTickBody() {
  static std::atomic<uintptr_t> lastException{0};
  if(poser_close::Closing())return;
  // Restore the head before sampling a first-person skeleton.
  if(first_person::headHolding.load()&&(!ClothOnMainThread()||!mmd_camera::RestoreFirstHead(false)))return;
  MmdVisibilityDrain();
  if (!poser_agreement::Allowed()||!g_gameSideReady.load()) {
    TakeHotkeyFreeze();
    InterlockedExchange(&g_mmdHotkeyRequests, 0);
    return;
  }
  __try {
    if (CharacterSwitchInProgress()) return;
    PruneCharStates();
    ConsumeCapturedCharacter();
    RosterService();
    if (g_charChanged)
      RebuildCapturedCharacter();
    if(poser_recording::busy) {
      const bool freeze=TakeHotkeyFreeze();const LONG keys=InterlockedExchange(&g_mmdHotkeyRequests,0);
      if(freeze||keys)poser_recording::Cancel();
      MaintainFreeze();
      return;
    }
    // 角色捕获自愈：SetMainCharacter hook 漏触发/时机错过时，
    // 周期性从 PlayerController 补捞当前角色（每 250ms 一次）。
    // 骨骼数为 0 也要补捞：角色切换/场景变化后 g_charAnimator 可能残留
    // 失效指针（非空），此时重建出来是 0 根骨，必须强制重新捕获。
    static ULONGLONG s_nextCapture = 0;
    // 周期确认当前 Animator 还活着：场景切换/换实例后旧对象会被 Destroy，
    // 此时指针非空但已失效，骨骼列表里全是死变换 —— 画面就是"骨架钉在原地"。
    // 侦测到就丢掉捕获，交给下面的补捞逻辑重新抓当前角色。
    static ULONGLONG s_nextAliveCheck = 0;
    static int s_deadStrikes = 0;
    if (GetTickCount64() >= s_nextAliveCheck) {
      s_nextAliveCheck = GetTickCount64() + 1000;
      bool animatorDead = g_charAnimator && !CharAnimatorAlive();
      bool bonesDead = !animatorDead && !CachedBonesAlive();
      if (animatorDead || bonesDead) {
        // 连续两次（约 2 秒）都判死才动手，避免场景加载瞬间的误判
        if (++s_deadStrikes >= 2) {
          s_deadStrikes = 0;
          Log("[POSER] capture invalid (%s) -> unfreeze + drop capture",
              animatorDead ? "animator destroyed" : "bone transforms destroyed");
          // 关键：**先解冻**。否则冻结时关掉的 Animator/IK/物理不会被还原，
          // 游戏侧的角色会一直僵在原地（而插件又已经抓不到它，无法自救）。
          PrepareCharacterHandoff();
          ReleaseAllGrips(); // 死实例的冻结 grip 也一起清掉，避免每帧去写死对象
          g_charAnimator = nullptr;
          g_mainCharEntity = nullptr;
          g_charAnimComp = nullptr;
          g_charChanged = false; // 死实例不需要保存状态，也别触发重建双消费
          s_humanBoneCount = 0;
          s_allBones.clear();
          ++s_bonesRev; // Invalidate dependent caches even without a new root.
          s_restCaptured = false;
          SelectTransform(nullptr, nullptr);
          s_nextCapture = 0;
        }
      } else {
        s_deadStrikes = 0;
      }
    }
    // Poll even when the previous actor is alive: a missed hook must not leave
    // us editing a background character. Retry delayed Animator construction.
    ULONGLONG captureNow = GetTickCount64();
    if (captureNow >= s_nextCapture) {
      s_nextCapture = captureNow + 250;
      TryCaptureFromPlayerController();
      if (!g_charChanged && s_humanBoneCount == 0 && CharAnimatorAlive())
        g_charChanged = true;
    }
    if (g_charChanged)
      RebuildCapturedCharacter();
    // 冻结热键（默认 P）：面板按钮万一点不到时的可靠通道（隐藏面板时也生效）。
    // 边沿检测在 HotkeyPollThread 里做——直接用 GetAsyncKeyState 的 bit0 会被
    // 游戏/XXMI 的同键轮询抢掉锁存位（"有时有用有时没用"的根因）。
    if (TakeHotkeyFreeze()) {
      Log("[CTRL] freeze hotkey -> toggle freeze");
      if (MmdOwnsCurrentActor() || g_mmd.preview) { MmdStop(); UnfreezeCharacter(); RestoreBlendShapes(); return; }
      if (g_frozen) {
        UnfreezeCharacter();
        RestoreBlendShapes();
      } else {
        FreezeCharacter();
      }
    }
    // 冻结态维持：每帧强制关闭 Animator/动画组件/IK 组件（游戏会重新启用）
    MaintainFreeze();
    external_hands::Tick(); // 外部手部姿态（实验）：摄像头端发来的手指数据在这里写回
    LONG mmdKeys = InterlockedExchange(&g_mmdHotkeyRequests, 0);
    if(mmdKeys)Log("[INPUT] MMD hotkey mask=%ld target=%s preview=%d",mmdKeys,
      g_mmdSquadBridge.hotkeyTarget&&g_mmdSquadBridge.hotkeyTarget()?"squad":"single",g_mmd.preview);
    if (mmdKeys & (1 << 2)) MmdPlaybackCommand(2);
    else if (mmdKeys & (1 << 3)) MmdPlaybackCommand(3);
    else if (mmdKeys & (1 << 1)) MmdPlaybackCommand(1);
    else if (mmdKeys & 1) MmdPlaybackCommand(0);
    poser_blender::Service();
    // Advance a live local body at the same point as single playback, after
    // actor handoff, manual unfreeze, writer suppression and playback hotkeys.
    // Stay outside retained MMD contexts, which may refer to an older rig.
    if(interaction_pose_service::s_binding.local)
      interaction_pose_service::Tick(g_pluginEnabled && !poser_close::Closing());
    MmdTick();
    poser_jelly::Tick();
    first_person::TickBinding();
    PublishFirstPersonContext();
  } __except (LogNativeException("GameFrameTick", GetExceptionInformation(), lastException)) {}
}

// 手动刷新：重跑角色骨骼/从骨/形态键重建链（某些场景无法切换角色时用）
static void RefreshCharacterBones() {
  MmdStop();
  ConsumeCapturedCharacter();
  TryCaptureFromPlayerController();
  RebuildCapturedCharacter();
  Log("[POSER] Manual bone refresh: human=%d", s_humanBoneCount);
}

// ---- 主面板：控制（冻结）+ 姿态编辑（Task 3.1）----
static bool FirstPersonView() {return first_person::active.load()||first_person::desired.load();}
#include "editor/panel_workspace.h"
#include "adapter_endfield/interaction_overlay.h"
#include "adapter_endfield/vr_pose_service.h"
#include "adapter_endfield/desktop_pose_service.h"

static void DrawPoserGuiBody() {
  const bool grabMode=interaction_overlay::Ready();
  ImGuizmo::BeginFrame(); // ImGuizmo 每帧初始化（draw list / 内部窗口），否则轮盘不绘制
  __try {
    const bool localGrab=grabMode && interaction_pose_service::LocalActor();
    const auto *frame=localGrab?interaction_pose_service::CurrentView():nullptr;
    const bool hideForContact=interaction_pose_service::EngineActive() &&
        (interaction_overlay::grip.index>=0 || ImGui::IsMouseDown(0));
    const bool rigCamera=!first_person::active.load() && (!localGrab || frame) &&
                         DrawSkeletonOverlay(!grabMode,frame,interaction_pose_service::ShowSkeleton() && !hideForContact);
    if(grabMode)interaction_overlay::Draw(rigCamera,frame);
  } __except (1) {
    Log("[POSER] DrawSkeletonOverlay exception code=0x%X", GetExceptionCode());
  }
  __try {
    if(!grabMode && !first_person::active.load())HandleRigClick();
  } __except (1) {
    Log("[POSER] HandleRigClick exception code=0x%X", GetExceptionCode());
  }
  __try {
    if (!grabMode && !FirstPersonView() && !MmdOwnsCurrentActor() && !interaction_pose_service::LocalActor()) {
      IkSolveAll();
      DrawIkControllers();
    }
  } __except (1) {
    Log("[POSER] IK controllers exception code=0x%X", GetExceptionCode());
  }
  if (DrawPoserWorkspace()) {
    RequestToolClose();
    return;
  }
  if (g_fullBones && s_allBones.empty()) RebuildAllBones();
  if (!g_fullBones && FindTransformIndex(g_selectedTransform) < 0)
    SelectTransform(nullptr, nullptr);

  // 旋转盘：全屏无交互窗口内绘制，避免被小窗口裁剪
  {
    ImGuiIO &io = ImGui::GetIO();
    ImGui::SetNextWindowPos(ImVec2(0, 0));
    ImGui::SetNextWindowSize(io.DisplaySize);
    ImGui::SetNextWindowBgAlpha(0.0f);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
    if (ImGui::Begin(u8"##rig_gizmo_layer", nullptr,
                     ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoMove |
                         ImGuiWindowFlags_NoSavedSettings |
                         ImGuiWindowFlags_NoInputs)) {
      __try {
        if (!grabMode && !FirstPersonView() && !MmdOwnsCurrentActor()) DrawBoneRotationGizmo();
      } __except (1) {
        Log("[POSER] DrawBoneRotationGizmo exception code=0x%X",
            GetExceptionCode());
      }
      __try {
        if (!grabMode && !FirstPersonView() && !MmdOwnsCurrentActor()) DrawIkGizmo(); // 控制器目标点的平移手柄
      } __except (1) {
        Log("[POSER] DrawIkGizmo exception code=0x%X", GetExceptionCode());
      }
    }
    ImGui::End();
    ImGui::PopStyleVar();
  }

  if (g_showLibrary) {
    poser_ui::NextPanel(u8"姿态库", {445, 430}, {}, {340, 120}, g_resetPanelLayoutFrames > 0);
    if (ImGui::Begin(u8"姿态库", &g_showLibrary, ImGuiWindowFlags_NoCollapse |
                    ImGuiWindowFlags_AlwaysAutoResize | (g_pinPanels ? ImGuiWindowFlags_NoMove : 0)))
      DrawLibraryPanel();
    ImGui::End();
  }

  if (g_showMorph) {
    constexpr auto title = u8"表情###形态键";
    poser_ui::NextPanel(title, {810, 10}, {360, 520}, {300, 240}, g_resetPanelLayoutFrames > 0);
    if (ImGui::Begin(title, &g_showMorph, ImGuiWindowFlags_NoCollapse |
                    (g_pinPanels ? ImGuiWindowFlags_NoMove : 0)))
      DrawMorphPanel();
    ImGui::End();
  }

  DrawBoneTreePanel(MmdOwnsCurrentActor(), MmdOwnsPose());
  DrawMmdPanel();
  DrawRosterPanel();
  DrawMmdSquadPanel();
  DrawMmdMotionIssuesPanel();
  DrawMmdMotionCalibrationPanel();
  if (g_resetPanelLayoutFrames > 0) --g_resetPanelLayoutFrames;
}

void GameFrameTick() { std::lock_guard<std::recursive_mutex> lock(g_poseMutex); GameFrameTickBody(); }
static void DrawPoserGuiOnGameThread() {
  if(!g_editorEnabled.load())return;
  if(g_desktopHudUntil.load()>GetTickCount64() && !poser_close::Closing() &&
     poser_agreement::Allowed() && !poser_recording::busy) {
    std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
    desktop_pose_service::Draw();
  }
  if(companion::captionUntil.load()>GetTickCount64() && !poser_close::Closing() &&
      poser_agreement::Allowed() && !poser_recording::busy && interaction_overlay::Focused()) {
    std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
    if(interaction_pose_service::LocalActor())
      companion::Caption(*interaction_pose_service::s_binding.local->mind);
  }
  if(!g_overlayPanelsDraw) {
    g_inputHoverGizmo=false;g_inputDragging=false;
    std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
    if(!g_overlayHandlesOnly || poser_close::Closing() || !poser_agreement::Allowed() ||
        poser_recording::busy || !interaction_overlay::Ready() ||
        !interaction_overlay::Focused() || !interaction_overlay::AltHeld()) {
      TakeLeftClick();
      return;
    }
    RuntimeThreadScope runtime;
    if (!runtime.ready) return;
    UpdateOverlayCursor();
    interaction_overlay::Draw(false,interaction_pose_service::CurrentView());
    return;
  }
  std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
  if(poser_close::Closing()) {
    ImGui::Begin("Endfield Poser",nullptr,ImGuiWindowFlags_AlwaysAutoResize);
    ImGui::TextUnformatted(u8"正在关闭 Poser…");
    ImGui::TextWrapped(u8"正在恢复角色、镜头和衣物，请保持游戏运行。完成后面板自动关闭，重启游戏后重新加载。");
    ImGui::End();return;
  }
  SMCClearBindingPreview(); // A held preview button renews it during this draw.
  RuntimeThreadScope runtime;
  if (!runtime.ready) return;
  UpdateOverlayCursor();
  if (DrawUserAgreement()) {
    g_inputHoverGizmo = false;
    TakeLeftClick();
    return;
  }
  if(poser_recording::busy) {
    g_inputHoverGizmo=false;g_inputDragging=false;TakeLeftClick();
    DrawMmdRecordingProgress();return;
  }
  DrawPoserGuiBody();
}

static void DrawPoserGuiJob() {
  // Log the native stack before GameTasks transports the exception back to the
  // overlay thread. The rethrow alone only identifies the waiting thread.
  static std::atomic<uintptr_t> lastException{0};
  __try { DrawPoserGuiOnGameThread(); }
  __except ((LogNativeException("DrawPoserGui/game thread", GetExceptionInformation(), lastException),
             EXCEPTION_CONTINUE_SEARCH)) {}
}

void DrawPoserGui() {
  // Bootstrap agreement contains no game-object access and must work before
  // hooks are installed. Runtime panels transfer exclusive ImGui CPU ownership
  // to the game callback; the overlay thread waits before touching ImGui again.
  if(!g_gameSideReady.load()) {
    std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
    if(DrawUserAgreement())return;
    ImGui::Begin(u8"Endfield Poser");
    ImGui::TextUnformatted(u8"正在等待游戏功能就绪…");
    ImGui::End();return;
  }
  auto &tasks=poser::GameThreadTasks();
  auto job=tasks.submit(DrawPoserGuiJob);
  auto state=tasks.wait(job,std::chrono::milliseconds(100));
  if(state==poser::GameTasks::State::Failed)std::rethrow_exception(job->error);
  if(state!=poser::GameTasks::State::Completed) {
    g_inputHoverGizmo=false;g_inputDragging=false;
    if (!g_overlayPanelsDraw) return;
    ImGui::Begin(u8"Endfield Poser");
    ImGui::TextUnformatted(u8"正在等待游戏画面更新…");
    ImGui::End();
  }
}

static void ExtControlOnGameThread(int code) {
  if(!g_editorEnabled.load())return;
  std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
  if(poser_close::Closing())return;
  RuntimeThreadScope runtime;
  if (!runtime.ready) return;
  if (!poser_agreement::Allowed()) return;
  if(MmdOwnsCurrentActor() || g_mmd.preview) { if(code==1){MmdStop();UnfreezeCharacter();} return; }
  switch (code) {
  case 1:
    if (g_frozen) {
      UnfreezeCharacter();
      RestoreBlendShapes();
    } else {
      FreezeCharacter();
    }
    break;
  case 2:
    ApplyTPose();
    break;
  default:
    break;
  }
}

static void ExtControl(int code) {
  poser::GameThreadTasks().submit([code](){ExtControlOnGameThread(code);});
}

// GUI 线程请求收尾，恢复操作由已校验的游戏回调执行：
// 冻结状态下禁用插件/卸载时，把 Animator、IK、布料物理、形态键都还原回去，
// 否则头发布料会一直僵在冻结姿态。
static void RestoreGameActorsOnShutdown() {
  poser_jelly::Shutdown();
  poser_clean_view::Request(poser_clean_view::Visible);
  if(poser_close::Closing())return; // Already restored by the game-thread close flow.
  // During game shutdown its objects are being destroyed, not handed back to
  // gameplay. Avoid restoration, import joins or reattaching to a closing VM.
  if (RuntimeClosing()) {Log("[EXIT] editor stopped; skipped game-object restoration");return;}
  {
  std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
  RuntimeThreadScope runtime;
  if (!runtime.ready) return;
  mmd_camera::SetFixed(false);
  poser_capture::Cancel();
  first_person::Disable();
  interaction_pose_service::ReleaseNow("disabled");
  MmdStopAll();
  external_hands::Shutdown();
  s_mmdClosing.store(true);
  poser_blender::RequestShutdown();
  if(HWND dialog=s_mmdDialog.load()) PostMessageW(dialog,WM_CLOSE,0,0);
  for(auto &entry:s_mmdPlayers.all()) {
    auto &m=*entry.second;
    if(m.loading) {g_retiredImports.motion.push_back(std::move(m.loader));m.loading=false;}
    if(m.faceLibraryLoading) {g_retiredImports.face.push_back(std::move(m.faceLoader));m.faceLibraryLoading=false;}
  }
  if(g_squad.loading) {g_retiredImports.motion.push_back(std::move(g_squad.loader));g_squad.loading=false;}
  if(g_mmd.faceLibraryLoading) {g_retiredImports.face.push_back(std::move(g_mmd.faceLoader));g_mmd.faceLibraryLoading=false;}
  if (g_frozen) {
    Log("[POSER] shutdown: unfreeze + restore (frozen=%d)", (int)g_frozen);
    UnfreezeCharacter();
    RestoreBlendShapes();
  }
  ReleaseAllGrips(); // 后台还冻结着的角色也要把写者还回去
  SMCReleaseFreeze();
  g_actorRegistry.clear([](const std::string &key){g_charStates.erase(key);});
  g_curCharKey.clear();
  MmdClearActors();
  }
}
static void OnGuiShutdownRestore() {
  if(RuntimeClosing())return;
  g_actorRestoreRequested.store(true);
  // Let the normal game callback finish cloth restoration without holding the
  // pose lock or issuing Unity cloth commands from the overlay thread.
  const ULONGLONG deadline=GetTickCount64()+1000;
  while (GetTickCount64()<deadline) {
    { std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
      if (!g_actorRestoreRequested.load() && !ClothActorsRestoring() && !mmd_camera::restorePending.load() &&
          !mmd_camera::fixedHolding.load() && !first_person::headHolding.load() &&
          s_mmdVisibilityRetired.empty() && !mmd_visibility::CullingPending() &&
          !poser_clean_view::Pending() && poser_blush::actors.empty() && !poser_capture::busy) return; }
    Sleep(10);
  }
  Log("[CLOTH-RESTORE-PENDING] game callback has not completed shutdown restoration");
}

static void RequestToolClose() {
  if(!poser_close::state.request())return;
  interaction_local::StopAll();
  g_pluginEnabled=false;SignalWebServerQuit();g_hotkeyPollRun=0;
  poser_clean_view::Request(poser_clean_view::Visible);
  poser_capture::Cancel();
  InterlockedExchange(&g_mmdHotkeyRequests,0);TakeHotkeyFreeze();
  s_mmdClosing=true;poser_blender::closing=true;
  if(HWND dialog=s_mmdDialog.load())PostMessageW(dialog,WM_CLOSE,0,0);
  if(HWND dialog=poser_blender::fileDialog.load())PostMessageW(dialog,WM_CLOSE,0,0);
  Log("[TOOL-CLOSE] requested; game-thread restoration pending; restart-only=1");
}
static bool ToolAttachmentsRestored() {
  if(poser_capture::busy)return false;
  if(poser_clean_view::Pending())return false;
  if(mmd_music_mute::Pending()||poser_frame_limit::held||!poser_blush::actors.empty())return false;
  if(mmd_camera::restorePending.load()||mmd_camera::fixedHolding.load()||first_person::headHolding.load()||
      !s_mmdVisibilityRetired.empty()||mmd_visibility::CullingPending()||!g_frozenGrips.empty())return false;
  for(unsigned slot=0;slot<ClothActorCount;++slot) {
    if(!s_ClothActorRequest.TryAt(slot)&&!s_clothActors.TryAt(slot))continue;
    ClothActorScope scope(slot);
    if(ClothActorEngaged(slot)||ClothBonePending()||ClothBoneLeased()||
        ClothAttachmentPending()||ClothCalfPending())return false;
  }
  return true;
}
static DWORD WINAPI ToolCloseWorker(LPVOID) {
  // No joins on Unity/overlay callbacks or under g_poseMutex. Keep trampoline
  // storage and this DLL resident for callbacks already inside the original;
  // disabling hooks restores their entry bytes without freeing live code.
  HMODULE retained=nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS|GET_MODULE_HANDLE_EX_FLAG_PIN,
      reinterpret_cast<LPCWSTR>(&ToolCloseWorker),&retained);
  poser_blender::Shutdown();
  if(g_mmd.loading){g_mmd.loader.wait();g_mmd.loading=false;}
  if(g_squad.loading){g_squad.loader.wait();g_squad.loading=false;}
  if(g_mmd.faceLibraryLoading){g_mmd.faceLoader.wait();g_mmd.faceLibraryLoading=false;}
  StopGuiThread();
  for(HANDLE *handle:{&g_guiThreadHandle,&g_hotkeyThreadHandle}) {
    if(*handle){WaitForSingleObject(*handle,INFINITE);CloseHandle(*handle);*handle=nullptr;}
  }
  if(!RuntimeClosing())BeginRuntimeQuit("user-tool-close");
  while(g_runtimeAdmission.active())Sleep(10);
#ifdef POSER_APPLEPIE
  const auto result=poser_aph::client.Disable();
  const bool submitted=result>=0;
#else
  const auto result=MH_DisableHook(MH_ALL_HOOKS);
  const bool submitted=result==MH_OK||result==MH_ERROR_NOT_INITIALIZED;
#endif
  if(submitted) {
    poser_close::state.phase=poser_close::Phase::Closed;
    Log("[TOOL-CLOSE] complete; actors-restored=1 services-stopped=1 hooks-disabled=1 restart-only=1");
  } else Log("[TOOL-CLOSE] hook detach failed=%d; services stopped, module retained",result);
  return 0;
}
static void ToolCloseMaintenance() {
  if(!poser_close::Closing()||!ClothOnMainThread()||RuntimeClosing())return;
  if(poser_close::state.beginRestore()) {
    interaction_pose_service::ReleaseNow("disabled");
    poser_blender::End();mmd_camera::SetFixed(false);first_person::Disable();MmdStopAll();
    poser_blender::restoreFixed=false;poser_blender::fixedReferences.reset();
    if(g_frozen)UnfreezeCharacter();
    RestoreBlendShapes();ReleaseAllGrips();SMCReleaseFreeze();ResetSMCState();
    FreeGripHandle(s_editorSMC.retainedCore);s_editorSMC.retainedCore=0;
    g_charStates.clear();
    for(unsigned slot=0;slot<ClothActorCount;++slot) {
      if(!s_ClothActorRequest.TryAt(slot)&&!s_clothActors.TryAt(slot))continue;
      ClothActorScope scope(slot);ClothRequestPlayback(false);ClothRelease("user-tool-close");
    }
    Log("[TOOL-CLOSE] restoring; original cloth/camera callbacks retained until ready");
  }
  if(poser_close::state.phase!=poser_close::Phase::Restoring)return;
  MmdVisibilityDrain();
  if(poser_close::state.beginDrain(ToolAttachmentsRestored())) {
    HANDLE worker=CreateThread(nullptr,0,ToolCloseWorker,nullptr,0,nullptr);
    if(worker)CloseHandle(worker);
    else {poser_close::state.phase=poser_close::Phase::Restoring;Log("[TOOL-CLOSE] worker creation failed; retry on next game frame");}
  }
}

// 姿态文件扩展：从骨 + 形态键（skeleton.h 通过钩子调用，避免底层反向包含）
static void PoseCaptureExtras(PoseDoc &doc) {
  CollectAccessoryPoseEntries(doc.accBones);
  for (const BlendShapeSlot &s : s_blendShapes) {
    PoseMorph pm;
    pm.name = s.name;
    pm.value = s.value;
    doc.morphs.push_back(pm);
  }
}

static void PoseApplyExtras(const PoseDoc &doc) {
  int accApplied = ApplyAccessoryPoseEntries(doc.accBones);
  int morphApplied = 0;
  for (const PoseMorph &pm : doc.morphs) {
    for (BlendShapeSlot &s : s_blendShapes) {
      if (strcmp(s.name, pm.name.c_str()) != 0)
        continue;
      SetBlendShapeWeight(s, pm.value);
      morphApplied++;
      break;
    }
  }
  if (!doc.accBones.empty() || !doc.morphs.empty())
    Log("[POSER] Applied pose extras: %d/%d accessory bones, %d/%d morphs",
        accApplied, (int)doc.accBones.size(), morphApplied,
        (int)doc.morphs.size());
}

// 控制文件通道：外部（Codex）往 plugin\poser_control.txt 写命令，每帧执行后清空。
// 命令：toggle / freeze / tpose / reset
static void ProcessControlFileBody() {
  // File polling itself must not keep a managed runtime thread registered.
  if (RuntimeClosing() || poser_close::Closing() || GetFileAttributesW(PoserFilePath(L"poser_control.txt").c_str())==INVALID_FILE_ATTRIBUTES) return;
  std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
  RuntimeThreadScope runtime;
  if (!runtime.ready) return;
  FILE *f = OpenPoserFile(L"poser_control.txt", L"r");
  if (!f)
    return;
  char line[32768];
  while (fgets(line, sizeof(line), f)) {
    if(poser_close::Closing())break;
    if(strlen(line)>=3 && memcmp(line,"\xef\xbb\xbf",3)==0)
      memmove(line,line+3,strlen(line+3)+1);
    char *e = line + strlen(line) - 1;
    while (e > line && (*e == '\n' || *e == '\r' || *e == ' '))
      *e-- = 0;
    if (!*line)
      continue;
    if(strcmp(line,"close_poser")==0){RequestToolClose();break;}
    if (!poser_agreement::Allowed() && strcmp(line, "toggle") != 0) {
      Log("[CTRL] command ignored: user agreement required");
      continue;
    }
    if (strncmp(line, "squad_load ", 11) == 0) {
      char *path=nullptr;int slot=int(strtol(line+11,&path,10));
      if(path&&*path==' '&&slot>=1&&slot<=4)MmdSquadLoad(slot-1,false,std::filesystem::u8path(path+1));
    } else if (strncmp(line,"squad_copy ",11)==0) {
      MmdSquadCopyToAll(atoi(line+11)-1);
    } else if (strncmp(line,"squad_seek ",11)==0) {
      MmdSquadSeek(atof(line+11)/30.);
    } else if (strcmp(line,"squad_play")==0) {
      g_squad.hotkeys=true;MmdSquadCommand(0);
    } else if (strcmp(line,"squad_pause")==0) {
      MmdSquadCommand(1);
    } else if (strcmp(line,"squad_stop")==0) {
      g_squad.hotkeys=true;MmdSquadCommand(2);
    } else if (strcmp(line,"squad_refresh")==0) {
      g_squad.refresh=true;g_squad.show=true;
    } else if (strcmp(line,"squad_line")==0) {
      for(int i=0;i<4;++i)g_squad.slots[i].offset={float(i)-1.5f,0,0};
    } else if (strncmp(line, "mmd_load ", 9) == 0) {
      MmdBeginLoad(0, std::filesystem::u8path(line + 9));
    } else if (strncmp(line, "mmd_append ", 11) == 0) {
      MmdBeginLoad(1, std::filesystem::u8path(line + 11));
    } else if (strncmp(line, "mmd_pmx ", 8) == 0) {
      MmdBeginLoad(2, std::filesystem::u8path(line + 8));
    } else if (strncmp(line, "mmd_rig_load ", 13) == 0) {
      MmdBeginLoad(3, std::filesystem::u8path(line + 13));
    } else if (strncmp(line, "mmd_rig_save ", 13) == 0) {
      MmdBeginLoad(4, std::filesystem::u8path(line + 13));
    } else if (strncmp(line, "mmd_music ", 10) == 0) {
      MmdBeginLoad(5, std::filesystem::u8path(line + 10));
    } else if (strcmp(line, "mmd_play") == 0) {
      MmdPlaybackCommand(0);
    } else if (strcmp(line, "mmd_pause") == 0) {
      MmdPlaybackCommand(1);
    } else if (strcmp(line, "mmd_stop") == 0) {
      MmdPlaybackCommand(2);
    } else if (strcmp(line, "mmd_reset") == 0) {
      MmdPlaybackCommand(3);
    } else if (strcmp(line, "mmd_calibrate_preview") == 0) {
      MmdBeginCalibration();
    } else if (strcmp(line, "mmd_calibrate_confirm") == 0) {
      MmdConfirmCalibration();
    } else if (strcmp(line, "mmd_calibrate_auto") == 0) {
      if (!g_mmd.session.active && !g_mmd.loading && !MmdSquadBusy()) {
        g_mmd.profileRevision = -1;
        MmdPrepareProfile();
      }
    } else if (strncmp(line, "mmd_seek ", 9) == 0) {
      if(MmdSquadBusy()) {MmdSquadSeek(atof(line+9)/30.);continue;}
      if(!g_mmd.session.active) MmdStart();
      if(MmdOwnsPose()) {MmdSeek(atof(line+9)/30.);MmdApplyFrame();}
    } else if (strcmp(line, "toggle") == 0) {
      g_guiVisible = !g_guiVisible;
      Log("[CTRL] file toggle -> %d", (int)g_guiVisible);
    } else if (strcmp(line, "freeze") == 0) {
      if(MmdOwnsCurrentActor() || g_mmd.preview) {MmdStop();UnfreezeCharacter();RestoreBlendShapes();continue;}
      if (g_frozen) {
        UnfreezeCharacter();
        RestoreBlendShapes();
      } else {
        FreezeCharacter();
      }
    } else if (strcmp(line, "tpose") == 0) {
      if(!MmdOwnsCurrentActor()) ApplyTPose();
    } else if (strcmp(line, "reset") == 0) {
      if(!MmdOwnsCurrentActor()) ApplyPoseSnapshot();
    } else if (strncmp(line, "select ", 7) == 0) {
      const char *boneName = line + 7;
      if (SelectBoneByName(boneName))
        Log("[CTRL] selected bone '%s' -> idx %d", boneName, g_selectedBone);
      else
        Log("[CTRL] bone not found: '%s'", boneName);
    } else if (strcmp(line, "bones") == 0) {
      Log("[CTRL] %d human bones:", s_humanBoneCount);
      for (int i = 0; i < s_humanBoneCount; i++)
        Log("[CTRL]   [%d] name='%s' human=%s", i, s_humanBones[i].name,
            HumanBoneName(s_humanBones[i].humanBone));
    } else {
      Log("[CTRL] unknown command: %s", line);
    }
  }
  fclose(f);
  _wremove(PoserFilePath(L"poser_control.txt").c_str());
}

static void ProcessControlFile() {
  try { ProcessControlFileBody(); }
  catch(const std::exception &e) { MmdStop();g_mmd.status=e.what();Log("[CTRL] command failed: %s",e.what()); }
}

static void SignalGameQuit() {
  // No pose mutex, thread joins or Unity calls on the shutdown notification.
  interaction_local::StopAll();
  poser::GameThreadTasks().close();
  g_guiRunning=false;g_hotkeyPollRun=0;SignalWebServerQuit();
  g_frameRunning.store(false);
  s_mmdClosing.store(true);
  if (HWND dialog=s_mmdDialog.load()) PostMessageW(dialog,WM_CLOSE,0,0);
}
static void FinalizeGameQuit() {
  std::unique_lock<std::recursive_mutex> lock(g_poseMutex,std::try_to_lock);
  if (!lock.owns_lock()) {Log("[EXIT] audio cleanup deferred; editor operation still finishing");return;}
  g_mmd.audio.close();
  Log("[EXIT] music stopped; runtime teardown may continue");
}

#ifdef POSER_APPLEPIE
namespace poser_aph {
using GameUpdate = applepie::endfield::GameAppUpdate<1020>;
static applepie::Subscription gameUpdateObserver;
static APH_Result APH_CALL OnGameUpdate(APH_Owner, const APH_SharedEvent* event, void*) {
  if (event->phase != APH_AFTER || event->payload_bytes != sizeof(APH_EfVoid) ||
      RuntimeClosing() || !CurrentRuntimeThread()) return APH_OK;
  const DWORD thread = GetCurrentThreadId();
  InterlockedCompareExchange(&g_gameLogicThreadId, LONG(thread), 0);
  if (DWORD(InterlockedCompareExchange(&g_gameLogicThreadId, 0, 0)) != thread) return APH_OK;
  if (g_gameSideReady.load()) {
    static bool reported = false;
    if (!reported) { reported = true; Log("[APH] verified GameApp.Update callback on game thread %lu", thread); }
    if (cancelling.load()) SampleGameRenderFrame(3);
  }
  return APH_OK;
}

static bool InstallGameUpdate() {
  size_t count = 0;
  auto assemblies = il2cpp_domain_get_assemblies(il2cpp_domain_get(), &count);
  auto klass = FindClass("Beyond", "GameApp", assemblies, count);
  auto method = klass ? FindMethod(klass, "Update", 0) : nullptr;
  uint32_t flags = 0;
  if (!method || !il2cpp_method_get_flags || !il2cpp_method_get_return_type ||
      !il2cpp_type_get_type || !il2cpp_method_get_param_count ||
      !static_cast<MInfo*>(method)->mp ||
      (il2cpp_method_get_flags(method, &flags) & 0x10) ||
      il2cpp_method_get_param_count(method) != 0 ||
      il2cpp_type_get_type(il2cpp_method_get_return_type(method)) != 1) return false;
  auto result = GameUpdate::Request(client, 1020,
      reinterpret_cast<GameUpdate::Function>(static_cast<MInfo*>(method)->mp));
  if (result >= 0) result = GameUpdate::Listen(gameUpdateObserver, OnGameUpdate, nullptr,
      APH_AFTER, APH_MODULE_OBSERVER);
  if (result >= 0) result = Await([] { return GameUpdate::Advance(); });
  if (result != APH_OK) Report("poser-bootstrap", "shared GameApp.Update", result);
  return result == APH_OK;
}
}
#endif

static DWORD WINAPI InitThread(LPVOID) {
  OpenLog(PoserFilePath(L"poser_log.txt").c_str());
  Log("[POSER] === Endfield Poser v%s attached (build %s %s) ===",
      POSER_VERSION, __DATE__, __TIME__);
  LogRuntimeModulePath("attached-host", nullptr);
  Log("[BUILD] %s", POSER_BUILD_FEATURES);
  LoadPoserConfig();
  // Camera ownership is explicit per actor; a global saved toggle cannot identify a target.
  g_ikFeatureEnabled = g_ikEnabled;
  poser_agreement::accepted.store(TermsAccepted());
  poser_gaze::LoadProfiles();
  poser_blush::Load();
#if POSER_ENABLE_XXMI_BRIDGE
  ModBridgeStartup();
#endif


  Log("[AGREEMENT] revision %d: %s", poser_agreement::kRevision,
      poser_agreement::Allowed() ? "already accepted" : "confirmation required");
  MmdSquadInstall();
  g_rosterCanSwitch=[](){return !g_blenderEditing&&!poser_recording::busy&&!poser_capture::busy;};
  first_person::calibrateHeading=MmdFirstPersonHeading;
  g_beforeCharacterChange = PrepareCharacterHandoff;
  g_beforeMmdCapture=[](){
    if(g_actorContext.motionOwner==poser::MotionOwner::interaction)
      interaction_pose_service::ReleaseNow("mmd_started");
    external_hands::SuspendCurrent();
  };
  g_afterMmdStop=external_hands::MmdStoppedCurrent;
  g_onFreezeReleased=[](){interaction_pose_service::OnUnfreeze();external_hands::SuspendCurrent();SMCReleaseFreeze();};
  g_canCancelFreezeCloth=[](){return !g_mmd.session.active||g_mmd.session.animator==g_charAnimator;};
  g_renderPoseFinish=SecondaryBodyRender;
  s_clothTurnMotionClock=MmdSimulationNow;
  g_beforeGameRender=poser_recording::RenderPose;
  g_vrBeforeRender=desktop_pose_service::Begin;
  g_vrAfterRender=desktop_pose_service::End;
  g_beforeFrameLock=poser_recording::FramePulse;
  g_afterGameRender=poser_recording::Rendered;
  // 注册外部控制回调：PostMessage 通道（绕过反作弊对合成输入的拦截）
  SetExtControl(ExtControl);
  SetExtPollFn(nullptr); // Control files are consumed by the game callback.
  SetGuiShutdownFn(OnGuiShutdownRestore);
  g_poseCaptureExtras = PoseCaptureExtras;
  g_poseApplyExtras = PoseApplyExtras;
#ifdef POSER_APPLEPIE
  const auto runtimeDeadline=GetTickCount64()+45000;
  HMODULE runtimeModule = WaitForRuntimeModule(35000);
#else
  HMODULE runtimeModule = WaitForRuntimeModule();
#endif
  if (!runtimeModule) return 0;
  Log("[POSER] Resolving IL2CPP...");
  if (!Resolve(runtimeModule)) {
    Log("[POSER] ERROR: GameAssembly.dll not found or exports missing");
    return 0;
  }
  g_runtimeQuitSignal=SignalGameQuit;
  g_runtimeQuitFinalize=FinalizeGameQuit;
#ifdef POSER_APPLEPIE
  if (!poser_aph::InstallSharedShutdown()) return 0;
#endif
#ifndef POSER_APPLEPIE
  auto hookStatus = MH_Initialize();
  if (hookStatus != MH_OK && hookStatus != MH_ERROR_ALREADY_INITIALIZED) {
    Log("[BOOT] MinHook initialization failed (%d)", hookStatus);
    return 0;
  }
#endif
#ifdef POSER_APPLEPIE
  const auto now=GetTickCount64();
  if (now>=runtimeDeadline || !WaitForRuntimeReady(DWORD(runtimeDeadline-now)) ||
      poser_aph::cancelling.load()) return 0;
#else
  if (!WaitForRuntimeReady()) return 0;
#endif
  RuntimeThreadScope runtime;
  if (!runtime.ready) {
    Log("[POSER] ERROR: cannot attach initialization thread");
    return 0;
  }
  Log("[POSER] IL2CPP resolved. Initializing game hooks.");
  InstallRuntimeShutdownHooks();
  if (RuntimeClosing()) return 0;
#ifdef POSER_APPLEPIE
  if (!poser_aph::InstallGameUpdate()) return 0;
#endif
  g_frameThreadAllowed=[]() {
    DWORD observed=DWORD(InterlockedCompareExchange(&g_gameLogicThreadId,0,0));
    DWORD windowThread=g_gameHwnd?GetWindowThreadProcessId(g_gameHwnd,nullptr):0;
    DWORD expected=observed?observed:windowThread;
    return expected && expected==GetCurrentThreadId();
  };
  InitGameHooks(); // Task 2.1：SetMainCharacter hook → 捕获 Animator/Entity
  g_characterFramePulse=[](){SampleGameRenderFrame(3);};
  mmd_camera::framePulse=[](){SampleGameRenderFrame(4);};
  mmd_camera::sampleClock=MmdSimulationNow;
  mmd_camera::needsCamera=[](){
    if(g_squad.active&&g_squad.gazeCamera)return true;
    for(auto &entry:s_mmdPlayers.all())if(entry.second->session.active&&entry.second->gazeCamera)return true;
    return poser_gaze::settings.mode==eye_gaze::Mode::Camera;
  };
  mmd_camera::afterCamera=[](void *camera) {
    mmd_visibility::AfterCamera(camera);
    SMCGazeCameraTick(camera);
    interaction_pose_service::AfterCamera(camera);
    if(poser_recording::busy)poser_recording::AfterCamera(camera);
    if(poser_capture::busy)poser_capture::AfterCamera(camera,g_charAnimator,GetCharRootTransform(),FrameNow(),
      g_pluginEnabled&&poser_agreement::Allowed()&&!poser_close::Closing());
  };
  InstallSMCFaceHooks(); // Task 4.2：SkeletalMorph 表情 hook（参照 EIEM smc_face.h）
  s_clothThreadId = []() -> DWORD {
    DWORD observed=g_frameGameThreadId.load();
    return observed?observed:(g_gameHwnd?GetWindowThreadProcessId(g_gameHwnd,nullptr):0);
  };
  s_clothHostEnabled=[](){return g_pluginEnabled.load();};
  s_clothHostIdle=[](){return g_actorContext.motionOwner!=poser::MotionOwner::interaction&&
      !MmdOwnsCurrentActor()&&!MmdSquadBusy()&&!g_mmd.preview;};
  ClothInitializeHost();
  g_gameMaintenance = []() {
#ifdef POSER_APPLEPIE
    poser_aph::PollGroups();
#endif
    CollectRetiredImports();
    if(g_actorRestoreRequested.exchange(false))RestoreGameActorsOnShutdown();
    poser::GameThreadTasks().drain();
    if(g_editorEnabled.load())ProcessControlFile();
    const bool allowed=g_pluginEnabled&&poser_agreement::Allowed()&&!poser_close::Closing();
    // Shutdown and recording can bypass GameFrameTickBody. Revoke the
    // local source here in those cases, but never step it twice per frame.
    if(!interaction_pose_service::s_binding.local) interaction_pose_service::Tick(allowed);
    else if(!allowed || !g_frameRunning.load() || poser_recording::busy)
      interaction_pose_service::ReleaseNow("disabled");
    interaction_overlay::Maintain();
    vr_pose_service::Maintain();
    desktop_pose_service::Maintain();
    g_grabOverlayAvailable.store(allowed && g_editorEnabled.load() && interaction_overlay::Ready());
    MmdPlaybackScope ownerScope;
    mmd_music_mute::Tick(FrameNow(),allowed&&!g_mmdOfflineRecording&&g_mmd.muteGameMusic&&
        g_mmd.musicEnabled&&g_mmd.musicVolume>0&&g_mmd.audio.running());
    poser_clean_view::Tick(FrameNow(),allowed);poser_recording::Tick(FrameNow(),allowed);
    poser_capture::Maintenance(FrameNow(),allowed);poser_frame_limit::Tick(FrameNow(),allowed);
    ClothServiceActors();poser_blush::enabled=g_pluginEnabled&&!poser_close::Closing();
    if(!poser_blush::enabled)poser_blush::RestoreAll();MmdVisibilityDrain();ToolCloseMaintenance();
  };
  SetPoseRequestHandler(HandlePoseRequest);
  const bool renderHooks = InstallFrameHook();
#ifdef POSER_APPLEPIE
  if (!renderHooks || poser_aph::cancelling.load()) return 0;
#endif
  mmd_camera::Initialize();
  g_gameSideReady.store(true);
  {
    std::lock_guard<std::mutex> lock(g_pluginLifecycleMutex);
    g_pluginInitialized = true;
#ifndef POSER_APPLEPIE
    StartWebServer(); // 独立 UI：localhost HTTP 服务器（浏览器打开控制窗口）
    Log("[POSER] Starting GUI thread.");
    if (g_pluginEnabled) StartGuiThread();
#endif
  }
  return 1;
}

#ifdef POSER_APPLEPIE
#include "core/applepie_lifecycle.h"
#endif

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    DisableThreadLibraryCalls(module);
#ifndef POSER_APPLEPIE
    HANDLE thread = CreateThread(nullptr, 0, InitThread, nullptr, 0, nullptr);
    if (thread) CloseHandle(thread);
#endif
  }
  return TRUE;
}
