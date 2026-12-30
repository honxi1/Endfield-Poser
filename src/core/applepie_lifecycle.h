#pragma once

// Included after Poser's game callback and initialization definitions. Core
// controls admission, while restoration remains in Poser's verified callback.
namespace poser_aph {
static std::atomic<bool> workerRunning{false};
static bool attempted = false; // accessed only by the serialized enable worker

static void APH_CALL Disabling(APH_Owner, uint64_t, void*) {
  cancelling.store(true);
  interaction_local::StopAll();
  g_pluginEnabled.store(false);
  g_editorEnabled.store(false);
  StopGuiThread();
  PauseWebServer();
  if (g_gameSideReady.load() && !RuntimeClosing()) g_actorRestoreRequested.store(true);
}

static bool ThreadStopped(HANDLE& thread) {
  if (!thread) return true;
  if (WaitForSingleObject(thread, 0) != WAIT_OBJECT_0) return false;
  CloseHandle(thread);
  thread = nullptr;
  return true;
}

static APH_Result APH_CALL Restore(APH_Owner, const APH_Cleanup* cleanup, void*) {
  if (cleanup->reason != APH_CLEANUP_DISABLE) return APH_OK;
  if (workerRunning.load() || interaction_local::running.load() || !WebServerIdle()) return APH_PENDING;
  std::unique_lock<std::mutex> lifecycle(g_pluginLifecycleMutex, std::try_to_lock);
  if (!lifecycle.owns_lock()) return APH_PENDING;
  if (!ThreadStopped(g_guiThreadHandle) || !ThreadStopped(g_hotkeyThreadHandle)) return APH_PENDING;
  std::unique_lock<std::recursive_mutex> pose(g_poseMutex, std::try_to_lock);
  if (!pose.owns_lock()) return APH_PENDING;
  if (g_gameSideReady.load() && !RuntimeClosing() &&
      (g_actorRestoreRequested.load() || !ToolAttachmentsRestored() ||
       !g_retiredImports.motion.empty() || !g_retiredImports.face.empty() ||
       s_mmdDialog.load() || poser_blender::fileDialog.load())) return APH_PENDING;
  if (poser_blender::loading) {
    if (!poser_blender::loader.valid() ||
        poser_blender::loader.wait_for(std::chrono::seconds(0)) == std::future_status::ready)
      poser_blender::loading = false;
    else return APH_PENDING;
  }
  return APH_OK;
}

static DWORD WINAPI EnableWorker(void* parameter) {
  const auto epoch = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(parameter));
  APH_Result result = APH_E_UNAVAILABLE;
  try {
    if (g_pluginInitialized) result = APH_OK;
    else if (attempted) result = APH_E_NEEDS_RESTART;
    else {
      attempted = true;
      result = InitThread(nullptr) ? APH_OK : APH_E_UNAVAILABLE;
    }
  } catch (...) { result = APH_E_FAULT; }

  if (!cancelling.load() && !RuntimeClosing()) {
    if (result != APH_OK) Report("poser-enable", "initialization", result);
    std::lock_guard<std::mutex> lock(g_pluginLifecycleMutex);
    if (!cancelling.load() && client.CompleteEnable(epoch, result) == APH_OK && result == APH_OK) {
      g_pluginEnabled.store(true);
      g_editorEnabled.store(true);
      s_mmdClosing.store(false);
      poser_blender::closing.store(false);
      StartWebServer();
      StartGuiThread();
      if (cancelling.load()) {
        g_pluginEnabled.store(false);
        g_editorEnabled.store(false);
        StopGuiThread();
        PauseWebServer();
      }
      Log("[APH] Poser enabled, activation epoch=%llu", epoch);
    }
  }
  workerRunning.store(false);
  return 0;
}
}

extern "C" __declspec(dllexport) const APH_Manifest APH_PluginManifest{
    sizeof(APH_Manifest), APH_ABI_MAJOR, APH_ABI_MINOR, APH_ARCH_X64,
    APH_PLUGIN_LIFECYCLE | APH_PLUGIN_LATE_LOAD | APH_PLUGIN_MODULE_OBSERVER,
    APH_CAP_CORE | APH_CAP_HOOKS, 0, "endfield.poser", "Endfield Poser"};

extern "C" __declspec(dllexport) const APH_PluginInfoData APH_PluginInfo{
    sizeof(APH_PluginInfoData), 1,
    APH_VERSION(POSER_VERSION_MAJOR, POSER_VERSION_MINOR, POSER_VERSION_PATCH), 0, 0, {}};

extern "C" __declspec(dllexport) APH_Result APH_CALL APH_Attach(const APH_AttachArgs* args) {
  using namespace poser_aph;
  auto result = client.Attach(args);
  if (result == APH_OK) result = client.Service(diagnostics);
  if (result != APH_OK) return result;
  g_editorEnabled.store(false);
  const APH_LifecycleDesc lifecycle{sizeof(lifecycle), 60000, Disabling, Restore, nullptr};
  return client.RegisterLifecycle(lifecycle);
}

extern "C" __declspec(dllexport) APH_Result APH_CALL APH_Enable(APH_Owner owner, uint64_t epoch) {
  using namespace poser_aph;
  if (owner != client.owner() || !epoch) return APH_E_ARGUMENT;
  wchar_t host[32768]{};
  const DWORD length = GetModuleFileNameW(nullptr, host, _countof(host));
  const wchar_t* name = wcsrchr(host, L'\\');
  if (!length || length >= _countof(host) || !name || _wcsicmp(name + 1, L"Endfield.exe"))
    return APH_E_UNAVAILABLE;
  if (RuntimeClosing() || poser_close::Closing()) return APH_E_NEEDS_RESTART;
  APH_OwnerStatus status{};
  if (client.Status(status) != APH_OK || status.state != APH_OWNER_ENABLING ||
      status.activation_epoch != epoch) return APH_E_STALE;
  if (workerRunning.exchange(true)) return APH_E_BUSY;
  cancelling.store(false);
  HANDLE thread = CreateThread(nullptr, 0, EnableWorker,
      reinterpret_cast<void*>(static_cast<uintptr_t>(epoch)), 0, nullptr);
  if (!thread) {
    cancelling.store(true);
    workerRunning.store(false);
    return APH_E_UNAVAILABLE;
  }
  CloseHandle(thread);
  return APH_PENDING;
}
