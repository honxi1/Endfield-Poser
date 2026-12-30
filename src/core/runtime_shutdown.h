#pragma once
#include "il2cpp_api.h"

// Application.quitting is non-cancellable. Observe its native dispatcher, not
// wantsToQuit/WM_CLOSE (both can be cancelled). Validate the complete signature.
// Reference: Unity-Technologies/UnityCsReference, Application.cs.
using ApplicationQuitFn = void (*)(void *method);
using RuntimeShutdownFn = void (*)();
static ApplicationQuitFn g_originalApplicationQuit = nullptr;
static RuntimeShutdownFn g_originalRuntimeShutdown = nullptr;
static void (*g_runtimeQuitSignal)() = nullptr;
static void (*g_runtimeQuitFinalize)() = nullptr;
static DWORD g_runtimeDrainBudgetMs = 1500;
static void BeginRuntimeQuit(const char *source) {
  if (!g_runtimeAdmission.close()) return;
  g_runtimeReady.store(false,std::memory_order_release);
  Log("[EXIT] begin source=%s tid=%lu activeRuntimeScopes=%u",source,GetCurrentThreadId(),g_runtimeAdmission.active());
  if (g_runtimeQuitSignal) g_runtimeQuitSignal();
  const ULONGLONG begin=GetTickCount64();
  while (g_runtimeAdmission.active() && GetTickCount64()-begin<g_runtimeDrainBudgetMs) Sleep(1);
  Log("[EXIT] runtime scopes drained=%d active=%u elapsedMs=%llu",g_runtimeAdmission.active()==0,g_runtimeAdmission.active(),GetTickCount64()-begin);
  if (g_runtimeQuitFinalize) g_runtimeQuitFinalize();
}
static void HookedApplicationQuit(void *method) {
  BeginRuntimeQuit("Application.quitting");
  if (g_originalApplicationQuit) g_originalApplicationQuit(method);
  Log("[EXIT] Application.quitting returned");
}
static void HookedRuntimeShutdown() {
  BeginRuntimeQuit("il2cpp_shutdown");
  Log("[EXIT] entering il2cpp_shutdown");
  if (g_originalRuntimeShutdown) g_originalRuntimeShutdown();
  g_runtimeTornDown.store(true,std::memory_order_release);
  Log("[EXIT] il2cpp_shutdown returned");
}
static bool ApplicationQuitSignature(void *method) {
  if (!method || !il2cpp_method_get_flags || !il2cpp_method_get_param_count ||
      !il2cpp_method_get_return_type || !il2cpp_type_get_type) return false;
  uint32_t implementation=0;
  return (il2cpp_method_get_flags(method,&implementation)&0x10)!=0 &&
      il2cpp_method_get_param_count(method)==0 &&
      il2cpp_type_get_type(il2cpp_method_get_return_type(method))==1;
}
#ifdef POSER_APPLEPIE
namespace poser_aph {
template<unsigned Key, class... Args>
struct StopObserver {
  inline static applepie::SharedHook hook;
  inline static applepie::Subscription subscription;
  inline static APH_NativeProc original = nullptr;
  static constexpr bool runtimeShutdown = sizeof...(Args) == 0;

  static APH_Result APH_CALL Observe(APH_Owner, const APH_SharedEvent* event, void*) {
    if (event->phase == APH_BEFORE)
      BeginRuntimeQuit(runtimeShutdown ? "APH il2cpp_shutdown" : "APH Application.quitting");
    if (runtimeShutdown && event->phase == APH_AFTER)
      g_runtimeTornDown.store(true, std::memory_order_release);
    return APH_OK;
  }

  static LONG Fault(EXCEPTION_POINTERS* error, uint32_t phase) {
    hook.api()->native_fault(hook.owner(), hook.handle(), error->ExceptionRecord->ExceptionCode,
        reinterpret_cast<uint64_t>(error->ExceptionRecord->ExceptionAddress), phase);
    return EXCEPTION_CONTINUE_SEARCH;
  }

  static void Entry(Args... args) {
    APH_SharedCall call{};
    const bool entered = hook.api()->enter(hook.owner(), hook.handle(), &call) == APH_OK;
    const bool dispatch = entered && (call.flags & APH_SHARED_DISPATCH);
    uint32_t phase = APH_ORIGINAL_NOT_ENTERED;
    __try {
      __try {
        if (dispatch && hook.api()->publish(&call, APH_BEFORE, nullptr, 0) < 0)
          RaiseException(0xe0411001u, EXCEPTION_NONCONTINUABLE, 0, nullptr);
        phase = APH_ORIGINAL_RUNNING;
        reinterpret_cast<void(*)(Args...)>(original)(args...);
        phase = APH_ORIGINAL_RETURNED;
        if (dispatch && hook.api()->publish(&call, APH_AFTER, nullptr, 0) < 0)
          RaiseException(0xe0411001u, EXCEPTION_NONCONTINUABLE, 0, nullptr);
      } __except (Fault(GetExceptionInformation(), phase)) {}
    } __finally {
      if (entered) hook.api()->leave(&call);
    }
  }

  static bool Install(APH_NativeProc target, const char* signature, const char* contract) {
    APH_SharedRequest request{};
    auto result = applepie::MakeSharedRequest(request, Key, target,
        reinterpret_cast<APH_NativeProc>(Entry), signature, contract, 1, 0);
    if (result == APH_OK) result = hook.Request(client, request);
    if (result >= 0) {
      const APH_SharedListen listen{sizeof(listen), APH_BEFORE | APH_AFTER,
          APH_MODULE_OBSERVER, APH_RECOVERY_NONE, Observe, nullptr};
      result = subscription.Listen(hook, listen);
    }
    if (result >= 0) result = Await([] { return hook.Advance(&original); });
    if (result != APH_OK) Report("poser-bootstrap", contract, result);
    return result == APH_OK;
  }
};

static bool InstallSharedShutdown() {
  return StopObserver<1001>::Install(reinterpret_cast<APH_NativeProc>(GetProcAddress(hGA,"il2cpp_shutdown")),
      "void() C-export", "il2cpp.runtime.shutdown");
}
}
#endif
static void InstallRuntimeShutdownHooks() {
  size_t count=0;auto assemblies=il2cpp_domain_get_assemblies(il2cpp_domain_get(),&count);
  void *app=FindClass("UnityEngine","Application",assemblies,count);
  void *quit=app?FindMethod(app,"Internal_ApplicationQuit",0):nullptr;
#ifdef POSER_APPLEPIE
  const bool observed=ApplicationQuitSignature(quit) &&
      poser_aph::StopObserver<1002,void*>::Install(reinterpret_cast<APH_NativeProc>(static_cast<MInfo*>(quit)->mp),
          "void(MethodInfo*) static", "unity.Application.Internal_ApplicationQuit");
  Log("[EXIT] hooks quitting=%d runtimeShutdown=shared", observed);
#else
  const bool observed=ApplicationQuitSignature(quit) &&
      Hook(quit,"Application.Internal_ApplicationQuit",(void*)HookedApplicationQuit,(void**)&g_originalApplicationQuit);
  bool fallback=false;
  if (void *shutdown=(void*)GetProcAddress(hGA,"il2cpp_shutdown")) {
    if (MH_CreateHook(shutdown,(void*)HookedRuntimeShutdown,(void**)&g_originalRuntimeShutdown)==MH_OK)
      fallback=MH_EnableHook(shutdown)==MH_OK;
  }
  Log("[EXIT] hooks quitting=%d runtimeShutdown=%d",observed,fallback);
#endif
}
