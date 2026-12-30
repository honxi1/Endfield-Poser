#pragma once
#include "adapter_endfield/interaction_face_mapping.h"

// Called by interaction_pose_service on the admitted game callback only.
// SMC owns neutral evaluation, facial automation, eyelid limits and writes.
namespace interaction_face {
// Use object identity, not a name search, to join this actor's SMC slots
// to the full-body Avatar. The resulting calibration contains no handles.
inline std::shared_ptr<const Neutral> RecoverNeutral(const mmd::RetargetProfile &rig) {
  if(!s_characterProfile || !s_faceHierarchy.ready || s_faceHierarchy.count!=s_faceBoneCount ||
     rig.bones.size()!=s_allBones.size() || g_mmd.profileAnimator!=SMCAnimator() ||
     g_mmd.profileRevision!=s_bonesRev || s_faceBindingRevision!=s_bonesRev) return {};
  std::map<void*,int> slots;
  for(int i=0;i<int(s_allBones.size());++i) {
    auto *t=s_allBones[i].transform;
    if(t && !slots.emplace(t,i).second) return {};
  }
  std::vector<int> indices;
  for(int i=0;i<s_faceBoneCount;++i) {
    auto it=slots.find(s_faceRestPose[i].transform);
    if(it==slots.end()) return {};
    const int index=it->second,parent=rig.bones[index].parent;
    if(parent<0 || parent>=int(s_allBones.size()) || s_allBones[index].parentIdx!=parent ||
       s_allBones[index].parent!=s_allBones[parent].transform) return {};
    indices.push_back(index);
  }
  return FromAvatar(rig,*s_characterProfile,s_characterModel,s_faceNodes,s_faceHierarchy,indices);
}

struct Driver {
  Tracks tracks;
  std::weak_ptr<SMCActorState> owner;
  std::shared_ptr<const character_face::Profile> profile;
  std::shared_ptr<const Neutral> neutral;
  bool rejected=false;
  std::vector<SMCFaceBone> saved;
  uint64_t generation=0;
  int mapped=0;
  bool active=false;

  void release(bool restore) {
    auto state=owner.lock();
    if (active && state && state->faceGeneration==generation) {
      state->interactionFaceMailbox={};
      if (restore && state.get()==SMCActiveState() && !MmdOwnsCurrentActor()) {
        // Consume the lower-priority source immediately. If the body was
        // live, resume its native automation without waiting for a new job.
        SMCMotionConsume();
        if (!SMCFrozen()) SMCReleaseFreeze();
        if (!s_motionFaceCurrent.active && s_smcOwnershipVerified) {
          for (const auto &b : saved) if (UnityObjAlive(b.transform)) {
            MmdRawPose(b.transform,{b.px,b.py,b.pz},{b.rx,b.ry,b.rz,b.rw});
            if (g_transform_set_localScale) mmd_camera::Write(g_transform_set_localScale,b.transform,b.scale);
          }
          s_faceBoneEvalOk=false;
        }
      }
    }
    saved.clear();
    active=false;
    mapped=0;
  }

  void update(const interaction::Skeleton &skeleton,const interaction::Frame *pose,float weight,
              const mmd::RetargetProfile &rig) {
    if (!skeleton.expressionCount) return;
    if (SMCActiveState()!=s_editorSMCPtr.get() || !s_smcOwnershipVerified ||
        !s_faceBonesCaptured || !s_driveBaseReady || s_captureNeutral || s_faceBoneCount<=0) {
      release(false);
      return;
    }
    if (generation!=s_faceGeneration || owner.lock()!=s_editorSMCPtr || profile!=s_characterProfile) {
      release(true);
      if (!pose) return;
      generation=s_faceGeneration;
      owner=s_editorSMCPtr;
      profile=s_characterProfile;
      neutral.reset();
      rejected=false;
      if (profile && !s_characterBinding.ready) {
        neutral=RecoverNeutral(rig);
        rejected=!neutral;
        Log("[INTERACTION] face neutral=%s generation=%llu sampledError=%.5f avatarError=%.5f usable=%d",
            rejected?"rejected":"avatar",generation,s_characterBinding.error,
            neutral?neutral->binding.error:-1.f,neutral?neutral->binding.usableCount:0);
      }
      tracks.bind(skeleton,profile.get(),SMCManualCatalog(),g_mmd.faceSavedMappings,g_mmd.faceSavedNativeMappings);
    }
    if (rejected) return;
    if (pose) tracks.sample(*pose);
    SMCMotionFrame frame;
    frame.interaction=frame.active=true;
    frame.animator=SMCAnimator();
    frame.generation=generation;
    frame.profile=profile;
    frame.interactionNeutral=neutral;
    frame.settings=g_mmd.faceSettings;
    const auto &binding=neutral?neutral->binding:s_characterBinding;
    mapped=tracks.apply(frame,weight,[&](int id) {
      return profile && binding.ready && s_characterBindingGeneration==generation &&
             id>=0 && id<int(binding.usable.size()) && binding.usable[id];
    },SMCNativeChannelReady);
    if (!mapped) { release(true); return; }
    if (!active) {
      saved.reserve(s_faceBoneCount);
      for (int i=0;i<s_faceBoneCount;++i) {
        auto *t=s_faceRestPose[i].transform;
        if (!UnityObjAlive(t)) continue;
        const Vec3 p=GetBoneLocalPos(t);
        const Quat q=GetBoneLocalRot(t);
        saved.push_back({p.x,p.y,p.z,q.x,q.y,q.z,q.w,t,SMCFaceScale(t)});
      }
      if (saved.empty()) { mapped=0;return; }
      SMCActiveState()->interactionEvaluations=SMCActiveState()->interactionMoving=0;
      active=true;
      Log("[INTERACTION] MMD face begin generation=%llu mapped=%d bones=%d",generation,mapped,s_faceBoneCount);
    }
    SMCActiveState()->interactionFaceMailbox=std::move(frame);
  }
};
} // namespace interaction_face
