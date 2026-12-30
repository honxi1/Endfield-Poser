#pragma once
#include "../../core/include/poser/core/runtime_lifetime.h"

// EFPoser owns the runtime state and editor switches.
static RuntimeAdmission g_runtimeAdmission;
static std::atomic<bool> g_editorEnabled{true};
static std::atomic<bool> g_runtimeTornDown{false};
static bool RuntimeClosing() {return g_runtimeAdmission.closing();}
