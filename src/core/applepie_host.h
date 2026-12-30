#pragma once

#ifdef POSER_APPLEPIE
#include <applepie_client.h>
#include <atomic>
#include <functional>
#include <list>
#include <type_traits>
#include <vector>

#define POSER_HOOK_CALLER() APH_NativeCaller()

namespace poser_aph {
inline applepie::Client client;
inline APH_DiagnosticsApi diagnostics{};
inline std::atomic<bool> cancelling{true};

inline void Report(const char* operation, const char* resource, APH_Result result) {
  APH_ErrorDetail detail{};
  detail.size = sizeof(detail);
  detail.result = result;
  strncpy_s(detail.operation, operation, _TRUNCATE);
  strncpy_s(detail.resource, resource, _TRUNCATE);
  diagnostics.report(client.owner(), &detail);
}

// APH hook installation is asynchronous. Only the startup worker may poll it
// to completion. The game callback must never wait for the Manager worker.
template<class Poll>
APH_Result Await(Poll poll, DWORD timeout = 2500) {
  const auto end = GetTickCount64() + timeout;
  while (!cancelling.load()) {
    const auto result = poll();
    if (result != APH_PENDING && result != APH_E_BUSY) return result;
    if (GetTickCount64() >= end) return APH_E_UNAVAILABLE;
    Sleep(2);
  }
  return APH_E_REVOKED;
}

template<unsigned Tag, auto Detour>
bool Install(void* target, std::decay_t<decltype(Detour)>* original, const char* signature,
             const char* label, bool observer = false) {
  using Function = std::decay_t<decltype(Detour)>;
  using Hook = applepie::NativeHook<Tag, Function>;
  applepie::NativeOptions options;
  options.module_observer = observer;
  const auto requested = Hook::Request(client, Tag, reinterpret_cast<Function>(target),
                                       Detour, signature, label, options);
  if (requested < 0) {
    Report("poser-hook-request", label, requested);
    return false;
  }
  *original = &Hook::Original;
  const auto result = Await([] { return Hook::Advance(); });
  if (result != APH_OK) {
    Hook::Retire();
    *original = nullptr;
    Report("poser-hook-activate", label, result);
  }
  return result == APH_OK;
}

struct DeferredSite {
  void* target;
  void* originalSlot;
  const char* signature;
  const char* name;
  APH_Result (*request)(const DeferredSite&);
  APH_Result (*advance)();
  APH_Result (*publish)();
  APH_Result (*retire)();
};

template<unsigned Tag, auto Detour>
DeferredSite Site(void* target, void* original, const char* signature, const char* name) {
  using Function = std::decay_t<decltype(Detour)>;
  using Hook = applepie::NativeHook<Tag, Function>;
  return {target, original, signature, name, [](const DeferredSite& site) {
    applepie::NativeOptions options;
    options.automatic_ready = false;
    const auto result = Hook::Request(client, Tag, reinterpret_cast<Function>(site.target),
                                     Detour, site.signature, site.name, options);
    if (result >= 0) {
      const Function original = &Hook::Original;
      memcpy(site.originalSlot, &original, sizeof(original));
    }
    return result;
  }, Hook::Advance, Hook::PublishReady, Hook::Retire};
}

struct DeferredGroup {
  std::vector<DeferredSite> sites;
  std::function<void(bool)> finish;
  ULONGLONG deadline;
};

// Only accessed by the verified game thread. A group stays transparent until
// every native entry is active and the owning feature has recorded its state.
inline std::list<DeferredGroup> groups;

static void Queue(std::initializer_list<DeferredSite> sites, std::function<void(bool)> finish) {
  if (cancelling.load()) { finish(false); return; }
  DeferredGroup group{sites, std::move(finish), GetTickCount64() + 5000};
  for (const auto& site : group.sites) {
    const auto result = site.request(site);
    if (result < 0) {
      Report("poser-hook-request", site.name, result);
      for (const auto& candidate : group.sites) candidate.retire();
      group.finish(false);
      return;
    }
  }
  groups.push_back(std::move(group));
}

static void PollGroups() {
  for (auto group = groups.begin(); group != groups.end();) {
    bool failed = cancelling.load() || GetTickCount64() >= group->deadline;
    bool ready = !failed;
    if (!failed) for (const auto& site : group->sites) {
      const auto result = site.advance();
      ready = ready && result == APH_OK;
      if (result < 0 && result != APH_E_BUSY) {
        Report("poser-hook-activate", site.name, result);
        failed = true;
      }
    }
    if (!failed && !ready) { ++group; continue; }
    if (!failed) {
      group->finish(true);
      for (const auto& site : group->sites) {
        const auto result = site.publish();
        if (result != APH_OK) { Report("poser-hook-publish", site.name, result); failed = true; }
      }
    }
    if (failed) {
      for (const auto& site : group->sites) site.retire();
      group->finish(false);
    }
    group = groups.erase(group);
  }
}
}
#else
#define POSER_HOOK_CALLER() _ReturnAddress()
#endif
