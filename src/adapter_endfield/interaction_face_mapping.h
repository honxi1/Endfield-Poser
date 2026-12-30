#pragma once
#include "game/interaction_motion.h"
#include "math/mmd_face_bindings.h"

namespace interaction_face {
// Resolve VRM presets through the same per-model combinations and native
// fallback settings as VMD tracks. The sender already scales its expressions.
struct Tracks {
  struct Track {
    size_t slot;
    std::vector<mmd_face_bindings::Mapping> targets;
    std::optional<float> value;
  };
  std::vector<Track> tracks;
  float blushWeight=0;

  void bind(const interaction::Skeleton &skeleton, const character_face::Profile *profile,
            const std::vector<mmd_face_controls::Native> &catalog,
            const nlohmann::json &characters, const nlohmann::json &fixed) {
    static constexpr struct { const char *preset, *first, *second; } names[] = {
      {"blink",u8"まばたき",nullptr}, {"surprised",u8"びっくり",u8"上"}, {"sad",u8"困る",nullptr},
      {"aa",u8"あ",nullptr}, {"ih",u8"い",nullptr}, {"ou",u8"う",nullptr},
      {"ee",u8"え",nullptr}, {"oh",u8"お",nullptr},
      {"efSmile",u8"にっこり",u8"にこり"},
      {"efWinkL",u8"ウィンク",nullptr},{"efWinkR",u8"ウィンク右",nullptr}
    };
    tracks.clear();
    blushWeight=0;
    for (size_t slot=0; slot<skeleton.expressionCount; ++slot) {
      const std::string name=skeleton.expressions[slot].data();
      for (const auto &entry : names) if (name==entry.preset) {
        Track track{slot,{},{}};
        for (auto target : {entry.first,entry.second}) if (target)
          track.targets.push_back(mmd_face_bindings::Resolve(target,profile,catalog,characters,fixed));
        tracks.push_back(std::move(track));
        break;
      }
    }
  }
  void sample(const interaction::Frame &frame) {
    for (auto &track : tracks) track.value=frame.expressions[track.slot];
    blushWeight=frame.blushWeight;
  }
  template<class Frame,class Usable,class NativeReady>
  int apply(Frame &frame, float weight, Usable usable, NativeReady nativeReady) const {
    int mapped=0;
    for (const auto &track : tracks) {
      if (!track.value) continue; // An explicit zero is a release, not a missing channel.
      bool available=false;
      for (const auto &map : track.targets) {
        const bool calibrated=std::any_of(map.character.begin(),map.character.end(),
            [&](const auto &t){return t.index>=0 && usable(t.index);});
        if (!calibrated && !std::any_of(map.native.begin(),map.native.end(),
            [&](const auto &t){return t.index>=0 && nativeReady(t.index);})) continue;
        available=true;
        mmd_face_bindings::Apply(map,*track.value*weight,frame,usable);
      }
      if (available) ++mapped;
    }
    // Only add a material request to a face we already own. SMCBlushTick
    // supplies the user's master strength, style, gain, cap and restoration.
    // A stronger existing expression mapping must win over a touch.
    if (mapped && blushWeight>0 && nativeReady(blush::Channel) &&
        std::size(frame.weights)>blush::Channel) {
      auto &value=frame.weights[blush::Channel];
      value=(std::max)(value,mmd::Clamp(blushWeight*weight,0.f,1.f));
    }
    return mapped;
  }
};
} // namespace interaction_face
