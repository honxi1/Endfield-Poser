#pragma once
#include "game/smc_morph.h"
#include "math/camera_face.h"

namespace camera_expression {
struct SavedBone {void *transform;Vec3 position;Quat rotation;};
struct State {
  std::vector<SavedBone> saved;
  void *owner=nullptr;
  uint64_t generation=0;
  bool enabled=true,active=false;
  int mapped=0;
  std::string status=u8"等待表情数据";
};
static State s_default;
static thread_local State *s_selected=nullptr;
static State &Current(){return s_selected?*s_selected:s_default;}
struct Scope {
  State *previous=s_selected;
  explicit Scope(State &state){s_selected=&state;}
  ~Scope(){s_selected=previous;}
};
static void Release() {
  if(!Current().active)return;
  SMCCameraFacePublish({});
  if(Current().owner==g_charAnimator&&Current().generation==s_faceGeneration&&!MmdOwnsCurrentActor())
    for(const auto &b:Current().saved)if(UnityObjAlive(b.transform)) {
      SetBoneLocalPos(b.transform,b.position);SetBoneLocalRot(b.transform,b.rotation);
    }
  Current().saved.clear();Current().owner=nullptr;Current().active=false;Current().mapped=0;Current().status=u8"已恢复原表情";
}
static bool Apply(const camera_face::Weights &weights) {
  if(!Current().enabled) {Release();return false;}
  if(Current().active&&(Current().owner!=g_charAnimator||Current().generation!=s_faceGeneration))Release();
  if(!s_faceBonesCaptured||!s_driveBaseReady||s_captureNeutral||s_faceBoneCount<=0) {
    Release();Current().status=u8"等待 MMD 面部基线";return false;
  }
  SMCMotionFrame frame;frame.active=true;frame.animator=g_charAnimator;frame.generation=s_faceGeneration;
  frame.profile=s_characterProfile;frame.settings=g_mmd.faceSettings;
  const auto controls=mmd_face_controls::Build(frame.profile.get(),SMCManualCatalog());
  Current().mapped=0;
  for(const auto &expression:camera_face::Map(weights)) {
    bool applied=false;
    for(const auto &alias:expression.aliases) {
      const auto spelling=character_face::MorphSpelling(alias);
      for(const auto &control:controls)if(character_face::MorphSpelling(control.name)==spelling) {
        const int id=control.morph,native=control.native;
        const bool calibrated=frame.profile&&s_characterBinding.ready&&s_characterBindingGeneration==s_faceGeneration&&
          id>=0&&id<int(s_characterBinding.usable.size())&&s_characterBinding.usable[id];
        const bool fixed=SMCNativeChannelReady(native);
        if(!calibrated&&!fixed)continue;
        if(calibrated)frame.expressions[id]=(std::max)(frame.expressions[id],expression.weight);
        if(fixed) {
          frame.weights[native]=face_geometry::Clamp(frame.weights[native]+expression.weight,0,1);
          if(!calibrated)frame.fallbackWeights[native]=face_geometry::Clamp(frame.fallbackWeights[native]+expression.weight,0,1);
        }
        applied=true;++Current().mapped;break;
      }
      if(applied)break;
    }
  }
  if(!Current().mapped) {Release();Current().status=u8"当前角色缺少可用的 MMD 表情映射";return false;}
  if(!Current().active) {
    Current().saved.clear();
    for(int i=0;i<s_faceBoneCount;++i)if(UnityObjAlive(s_faceBones[i].transform))
      Current().saved.push_back({s_faceBones[i].transform,GetBoneLocalPos(s_faceBones[i].transform),GetBoneLocalRot(s_faceBones[i].transform)});
    Current().owner=g_charAnimator;Current().generation=s_faceGeneration;Current().active=true;
  }
  SMCCameraFacePublish(frame);Current().status=u8"表情跟随（MMD 共用面部驱动）";return true;
}
} // namespace camera_expression
