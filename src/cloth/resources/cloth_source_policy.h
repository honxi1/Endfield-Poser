#pragma once
#include <cstdint>

namespace eiem_cloth_source {
// Availability is established at startup. A live garment must still pass
// renderer, ownership and native adapter checks before a single write.
enum class Catalog { Rejected, IndexMismatch, Matched };
enum class Mode { Disabled, InstalledOnly, Matched };

constexpr Mode Select(Catalog catalog,bool installedReady) {
  if(catalog==Catalog::Matched)return Mode::Matched;
  return catalog==Catalog::IndexMismatch && installedReady ? Mode::InstalledOnly : Mode::Disabled;
}

// A prepared member may simply be waiting for another actor's first pose.
// Expire only an actual outstanding preparation, never the entire squad.
constexpr bool ExpireMember(Mode mode,bool failed,bool waiting,uint64_t elapsedMs) {
  return mode==Mode::InstalledOnly && (failed || (waiting && elapsedMs>=8000));
}

// Only already-validated, current-installation results may cross into the
// game callback when the authored table has been discarded.
template<class Generated>
bool InstalledResult(const Generated &result) {
  if(!result.rendererScopeKnown || result.liveRenderers.empty() ||
     result.sourceHash.size()!=64 || result.key.size()!=64 || result.sources.size()<2)return false;
  for(const auto &profile:result.profiles) {
    if(!profile)return false;
    const auto &p=profile->view;
    if(!p.runtimeGenerated || !p.prefabSha || result.sourceHash!=p.prefabSha ||
       (p.generatedLocal && !p.generatedLocal->runtimeGenerated))return false;
  }
  return true;
}
} // namespace eiem_cloth_source
