#pragma once
#include "math/character_face.h"

namespace interaction_face {
// A paused morph job can leave a blink in the sampled local Transforms.
// Rebuild an independent neutral for this grant only. Keep the live head
// frame, but take all face-local TRS from the already calibrated Avatar.
struct Neutral {
  std::vector<face_geometry::Bone> nodes;
  face_mixing::Hierarchy hierarchy;
  character_face::Binding binding;
};

inline std::shared_ptr<const Neutral> FromAvatar(
    const mmd::RetargetProfile &rig,const character_face::Profile &profile,
    const std::string &model,const std::vector<face_geometry::Bone> &nodes,
    const face_mixing::Hierarchy &sampled,const std::vector<int> &indices) {
  const int n=sampled.count,head=rig.roles[10];
  if(!sampled.ready || n<=0 || n>face_geometry::MaxBones || int(nodes.size())!=n ||
     indices.size()!=nodes.size() || head<0 || head>=int(rig.bones.size()) ||
     model.empty() || rig.model!=model || character_face::ModelKey(model)!=profile.key) return {};
  auto result=std::make_shared<Neutral>();
  result->nodes=nodes;
  face_mixing::Pose local;
  std::vector<Vec3> scales(n);
  std::vector<bool> used(rig.bones.size());
  std::array<bool,face_geometry::MaxBones> done{};
  for(int order=0;order<n;++order) {
    const int i=sampled.order[order];
    if(i<0 || i>=n || done[i]) return {};
    const int index=indices[i],parent=nodes[i].parent;
    if(index<0 || index>=int(rig.bones.size()) || index==head || used[index] ||
       parent!=sampled.parent[i] || parent < -1 || parent>=n || (parent>=0 && !done[parent])) return {};
    const auto &bone=rig.bones[index];
    if(!bone.calibrated || nodes[i].name.empty() || bone.name!=nodes[i].name ||
       bone.parent!=(parent<0?head:indices[parent]) ||
       !std::isfinite(Len(bone.localPos)) || !std::isfinite(Len(bone.localScale)) ||
       !std::isfinite(QuatLen(bone.localRot)) || std::fabs(QuatLen(bone.localRot)-1)>.001f) return {};
    local[i]={bone.localPos,NormQ(bone.localRot)};
    scales[i]=bone.localScale;
    auto &node=result->nodes[i];
    node.parentNeutral=parent<0?sampled.external[i]:result->nodes[parent].neutral;
    node.neutral=node.parentNeutral*mmd::TRS(local[i].position,local[i].rotation,scales[i]);
    for(float value:node.neutral.m) if(!std::isfinite(value)) return {};
    used[index]=done[i]=true;
  }
  result->hierarchy=face_mixing::BindHierarchy(result->nodes,local,scales);
  if(!result->hierarchy.ready) return {};
  result->binding=character_face::Bind(profile,model,result->nodes,result->hierarchy);
  if(!result->binding.ready || !std::isfinite(result->binding.error)) return {};
  return result;
}
} // namespace interaction_face
