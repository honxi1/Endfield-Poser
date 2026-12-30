#pragma once
#include "base.h"
#include "il2cpp_api.h"
#include "math/frame_cadence.h"
#include "game_tasks.h"
#include <atomic>
#include <chrono>
#include <cmath>
#include <optional>

void GameFrameTick();
static double FrameNow() {
  return std::chrono::duration<double>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}
static std::atomic<bool> g_frameRunning{false};
static std::atomic<double> g_lastRenderTick{-1e30};
static std::atomic<unsigned> g_frameBusy{0};
static std::atomic<DWORD> g_frameGameThreadId{0};
static void *g_frameCountMethod = nullptr;
static poser::FrameCadence g_frameCadence;
static poser::FrameCadence g_maintenanceCadence;
struct FrameDiagnostics {
  double hz = 0, maxGapMs = 0, maxCostMs = 0;
  bool gameDriven = false;
  int source = 0; // 0 unavailable, 1 camera, 2 SRP, 3 character, 4 manager, 5 VR render
  unsigned busy = 0;
};
static void (*g_renderPoseFinish)(int frame) = nullptr;
static bool (*g_frameThreadAllowed)() = nullptr;
static void (*g_gameMaintenance)() = nullptr; // main-thread release jobs, including while disabled
static void (*g_afterGameRender)(int frame) = nullptr;
static void (*g_beforeGameRender)(int frame) = nullptr;
static bool (*g_vrBeforeRender)(int frame) = nullptr;
static void (*g_vrAfterRender)() = nullptr;
// Main-thread, lock-independent clock latch. Must not touch editor-owned state.
static void (*g_beforeFrameLock)(int frame) = nullptr;
static std::atomic<bool> g_captureRenderActive{false};
static FrameDiagnostics g_frameDiagnostics; // protected by g_poseMutex
static bool RunFrameTick(bool fromGame, int frame = -1, int source = 1) {
  if (!fromGame || !g_frameThreadAllowed || !g_frameThreadAllowed()) return false;
  if (RuntimeClosing() || (!g_frameRunning.load() && !g_gameMaintenance))
    return false;
  double now = FrameNow();
  if (fromGame) {
    g_lastRenderTick.store(now);
    g_frameGameThreadId.store(GetCurrentThreadId());
  }
  // Never block Unity waiting for the editor or for worker IL2CPP invocations.
  std::unique_lock<std::recursive_mutex> lock(g_poseMutex, std::try_to_lock);
  if (!lock.owns_lock()) {
    if (fromGame)
      ++g_frameBusy;
    return false;
  }
  static thread_local bool nested = false;
  if (nested)
    return false;
  struct Guard {
    bool &v;
    Guard(bool &b) : v(b) { v = true; }
    ~Guard() { v = false; }
  } guard(nested);
  const bool maintenanceDue=fromGame && g_gameMaintenance &&
      (frame>=0 ? g_maintenanceCadence.gameDue(frame)
                : g_maintenanceCadence.fallbackDue(now,-1e30));
  const bool tickDue=g_frameRunning.load() &&
      (frame>=0 ? g_frameCadence.gameDue(frame) : now-g_frameCadence.lastStep>=1.0/120);
  if(!maintenanceDue && !tickDue)return false;
  RuntimeThreadScope runtime(false);
  if (!runtime.ready) return false;
  // Character, camera-manager and render callbacks can all arrive in one
  // frame. Deduplicate release/prefetch work too, including while disabled.
  if (maintenanceDue) {
    g_maintenanceCadence.stepped(now,frame);
    g_gameMaintenance();
  }
  if (!g_frameRunning.load()) return false;
  if (frame>=0 ? !g_frameCadence.gameDue(frame) : now-g_frameCadence.lastStep<1.0/120) return false;
  static double window = 0, gap = 0, cost = 0;
  static unsigned count = 0;
  if (std::isfinite(g_frameCadence.lastStep))
    gap = (std::max)(gap, (now - g_frameCadence.lastStep) * 1000);
  g_frameCadence.stepped(now,frame);
  GameFrameTick();
  cost = (std::max)(cost, (FrameNow() - now) * 1000);
  g_frameDiagnostics.gameDriven = fromGame;
  g_frameDiagnostics.source = fromGame ? source : 0;
  if (!window)
    window = now;
  ++count;
  if (now - window >= 1) {
    g_frameDiagnostics.hz = count / (now - window);
    g_frameDiagnostics.maxGapMs = gap;
    g_frameDiagnostics.maxCostMs = cost;
    g_frameDiagnostics.busy = g_frameBusy.exchange(0);
    window = now;
    count = 0;
    gap = cost = 0;
  }
  return true;
}
static int ReadUnityFrameCount() {
  __try {
    void *boxed = Invoke(g_frameCountMethod, nullptr);
    return boxed ? *reinterpret_cast<int *>(static_cast<char *>(boxed) + 16)
                 : -1;
  } __except (1) {
    return -1;
  }
}
using CameraPreCullFn = void(__fastcall *)(void *, void *);
static CameraPreCullFn g_originalPreCull = nullptr;
static void FinishGameRenderPose(int frame,int source) {
  if(frame<0||(source!=1&&source!=2&&source!=4&&source!=5)||!g_renderPoseFinish||!g_frameRunning.load()||RuntimeClosing())return;
  std::unique_lock<std::recursive_mutex> lock(g_poseMutex,std::try_to_lock);
  if(!lock.owns_lock())return;
  static thread_local bool nested=false;if(nested)return;
  RuntimeThreadScope runtime(false);if(!runtime.ready)return;
  struct Guard {bool &v;Guard(bool &b):v(b){v=true;}~Guard(){v=false;}} guard(nested);
  g_renderPoseFinish(frame);
}
static void SampleGameRenderFrame(int source) {
  if(RuntimeClosing() || !g_frameThreadAllowed || !g_frameThreadAllowed())return;
  if (!g_frameRunning.load() && !g_gameMaintenance)
    return;
  try {
    // Frame-count reflection is a managed call too. Admit/register this
    // callback before invoking it, and retain admission through the tick.
    // Never attach/detach a thread owned by the game: skip unregistered calls.
    RuntimeThreadScope runtime(false);
    if (!runtime.ready) return;
    int frame = ReadUnityFrameCount();
    if(frame>=0&&g_beforeFrameLock)g_beforeFrameLock(frame);
    RunFrameTick(true, frame, source);
    FinishGameRenderPose(frame,source);
  } catch (...) {
    Log("[FRAME] game callback failed; waiting for the next game callback");
  }
}
static void __fastcall FrameCameraPreCull(void *camera, void *method) {
  if (g_originalPreCull)
    g_originalPreCull(camera, method);
  SampleGameRenderFrame(1);
}
// Release players can omit AtomicSafetyHandle. Select the three- or
// four-parameter ABI from metadata; never cast one native signature to another.
struct FrameSafetyHandle {
  uint64_t raw[2];
};
using SrpRenderLoop3Fn = void(__fastcall *)(void *, void *, void *, void *);
using SrpRenderLoopFn = void(__fastcall *)(void *, void *, void *,
                                           FrameSafetyHandle, void *);
