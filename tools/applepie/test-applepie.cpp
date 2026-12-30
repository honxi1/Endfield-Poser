// SPDX-License-Identifier: AGPL-3.0-only
// Standalone SDK contract test. No game, Manager, camera or live solver required.
#include <windows.h>
#include <applepie.h>
#include "core/version.h"
#include <cstdio>
#include <cstring>

namespace {
constexpr APH_Owner owner = 17;
APH_LifecycleDesc callbacks{};
unsigned registrations = 0;
bool diagnostics = false;

APH_Result APH_CALL Register(APH_Owner who, const APH_LifecycleDesc* desc) {
    if (who != owner || !desc || desc->size != sizeof(*desc) ||
        !desc->disabling || !desc->restore || !desc->timeout_ms) return APH_E_ARGUMENT;
    callbacks = *desc;
    ++registrations;
    return APH_OK;
}

APH_Result APH_CALL Copy(APH_Owner who, uint64_t service, uint32_t version,
                         uint32_t bytes, void* output) {
    if (who != owner || !output || version != 1) return APH_E_ARGUMENT;
    if (service == APH_SERVICE_DIAGNOSTICS && bytes == sizeof(APH_DiagnosticsApi) && diagnostics) {
        APH_DiagnosticsApi api{sizeof(api), 1};
        api.last_error = [](APH_Owner, uint32_t, APH_ErrorDetail*) { return APH_Result(APH_E_UNAVAILABLE); };
        api.report = [](APH_Owner, const APH_ErrorDetail*) { return APH_Result(APH_OK); };
        std::memcpy(output, &api, bytes);
        return APH_OK;
    }
    if (service == APH_SERVICE_LIFECYCLE && bytes == sizeof(APH_LifecycleApi)) {
        APH_LifecycleApi api{sizeof(api), 1};
        api.register_lifecycle = Register;
        api.complete_enable = [](APH_Owner, uint64_t, APH_Result) { return APH_Result(APH_E_UNAVAILABLE); };
        api.disable = api.checkpoint = api.prepare_target_change =
            [](APH_Owner) { return APH_Result(APH_E_UNAVAILABLE); };
        api.restoring = [](APH_Owner) { return uint32_t(0); };
        std::memcpy(output, &api, bytes);
        return APH_OK;
    }
    return APH_E_UNAVAILABLE;
}

bool ReadOnlyData(const void* data) {
    MEMORY_BASIC_INFORMATION info{};
    return data && VirtualQuery(data, &info, sizeof(info)) == sizeof(info) &&
           info.Type == MEM_IMAGE && info.Protect == PAGE_READONLY;
}
}

#define CHECK(condition) do { if (!(condition)) { \
    std::fprintf(stderr, "Line %d: %s\n", __LINE__, #condition); return 1; } } while (0)

int wmain(int argc, wchar_t** argv) {
    CHECK(argc == 2);
    // The test receives the absolute path of the APH artifact we just built.
    const auto dll = LoadLibraryExW(argv[1], nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32 |
                                                      LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR);
    CHECK(dll);
    const auto manifest = reinterpret_cast<const APH_Manifest*>(GetProcAddress(dll, "APH_PluginManifest"));
    const auto info = reinterpret_cast<const APH_PluginInfoData*>(GetProcAddress(dll, "APH_PluginInfo"));
    const auto attach = reinterpret_cast<APH_AttachFn>(GetProcAddress(dll, "APH_Attach"));
    const auto enable = reinterpret_cast<APH_EnableFn>(GetProcAddress(dll, "APH_Enable"));
    CHECK(attach && enable && ReadOnlyData(manifest) && ReadOnlyData(info));
    CHECK(!GetProcAddress(dll, "AP_GetPluginInfo") && !GetProcAddress(dll, "AP_PluginEnable"));
    CHECK(manifest->size == sizeof(*manifest) && manifest->architecture == APH_ARCH_X64);
    CHECK(manifest->abi_major == APH_ABI_MAJOR && manifest->required_minor == APH_ABI_MINOR);
    CHECK(std::strcmp(manifest->id, "endfield.poser") == 0);
    CHECK((manifest->flags & APH_PLUGIN_LIFECYCLE) && !(manifest->flags & ~APH_PLUGIN_FLAGS));
    CHECK(info->size == sizeof(*info) && info->format == 1 && !info->dependency_count);
    CHECK(info->plugin_version == APH_VERSION(POSER_VERSION_MAJOR, POSER_VERSION_MINOR, POSER_VERSION_PATCH));

    static APH_Api api{sizeof(api), APH_ABI_MAJOR, APH_ABI_MINOR, 1};
    api.copy_service = Copy;
    api.owner_status = [](APH_Owner, uint32_t, APH_OwnerStatus*) { return APH_Result(APH_E_UNAVAILABLE); };
    api.subscribe = [](APH_Owner, const APH_SubscribeDesc*, APH_Subscription*) { return APH_Result(APH_E_UNAVAILABLE); };
    api.unsubscribe = [](APH_Owner, APH_Subscription) { return APH_Result(APH_E_UNAVAILABLE); };
    APH_AttachArgs args{sizeof(args), 0, owner, &api};
    CHECK(attach(nullptr) == APH_E_ARGUMENT);
    api.abi_major++;
    CHECK(attach(&args) == APH_E_ABI);
    api.abi_major--;
    CHECK(attach(&args) == APH_E_UNAVAILABLE && registrations == 0);
    diagnostics = true;
    CHECK(attach(&args) == APH_OK && registrations == 1);
    CHECK(attach(&args) == APH_E_DUPLICATE && registrations == 1);
    CHECK(enable(owner+1, 1) == APH_E_ARGUMENT);
    CHECK(enable(owner, 0) == APH_E_ARGUMENT);
    // A test host must never start the actual game session.
    CHECK(enable(owner, 1) == APH_E_UNAVAILABLE);
    callbacks.disabling(owner, 1, callbacks.context);
    APH_Cleanup request{sizeof(request), APH_CLEANUP_DISABLE};
    CHECK(callbacks.restore(owner, &request, callbacks.context) == APH_OK);
    std::printf("PASS %s ABI %u.%u, read-only metadata, attach, rejection and idle cleanup\n",
                manifest->id, manifest->abi_major, manifest->required_minor);
    // A Manager plugin stays resident until process exit.
    return 0;
}
