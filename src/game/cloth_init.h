#pragma once
// Adapted from Sasye/EIEM 2bd3021, AGPL-3.0; see licenses/cloth-upstream.txt.
static void ClothInstallWeightWriterMainThread(void *method) {
  static bool attempted = false;
  if (attempted || !ClothOnMainThread() || !method) return;
  attempted = true;
#ifdef POSER_APPLEPIE
  poser_aph::Queue({poser_aph::Site<1100, ClothNativeWeightWriter>(static_cast<MInfo*>(method)->mp,
      &s_clothOriginalWeightWriter, "void(self*,f32,MethodInfo*)", "Cloth weight writer")},
      [method](bool ok) {
        Log("[CLOTH-WRITER-HOOK] installed=%d tid=%lu target=%p", ok, GetCurrentThreadId(),
            static_cast<MInfo*>(method)->mp);
      });
#else
  const bool ok = Hook(method, "BeyondBoneCloth.SetClothSimulateWeight(float)",
      reinterpret_cast<void *>(ClothNativeWeightWriter), reinterpret_cast<void **>(&s_clothOriginalWeightWriter));
  Log("[CLOTH-WRITER-HOOK] installed=%d tid=%lu gameAssembly=%p target=%p policy=observe-two-frames-before-owner-only-override fallback=normal-startup-readback",
      ok, GetCurrentThreadId(), hGA, ((MInfo *)method)->mp);
#endif
}
static bool ClothInputCodeRange(void *method,poser_cloth_boundary::CodeRange check) {
  auto base=method?(unsigned char*)((MInfo*)method)->mp:nullptr;
  return poser_cloth_boundary::MappedCodeRange(hGA,base,check);
}
template<size_t N> static bool ClothInputCodeRanges(void *method,const poser_cloth_boundary::CodeRange (&ranges)[N]) {
  for(auto range:ranges)if(!ClothInputCodeRange(method,range))return false;
  return true;
}
static bool ClothInput163Reject(const char *reason) {
  ClothInputIssue(reason);ClothRejectCompatibility(reason);return false;
}
static bool ClothInstallInputBoundary163(void *update,void *read,void *write,void *valid,void *transforms,void **asms,size_t count) {
  using namespace poser_cloth_boundary;
  auto teamClass=FindClass("BeyondDynamicBone","TeamManager",asms,count);
  auto teamMethod=ClothMethod(teamClass,"AlwaysTeamUpdate","System.Void");
  auto getTeam=ClothMethod(s_clothInputManagerClass,"get_Team","BeyondDynamicBone.TeamManager",nullptr,true);
  auto getBone=ClothMethod(s_clothInputManagerClass,"get_Bone","BeyondDynamicBone.DynamicBoneTransformManager",nullptr,true);
  if(!ClothInputCodeRanges(update,Update163)||!ClothInputCodeRanges(read,Read163)||
      !ClothInputCodeRanges(write,Write163)||!ClothInputCodeRanges(valid,Valid163)||
      !ClothInputCodeRanges(teamMethod,TeamUpdate163)||!ClothInputCodeRanges(getTeam,GetTeam163)||
      !ClothInputCodeRanges(getBone,GetBone163))return ClothInput163Reject("native-1.6.3-boundary-code-unconfirmed");
  void *fields[3]{};
  const char *names[]{"s_Cloth","s_Team","s_Bone"};
  const char *types[]{"BeyondDynamicBone.ClothManager","BeyondDynamicBone.TeamManager","BeyondDynamicBone.DynamicBoneTransformManager"};
  const size_t offsets[]{32,24,48};
  for(unsigned n=0;n<3;++n) {
    fields[n]=CollisionFieldInfo(s_clothInputManagerClass,names[n],types[n]);
    if(!fields[n]||!(il2cpp_field_get_flags(fields[n])&0x10)||
        il2cpp_field_get_offset(fields[n])!=offsets[n])return ClothInput163Reject("native-1.6.3-manager-identity-layout-unconfirmed");
  }
  auto readByteConstant=[&](const char *name) {
    void *field=CollisionFieldInfo(transforms,name,"System.Byte");
    if(!field||(il2cpp_field_get_flags(field)&0x50)!=0x50)return -1;
    unsigned char value[8]{};il2cpp_field_static_get_value(field,value);return int(value[0]);
  };
  const int readMask=readByteConstant("Flag_Read"),enableMask=readByteConstant("Flag_Enable");
  if(readMask<=0||enableMask<=0||(readMask&enableMask))
    return ClothInput163Reject("native-1.6.3-transform-flags-unconfirmed");
  auto code=(unsigned char*)((MInfo*)update)->mp;
  auto getTeamCode=(unsigned char*)((MInfo*)getTeam)->mp;
  auto getBoneCode=(unsigned char*)((MInfo*)getBone)->mp;
  auto teamCode=(unsigned char*)((MInfo*)teamMethod)->mp;
  const size_t bytes=Update163[0].bytes;
  if(!DirectCallAt(code,bytes,EarlyTeam163,getTeamCode)||!DirectCallAt(code,bytes,CompletedTeam163,getTeamCode)||
      !DirectCallAt(code,bytes,Bone163,getBoneCode)||!DirectCallAt(code,bytes,BeforeTeam163,teamCode)||
      !DirectCallAt(code,bytes,0x2b7,((MInfo*)read)->mp)||
      DirectCallCount(code,bytes,getTeamCode)!=3||DirectCallCount(code,bytes,getBoneCode)!=1||
      DirectCallCount(code,bytes,teamCode)!=1||DirectCallCount(code,bytes,((MInfo*)read)->mp)!=2||
      DirectCallCount(code,bytes,((MInfo*)write)->mp)!=0||DirectCallCount(code,bytes,((MInfo*)valid)->mp)!=0)
    return ClothInput163Reject("native-1.6.3-exact-boundary-calls-unconfirmed");
  // Observation alone does not certify private cloth creation. Each build must
  // explicitly certify that chain; runtime method profiles still gate mutation.
  if(!RequiredChain163Certified)return ClothInput163Reject("native-1.6.3-required-chain-unverified");
#ifdef POSER_APPLEPIE
  const auto finish = [=](bool ok) {
    if (!ok) { ClothInput163Reject("native-1.6.3-boundary-hook-install-failed"); return; }
    s_clothInputStaticCloth=fields[0];s_clothInputStaticTeam=fields[1];s_clothInputStaticBone=fields[2];
    s_clothInputReadMask=readMask;s_clothInputEnableMask=enableMask;
    s_clothInputUpdateCode=code;s_clothInputAuditedBytes=bytes;
    s_clothInputEarlyTeamCallsite=code+EarlyTeam163+5;s_clothInputBoneCallsite=code+Bone163+5;
    s_clothInputCallsite=code+CompletedTeam163+5;
    s_clothInputPatchedFingerprint=eiem_cloth_input::Fingerprint(code,bytes);
    s_clothSurfaceTeamCallsite=code+BeforeTeam163+5;s_clothSurfaceTeamCode=teamCode;
    s_clothSurfaceTeamFingerprint=eiem_cloth_input::Fingerprint(teamCode,128);
    s_clothInputBoundary163=true;s_clothInputHooks=true;s_clothSurfaceHook=true;
    Log("[CLOTH-INPUT-HOOK] APH installed profile=1.6.3-inline-valid");
  };
  poser_aph::Queue({
    poser_aph::Site<1101, ClothInputNativeUpdate>(code, &s_clothInputOriginalUpdate,
        "void(self*,MethodInfo*)", "Cloth input update"),
    poser_aph::Site<1102, ClothInputNativeGetTeam>(getTeamCode, &s_clothInputOriginalGetTeam,
        "ptr(MethodInfo*)", "Cloth input team"),
    poser_aph::Site<1103, ClothInputNativeGetBone>(getBoneCode, &s_clothInputOriginalGetBone,
        "ptr(MethodInfo*)", "Cloth input bone"),
    poser_aph::Site<1104, ClothSurfaceNativeTeamUpdate>(teamCode, &s_clothSurfaceOriginalTeamUpdate,
        "void(self*,MethodInfo*)", "Cloth team update")}, finish);
  return false;
#else
  void *targets[]{code,getTeamCode,getBoneCode,teamCode};
  void *detours[]{(void*)ClothInputNativeUpdate,(void*)ClothInputNativeGetTeam,
      (void*)ClothInputNativeGetBone,(void*)ClothSurfaceNativeTeamUpdate};
  void **originals[]{(void**)&s_clothInputOriginalUpdate,(void**)&s_clothInputOriginalGetTeam,
      (void**)&s_clothInputOriginalGetBone,(void**)&s_clothSurfaceOriginalTeamUpdate};
  const HookFunctions hooks{
      [](void *target,void *detour,void **original){return int(MH_CreateHook(target,detour,original));},
      [](void *target){return int(MH_QueueEnableHook(target));},
      [](){return int(MH_ApplyQueued());},
      [](void *target){return int(MH_DisableHook(target));},
      [](void *target){return int(MH_RemoveHook(target));}};
  unsigned rollbackFailed=0;
  if(!InstallHooks(targets,detours,originals,std::size(targets),hooks,rollbackFailed)) {
    if(rollbackFailed)Log("[CLOTH-INPUT-HOOK] installFailed=1 rollbackFailed=%u retainedTrampolines=1 observationEnabled=0",rollbackFailed);
    return ClothInput163Reject("native-1.6.3-boundary-hook-install-failed");
  }
  s_clothInputStaticCloth=fields[0];s_clothInputStaticTeam=fields[1];s_clothInputStaticBone=fields[2];
  s_clothInputReadMask=readMask;s_clothInputEnableMask=enableMask;
  s_clothInputUpdateCode=code;s_clothInputAuditedBytes=bytes;
  s_clothInputEarlyTeamCallsite=code+EarlyTeam163+5;s_clothInputBoneCallsite=code+Bone163+5;
  s_clothInputCallsite=code+CompletedTeam163+5;
  s_clothInputPatchedFingerprint=eiem_cloth_input::Fingerprint(code,bytes);
  s_clothSurfaceTeamCallsite=code+BeforeTeam163+5;s_clothSurfaceTeamCode=teamCode;
  s_clothSurfaceTeamFingerprint=eiem_cloth_input::Fingerprint(teamCode,128);
  s_clothInputBoundary163=true;s_clothInputHooks=true;s_clothSurfaceHook=true;
  Log("[CLOTH-INPUT-HOOK] installed=1 profile=1.6.3-inline-valid exactCaller=1 identity=Cloth-Team-Bone sameUpdate=1 reentrant=0 forcedComplete=0");
  return true;
#endif
}
static bool ClothInstallInputBoundary1125(void *update,void *read,void *write,void *valid,void *transforms,void **asms,size_t count) {
  using namespace poser_cloth_boundary;
  auto teamClass=FindClass("BeyondDynamicBone","TeamManager",asms,count);
  auto teamMethod=ClothMethod(teamClass,"AlwaysTeamUpdate","System.Void");
  auto getTeam=ClothMethod(s_clothInputManagerClass,"get_Team","BeyondDynamicBone.TeamManager",nullptr,true);
  auto getBone=ClothMethod(s_clothInputManagerClass,"get_Bone","BeyondDynamicBone.DynamicBoneTransformManager",nullptr,true);
  if(!ClothInputCodeRanges(update,Update1125)||!ClothInputCodeRanges(read,Read1125)||
      !ClothInputCodeRanges(write,Write1125)||!ClothInputCodeRanges(valid,Valid1125)||
      !ClothInputCodeRanges(teamMethod,TeamUpdate1125)||!ClothInputCodeRanges(getTeam,GetTeam1125)||
      !ClothInputCodeRanges(getBone,GetBone1125))return ClothInput163Reject("native-1125-boundary-code-unconfirmed");
  auto readByteConstant=[&](const char *name) {
    void *field=CollisionFieldInfo(transforms,name,"System.Byte");
    if(!field||(il2cpp_field_get_flags(field)&0x50)!=0x50)return -1;
    unsigned char value[8]{};il2cpp_field_static_get_value(field,value);return int(value[0]);
  };
  const int readMask=readByteConstant("Flag_Read"),enableMask=readByteConstant("Flag_Enable");
  if(readMask<=0||enableMask<=0||(readMask&enableMask))
    return ClothInput163Reject("native-1125-transform-flags-unconfirmed");
  auto code=(unsigned char*)((MInfo*)update)->mp;
  auto validCode=(unsigned char*)((MInfo*)valid)->mp;
  auto teamCode=(unsigned char*)((MInfo*)teamMethod)->mp;
  const size_t bytes=Update1125[0].bytes;
  // Unlike 1.6.3, the second get_Team is before completion. Observe the direct
  // ValidPosition call after the game's completed Read/Write jobs instead.
  if(!DirectCallAt(code,bytes,BeforeTeam1125,teamCode)||
      !DirectCallAt(code,bytes,CompletedValid1125,validCode)||
      !DirectCallAt(code,bytes,0x2af,((MInfo*)read)->mp)||
      !DirectCallAt(code,bytes,0x6b8,((MInfo*)read)->mp)||
      !DirectCallAt(code,bytes,0xf3,((MInfo*)getTeam)->mp)||
      !DirectCallAt(code,bytes,0x119,((MInfo*)getBone)->mp)||
      DirectCallCount(code,bytes,teamCode)!=1||DirectCallCount(code,bytes,validCode)!=1||
      DirectCallCount(code,bytes,((MInfo*)read)->mp)!=2||DirectCallCount(code,bytes,((MInfo*)write)->mp)!=0||
      DirectCallCount(code,bytes,((MInfo*)getTeam)->mp)!=2||DirectCallCount(code,bytes,((MInfo*)getBone)->mp)!=1||
      !RequiredChain1125Certified)return ClothInput163Reject("native-1125-boundary-contract-unconfirmed");
  const auto finish = [=](bool ok) {
    if (!ok) { ClothInput163Reject("native-1125-boundary-hook-install-failed"); return; }
    s_clothInputReadMask=readMask;s_clothInputEnableMask=enableMask;
    s_clothInputUpdateCode=code;s_clothInputAuditedBytes=bytes;
    s_clothInputCallsite=code+CompletedValid1125+5;
    s_clothInputPatchedFingerprint=eiem_cloth_input::Fingerprint(code,bytes);
    s_clothSurfaceTeamCallsite=code+BeforeTeam1125+5;s_clothSurfaceTeamCode=teamCode;
    s_clothSurfaceTeamFingerprint=eiem_cloth_input::Fingerprint(teamCode,128);
    s_clothInputBoundary1125=true;s_clothInputHooks=true;s_clothSurfaceHook=true;
    Log("[CLOTH-INPUT-HOOK] installed=1 profile=1125-direct-valid exactCaller=1 nativeCompletedInput=1 reentrant=0 forcedComplete=0");
  };
#ifdef POSER_APPLEPIE
  poser_aph::Queue({
    poser_aph::Site<1101, ClothInputNativeUpdate>(code, &s_clothInputOriginalUpdate,
        "void(self*,MethodInfo*)", "Cloth input update"),
    poser_aph::Site<1105, ClothInputNativeValid>(validCode, &s_clothInputOriginalValid,
        "ptr(sret16*,self*,job16*,MethodInfo*)", "Cloth valid position"),
    poser_aph::Site<1104, ClothSurfaceNativeTeamUpdate>(teamCode, &s_clothSurfaceOriginalTeamUpdate,
        "void(self*,MethodInfo*)", "Cloth team update")}, finish);
  return false;
#else
  void *targets[]{code,validCode,teamCode};
  void *detours[]{(void*)ClothInputNativeUpdate,(void*)ClothInputNativeValid,(void*)ClothSurfaceNativeTeamUpdate};
  void **originals[]{(void**)&s_clothInputOriginalUpdate,(void**)&s_clothInputOriginalValid,(void**)&s_clothSurfaceOriginalTeamUpdate};
  const HookFunctions hooks{
      [](void *target,void *detour,void **original){return int(MH_CreateHook(target,detour,original));},
      [](void *target){return int(MH_QueueEnableHook(target));},[](){return int(MH_ApplyQueued());},
      [](void *target){return int(MH_DisableHook(target));},[](void *target){return int(MH_RemoveHook(target));}};
  unsigned rollbackFailed=0;
  if(!InstallHooks(targets,detours,originals,std::size(targets),hooks,rollbackFailed)) {
    if(rollbackFailed)Log("[CLOTH-INPUT-HOOK] installFailed=1 rollbackFailed=%u retainedTrampolines=1 observationEnabled=0",rollbackFailed);
    return ClothInput163Reject("native-1125-boundary-hook-install-failed");
  }
  finish(true);
  return true;
#endif
}
static void ClothInstallInputTraceMainThread() {
  static bool attempted = false;
  if (attempted || !ClothOnMainThread() || (!s_cloth.active&&!ClothPrefetchNeedsHooks())) return;
  attempted = true;
  size_t count = 0;
  void **asms = il2cpp_domain_get_assemblies(il2cpp_domain_get(), &count);
  auto manager = FindClass("BeyondDynamicBone", "ClothManager", asms, count);
  auto transforms = FindClass("BeyondDynamicBone", "DynamicBoneTransformManager", asms, count);
  auto job = FindClass("Unity.Jobs", "JobHandle", asms, count);
  s_clothInputManagerClass = FindClass("BeyondDynamicBone", "MagicaManager", asms, count);
  void *update = ClothMethod(manager, "ClothUpdate", "System.Void");
  void *valid = ClothMethod(transforms, "ValidPosition", "Unity.Jobs.JobHandle", "Unity.Jobs.JobHandle");
  void *read = ClothMethod(transforms, "ReadTransform", "Unity.Jobs.JobHandle", "Unity.Jobs.JobHandle");
  void *write = ClothMethod(transforms, "WriteDoubleBufferTransform", "Unity.Jobs.JobHandle", "Unity.Jobs.JobHandle");
  uint32_t alignment = 0;
  if (!update || !valid || !read || !write || !job || !s_clothInputManagerClass ||
      il2cpp_class_value_size(job, &alignment) != sizeof(ClothInputJobHandle) ||
      ClothValueOffset(job, "jobGroup", "System.UInt64", 16, 8) != 0 ||
      ClothValueOffset(job, "jobType", "System.Int32", 16, 4) != 8) {
    ClothInputIssue("native-schedule-signature-or-JobHandle-ABI-unavailable");
    ClothRejectCompatibility("native-schedule-signature-or-JobHandle-ABI-unavailable"); return;
  }
  if(ClothInputCodeRanges(update,poser_cloth_boundary::Update163)) {
    ClothInstallInputBoundary163(update,read,write,valid,transforms,asms,count);return;
  }
  if(ClothInputCodeRanges(update,poser_cloth_boundary::Update1125)) {
    ClothInstallInputBoundary1125(update,read,write,valid,transforms,asms,count);return;
  }
  const struct { void *method; size_t bytes; uint64_t hash; } checks[] = {
      {update, ClothInputAuditedBytes, 0x193870b55e754196ULL},
      {read, 606, 0x06f2080631f2bdfdULL},
      {write, 510, 0x1e02e013a66825ddULL},
      {valid, 689, 0xcf3fded511b5d62fULL}};
  for (const auto &check : checks) {
    auto code = (unsigned char *)((MInfo *)check.method)->mp;
    MEMORY_BASIC_INFORMATION region{};
    if (!code || !VirtualQuery(code, &region, sizeof(region)) || region.AllocationBase != hGA ||
        region.State != MEM_COMMIT || code + check.bytes > (unsigned char *)region.BaseAddress + region.RegionSize ||
        eiem_cloth_input::Fingerprint(code, check.bytes) != check.hash) {
      ClothInputIssue("native-completion-path-fingerprint-mismatch");
      ClothRejectCompatibility("native-completion-path-fingerprint-mismatch"); return;
    }
  }
  auto code = (unsigned char *)((MInfo *)update)->mp;
  auto destination = (unsigned char *)((MInfo *)valid)->mp;
  void *callsite = nullptr;
  for (size_t n = 0; n + 5 <= ClothInputAuditedBytes; ++n) {
    int32_t relative = 0;
    if (code[n] != 0xe8) continue;
    memcpy(&relative, code + n + 1, sizeof(relative));
    if (code + n + 5 + relative != destination) continue;
    if (callsite) { ClothInputIssue("completion-callsite-ambiguous"); ClothRejectCompatibility("completion-callsite-ambiguous"); return; }
    callsite = code + n + 5;
  }
  if (!callsite) { ClothInputIssue("completion-callsite-missing"); ClothRejectCompatibility("completion-callsite-missing"); return; }
  auto teamClass = FindClass("BeyondDynamicBone", "TeamManager", asms, count);
  auto teamMethod = ClothMethod(teamClass, "AlwaysTeamUpdate", "System.Void");
  auto teamCode = teamMethod ? (unsigned char *)((MInfo *)teamMethod)->mp : nullptr;
  void *teamCallsite = nullptr;
  MEMORY_BASIC_INFORMATION teamRegion{};
  const bool teamVerified = teamCode && VirtualQuery(teamCode, &teamRegion, sizeof(teamRegion)) &&
      teamRegion.AllocationBase == hGA && teamRegion.State == MEM_COMMIT &&
      teamCode + 12716 <= (unsigned char *)teamRegion.BaseAddress + teamRegion.RegionSize &&
      eiem_cloth_input::Fingerprint(teamCode, 12716) == 0xe078f5c4cb56cbd8ULL;
  if (teamVerified) {
    unsigned matches = 0;
    for (size_t n = 0; n + 5 <= ClothInputAuditedBytes; ++n) {
      if (code[n] != 0xe8) continue;
      int32_t relative = 0; memcpy(&relative, code+n+1, sizeof(relative));
      if (code+n+5+relative == teamCode) { teamCallsite = code+n+5; ++matches; }
    }
    if (matches != 1) teamCallsite = nullptr;
  }
#ifdef POSER_APPLEPIE
  auto readByteConstant = [&](const char *name) {
    void *field = CollisionFieldInfo(transforms, name, "System.Byte");
    if (!field || (il2cpp_field_get_flags(field) & 0x50) != 0x50) return -1;
    unsigned char value[8]{}; il2cpp_field_static_get_value(field, value); return int(value[0]);
  };
  const int readMask = readByteConstant("Flag_Read"), enableMask = readByteConstant("Flag_Enable");
  const auto finish = [=](bool ok) {
    if (!ok) { ClothInputIssue("native-input-hook-install-failed");
      ClothRejectCompatibility("native-input-hook-install-failed"); return; }
    s_clothInputUpdateCode = code;
    s_clothInputCallsite = callsite;
    s_clothInputPatchedFingerprint = eiem_cloth_input::Fingerprint(code, ClothInputAuditedBytes);
    s_clothInputReadMask = readMask;
    s_clothInputEnableMask = enableMask;
    s_clothInputHooks = true;
    if (teamCallsite) {
      s_clothSurfaceTeamCallsite = teamCallsite;
      s_clothSurfaceTeamCode = teamCode;
      s_clothSurfaceTeamFingerprint = eiem_cloth_input::Fingerprint(teamCode, 128);
      s_clothSurfaceHook = true;
    } else ClothRejectCompatibility("native-pre-team-boundary-unavailable");
    Log("[CLOTH-INPUT-HOOK] APH installed profile=legacy team=%d", s_clothSurfaceHook);
  };
  const auto validSite = poser_aph::Site<1105, ClothInputNativeValid>(destination,
      &s_clothInputOriginalValid, "ptr(sret16*,self*,job16*,MethodInfo*)", "Cloth valid position");
  const auto updateSite = poser_aph::Site<1101, ClothInputNativeUpdate>(code,
      &s_clothInputOriginalUpdate, "void(self*,MethodInfo*)", "Cloth input update");
  if (teamCallsite) poser_aph::Queue({validSite, updateSite,
      poser_aph::Site<1104, ClothSurfaceNativeTeamUpdate>(teamCode, &s_clothSurfaceOriginalTeamUpdate,
          "void(self*,MethodInfo*)", "Cloth team update")}, finish);
  else poser_aph::Queue({validSite, updateSite}, finish);
#else
  const bool validHooked = Hook(valid, "DynamicBoneTransformManager.ValidPosition(input observer)",
                                (void *)ClothInputNativeValid, (void **)&s_clothInputOriginalValid);
  if (!validHooked ||
      !Hook(update, "ClothManager.ClothUpdate(input observer)",
            (void *)ClothInputNativeUpdate, (void **)&s_clothInputOriginalUpdate)) {
    if (validHooked) {
      if (MH_DisableHook(destination) == MH_OK && MH_RemoveHook(destination) == MH_OK)
        s_clothInputOriginalValid = nullptr;
      else
        Log("[CLOTH-INPUT-HOOK] installFailed=1 rollbackFailed=1 retainedTrampolines=1 observationEnabled=0");
    }
    ClothInputIssue("native-input-hook-install-failed"); ClothRejectCompatibility("native-input-hook-install-failed"); return;
  }
  s_clothInputUpdateCode = code;
  s_clothInputCallsite = callsite;
  s_clothInputPatchedFingerprint = eiem_cloth_input::Fingerprint(code, ClothInputAuditedBytes);
  auto readByteConstant = [&](const char *name) {
    void *field = CollisionFieldInfo(transforms, name, "System.Byte");
    if (!field || (il2cpp_field_get_flags(field) & 0x50) != 0x50) return -1;
    unsigned char value[8]{}; il2cpp_field_static_get_value(field, value); return int(value[0]);
  };
  s_clothInputReadMask = readByteConstant("Flag_Read");
  s_clothInputEnableMask = readByteConstant("Flag_Enable");
  s_clothInputHooks = true;
  if (teamCallsite && Hook(teamMethod, "TeamManager.AlwaysTeamUpdate(private cloth lifetime)",
                         (void *)ClothSurfaceNativeTeamUpdate, (void **)&s_clothSurfaceOriginalTeamUpdate)) {
    s_clothSurfaceTeamCallsite = teamCallsite;
    s_clothSurfaceTeamCode = teamCode;
    s_clothSurfaceTeamFingerprint = eiem_cloth_input::Fingerprint(teamCode, 128);
    s_clothSurfaceHook = true;
  }
  Log("[CLOTH-SURFACE-HOOK] installed=%d teamFingerprint=%d exactCallsite=%d boundary=previous-master-completed-before-AlwaysTeamUpdate crossFrame=1 forcedComplete=0",
      s_clothSurfaceHook, teamVerified, teamCallsite != nullptr);
  if(!s_clothSurfaceHook)ClothRejectCompatibility("native-pre-team-boundary-unavailable");
  Log("[CLOTH-INPUT-HOOK] installed=1 mainThread=%lu branch=Transform-cross-frame boundary=native-completed-read-and-double-buffer-before-ValidPosition traceReadOnly=1 visibleAPose=separate-exclusive-lease workerHook=0 forcedComplete=0",
      GetCurrentThreadId());
#endif
}
#include "cloth/collision/cloth_contact_job_install.h"
#include "cloth/collision/cloth_layer_order_install.h"
#include "cloth/collision/cloth_elastic_install.h"
#include "cloth/collision/cloth_display_install.h"
#include "cloth/collision/cloth_contact_finish_install.h"
#include <bcrypt.h>
#include "cloth/resources/cloth_bonecloth_catalog_io.h"
#pragma comment(lib,"bcrypt.lib")
static bool ClothCatalogIndexMatches(const std::wstring &path,const eiem_cloth_cache::Catalog::Source &source) {
  HANDLE file=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
  if(file==INVALID_HANDLE_VALUE) {const DWORD error=GetLastError();return !source.present&&(error==ERROR_FILE_NOT_FOUND||error==ERROR_PATH_NOT_FOUND);}
  if(!source.present) {CloseHandle(file);return false;}
  LARGE_INTEGER size{};BCRYPT_ALG_HANDLE algorithm=nullptr;BCRYPT_HASH_HANDLE hash=nullptr;
  bool ok=GetFileSizeEx(file,&size)&&size.QuadPart>0&&size.QuadPart<=64*1024*1024&&
      BCryptOpenAlgorithmProvider(&algorithm,BCRYPT_SHA256_ALGORITHM,nullptr,0)>=0;
  if(ok)ok=BCryptCreateHash(algorithm,&hash,nullptr,0,nullptr,0,0)>=0;
  unsigned char buffer[65536],digest[32]{};DWORD read=0;uint64_t total=0;
  while(ok) {
    if(!ReadFile(file,buffer,sizeof(buffer),&read,nullptr)){ok=false;break;}
    if(!read)break;total+=read;
    ok=total<=uint64_t(size.QuadPart)&&BCryptHashData(hash,buffer,read,0)>=0;
  }
  if(ok)ok=total==uint64_t(size.QuadPart)&&BCryptFinishHash(hash,digest,sizeof(digest),0)>=0;
  if(hash)BCryptDestroyHash(hash);if(algorithm)BCryptCloseAlgorithmProvider(algorithm,0);CloseHandle(file);
  char hex[65]{};for(int n=0;n<32;++n)sprintf_s(hex+2*n,3,"%02x",unsigned(digest[n]));
  return ok&&source.hash==hex;
}
static eiem_cloth_source::Catalog ClothLoadPreparedCatalog() {
  using eiem_cloth_source::Catalog;
  s_clothSource.store(eiem_cloth_source::Mode::Disabled);
  s_clothAutoEnabled.store(false);s_clothSquadAutoEnabled.store(false);
  s_clothBoneCatalog.clear();
  s_clothBoneCache={};
  s_clothBoneCatalogSource="unavailable";
  HMODULE module=nullptr;
  if(!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS|GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
      reinterpret_cast<LPCWSTR>(&ClothLoadPreparedCatalog),&module)) return Catalog::Rejected;
  DWORD resourceError=0;const auto resourceStart=GetTickCount64();
  const bool resourcesReady=eiem_cloth_resource::Embedded.Prepare(module,resourceError);
  Log("[CLOTH-RESOURCES] embeddedReady=%d elapsedMs=%llu win32=%lu decodedBeforeHooks=1 playbackDecode=0",
      resourcesReady,(unsigned long long)(GetTickCount64()-resourceStart),resourceError);
  std::vector<unsigned char> buffer;DWORD error=0;
  const void *embeddedBytes=nullptr;DWORD embeddedSize=0;
  eiem_cloth_cache::Source source=eiem_cloth_cache::Source::Rejected;
  if(resourcesReady && eiem_cloth_resource::Embedded.Get(4305,embeddedBytes,embeddedSize)) {
    source=eiem_cloth_cache::Source::Embedded;
  } else {
    source=eiem_cloth_cache::LoadBytes(module,buffer,error);
    embeddedBytes=buffer.data();embeddedSize=DWORD(buffer.size());
  }
  s_clothBoneCatalogSource=eiem_cloth_cache::SourceName(source);
  if(source==eiem_cloth_cache::Source::Rejected || !s_clothBoneCache.Parse(static_cast<const unsigned char*>(embeddedBytes),embeddedSize)) {
    Log("[CLOTH-CATALOG] source=%s status=rejected win32=%lu original-components-unchanged=1",s_clothBoneCatalogSource,error);
    s_clothBoneCatalogSource="rejected";return Catalog::Rejected;
  }
  wchar_t executable[32768]{};const DWORD length=GetModuleFileNameW(nullptr,executable,DWORD(std::size(executable)));
  auto base=length&&length<std::size(executable)?wcsrchr(executable,L'\\'):nullptr;
  if(!base) {s_clothBoneCatalogSource="executable-path-unavailable";Log("[CLOTH-CATALOG] status=%s",s_clothBoneCatalogSource);return Catalog::Rejected;}base[1]=0;
  for(const auto &source:s_clothBoneCache.sources) {
    std::wstring fileName=executable;fileName.append(source.path.begin(),source.path.end());
    if(!ClothCatalogIndexMatches(fileName,source)) {
      Log("[CLOTH-CATALOG] source=%s status=installed-index-mismatch path=%s original-components-unchanged=1",s_clothBoneCatalogSource,source.path.c_str());
      s_clothBoneCatalogSource="installed-index-mismatch";
      s_clothBoneCache={};return Catalog::IndexMismatch;
    }
  }
  size_t added=0;
  for(auto p:s_clothBoneCache.profiles) {
    auto same=std::find_if(std::begin(ClothBoneProfiles),std::end(ClothBoneProfiles),[p](const ClothBoneProfile *b){return !strcmp(b->signature,p->signature);});
    if(same!=std::end(ClothBoneProfiles))s_clothBoneCatalog.push_back(*same);
    else {s_clothBoneCatalog.push_back(p);++added;}
  }
  Log("[CLOTH-CATALOG] source=%s status=loaded key=%s profiles=%zu added=%zu total=%zu liveValidation=required denseSkin=separate visualVerified=0",
      s_clothBoneCatalogSource,s_clothBoneCache.key.c_str(),s_clothBoneCache.profiles.size(),added,s_clothBoneCatalog.size());
  return Catalog::Matched;
}
static bool ClothWarmInstalledSource() {
  try {
    const auto start=GetTickCount64();
    const auto root=ClothAutoDataRoot();
    if(root.empty())return false;
    eiem_cloth_asset::WarmInstalled(root);
    Log("[CLOTH-AUTO] stage=index-warmup elapsedMs=%llu workerUnityCalls=0 beforeHooks=1",(unsigned long long)(GetTickCount64()-start));
    return true;
  } catch(const std::exception &e) {
    Log("[MMD] cloth installed data unavailable reason=%s",e.what());
    return false;
  }
}