static SrpRenderLoop3Fn g_originalSrpLoop3 = nullptr;
static SrpRenderLoopFn g_originalSrpLoop = nullptr;
static bool FrameRenderReady(){return g_originalSrpLoop3||g_originalSrpLoop;}
static void FrameSrpBefore(void *requests,int arity) {
  if(RuntimeClosing() || !g_frameThreadAllowed || !g_frameThreadAllowed())return;
  static bool reported=false;
  if(!requests&&!reported){reported=true;Log("[FRAME] SRP render callback active arity=%d",arity);}
  // Render-request passes can be probes/off-screen work; sample the normal
  // loop.
  if (!requests)
    SampleGameRenderFrame(2);
  if(!requests&&g_captureRenderActive&&g_beforeGameRender&&!RuntimeClosing()) {
    std::unique_lock<std::recursive_mutex> lock(g_poseMutex,std::try_to_lock);
    if(lock.owns_lock()) {
      RuntimeThreadScope runtime(false);
      if(runtime.ready)g_beforeGameRender(ReadUnityFrameCount());
    }
  }
}
static void FrameSrpAfter(void *requests) {
  if(!g_frameThreadAllowed || !g_frameThreadAllowed())return;
  if(!requests&&g_captureRenderActive&&g_afterGameRender&&!RuntimeClosing()) {
    std::unique_lock<std::recursive_mutex> lock(g_poseMutex,std::try_to_lock);
    if(lock.owns_lock()) {
      RuntimeThreadScope runtime(false);
      if(runtime.ready)try {g_afterGameRender(ReadUnityFrameCount());}
      catch(...) {Log("[FRAME] post-render callback failed");}
    }
  }
}
// Keep the admitted runtime alive until the original render has finished.
// Never hold the pose mutex across the game's renderer.
struct FrameVrPass {
  std::optional<RuntimeThreadScope> runtime;
  void (*restore)()=nullptr;
  explicit FrameVrPass(void *requests) {
    if(requests || !g_vrBeforeRender || !g_vrAfterRender || g_captureRenderActive ||
       RuntimeClosing() || !g_frameThreadAllowed || !g_frameThreadAllowed()) return;
    std::unique_lock<std::recursive_mutex> lock(g_poseMutex,std::try_to_lock);
    if(!lock.owns_lock() || !runtime.emplace(false).ready) return;
    try {
      if(g_vrBeforeRender(ReadUnityFrameCount())) restore=g_vrAfterRender;
    } catch(...) {
#ifdef POSER_DESKTOP_ONLY
      Log("[Desktop] begin camera pass failed");
#else
      Log("[VR] begin pass failed");
#endif
    }
  }
  ~FrameVrPass() { if(restore) restore(); }
};
static void __fastcall FrameSrpLoop3(void *pipeline,void *loop,void *requests,void *method) {
  FrameSrpBefore(requests,3);
  if(g_originalSrpLoop3) {
    FrameVrPass vr(requests);
    g_originalSrpLoop3(pipeline,loop,requests,method);
  }
  FrameSrpAfter(requests);
}
static void __fastcall FrameSrpLoop(void *pipeline, void *loop, void *requests,
                                    FrameSafetyHandle safety, void *method) {
  FrameSrpBefore(requests,4);
  if(g_originalSrpLoop) {
    FrameVrPass vr(requests);
    g_originalSrpLoop(pipeline,loop,requests,safety,method);
  }
  FrameSrpAfter(requests);
}
static bool FrameParameterClass(void *method, int index, const char *space,
                                const char *name) {
  if (!il2cpp_method_get_param || !il2cpp_class_from_type ||
      !il2cpp_class_get_namespace)
    return false;
  void *klass = il2cpp_class_from_type(il2cpp_method_get_param(method, index));
  if (!klass)
    return false;
  const char *actualName = il2cpp_class_get_name(klass);
  const char *actualSpace = il2cpp_class_get_namespace(klass);
  return actualName && actualSpace && !strcmp(actualName, name) &&
         !strcmp(actualSpace, space);
}
static bool ValidateSrpSignature(void *method) {
  if (!method || sizeof(void *) != 8 || !il2cpp_method_get_return_type ||
      !il2cpp_type_get_type||!il2cpp_method_get_param_count||!il2cpp_method_get_flags)
    return false;
  const auto count=il2cpp_method_get_param_count(method);
  if(count!=3&&count!=4)return false;
  uint32_t implementationFlags = 0;
  if (!(il2cpp_method_get_flags(method, &implementationFlags) & 0x10) ||
      il2cpp_type_get_type(il2cpp_method_get_return_type(method)) != 1 ||
      !FrameParameterClass(method, 0, "UnityEngine.Rendering",
                           "RenderPipelineAsset") ||
      !FrameParameterClass(method, 1, "System", "IntPtr"))
    return false;
  int requestType = il2cpp_type_get_type(il2cpp_method_get_param(method, 2));
  if (requestType != 0x12 && requestType != 0x15 && requestType != 0x1c)
    return false; // class, generic List<...> or System.Object, never a value
  if(count==3)return true;
  if(!il2cpp_class_value_size||!FrameParameterClass(method,3,"Unity.Collections.LowLevel.Unsafe","AtomicSafetyHandle"))return false;
  uint32_t alignment = 0;
  void *safety = il2cpp_class_from_type(il2cpp_method_get_param(method, 3));
  return il2cpp_class_value_size(safety, &alignment) == sizeof(FrameSafetyHandle);
}
static bool InstallFrameHook() {
  size_t count = 0;
  void **assemblies = il2cpp_domain_get_assemblies(il2cpp_domain_get(), &count);
  void *camera = FindClass("UnityEngine", "Camera", assemblies, count);
  void *time = FindClass("UnityEngine", "Time", assemblies, count);
  g_frameCountMethod = FindMethod(time, "get_frameCount", 0);
  bool ok = g_frameCountMethod &&
            StartupHook<1010, FrameCameraPreCull>(FindMethod(camera, "FireOnPreCull", 1),
                "Camera.FireOnPreCull", "void(Camera*,MethodInfo*)", &g_originalPreCull, true);
  void *manager = FindClass("UnityEngine.Rendering", "RenderPipelineManager",
                            assemblies, count);
  bool srp=false;int srpArity=0;
  if(g_frameCountMethod)for(int arity:{3,4}) {
    auto method=FindMethod(manager,"DoRenderLoop_Internal",arity);
    const bool valid=ValidateSrpSignature(method);
    Log("[FRAME] SRP candidate arity=%d method=%p signature=%d",arity,method,int(valid));
    if(!valid)continue;
    srp=arity==3?StartupHook<1011, FrameSrpLoop3>(method,"RenderPipelineManager.DoRenderLoop_Internal(3)",
        "void(RenderPipelineAsset*,intptr,requests*,MethodInfo*)", &g_originalSrpLoop3, true):
      StartupHook<1012, FrameSrpLoop>(method,"RenderPipelineManager.DoRenderLoop_Internal(4)",
        "void(RenderPipelineAsset*,intptr,requests*,AtomicSafetyHandle16,MethodInfo*)", &g_originalSrpLoop, true);
    if(srp){srpArity=arity;break;}
  }
  Log("[FRAME] hooks: built-in=%d SRP=%d arity=%d; game-thread execution only",
      int(ok), int(srp),srpArity);
  return ok || srp;
}
// Runtime writes are admitted only by verified game callbacks. Losing those
// callbacks pauses playback instead of running Unity APIs on a worker thread.
static void StartGameFrameDriver() {
  if(RuntimeClosing() || g_frameRunning.exchange(true))return;
  std::lock_guard<std::recursive_mutex> lock(g_poseMutex);
  g_maintenanceCadence={};g_frameCadence={};g_lastRenderTick.store(-1e30);
}
static void StopGameFrameDriver() {
  g_frameRunning.store(false);
  if(!RuntimeClosing()) {std::lock_guard<std::recursive_mutex> barrier(g_poseMutex);}
}