static bool ClothInitializeHost() {
  HMODULE keepAlive=nullptr;
  if(!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
      reinterpret_cast<LPCWSTR>(&ClothInitializeHost), &keepAlive)) {
    Log("[CLOTH] module lifetime unavailable; enhancement disabled");
    s_clothAutoEnabled.store(false);s_clothSquadAutoEnabled.store(false);return false;
  }
  s_clothWeightHookInstaller=ClothInstallWeightWriterMainThread;
  s_clothInputHookInstaller=ClothInstallInputTraceMainThread;
  s_clothContactJobInstaller=ClothInstallContactJobsMainThread;
  s_clothLayerInstaller=ClothInstallLayerOrderMainThread;
  s_clothElasticInstaller=ClothInstallElasticMainThread;
  s_clothDisplayInstaller=ClothInstallDisplayMainThread;
  s_clothFinishInstaller=ClothInstallFinishMainThread;
  const auto catalog=ClothLoadPreparedCatalog();
  const auto mode=eiem_cloth_source::Select(catalog,ClothWarmInstalledSource());
  const bool available=mode!=eiem_cloth_source::Mode::Disabled;
  if(mode==eiem_cloth_source::Mode::InstalledOnly)s_clothBoneCatalogSource="installed-only";
  s_clothAutoEnabled.store(available);
  s_clothSquadAutoEnabled.store(available);
  s_clothSource.store(mode,std::memory_order_release);
  Log("[MMD] cloth source=%s authored=%zu available=%d liveValidation=required",
      s_clothBoneCatalogSource,s_clothBoneCatalog.size(),int(available));
  return true;
}
