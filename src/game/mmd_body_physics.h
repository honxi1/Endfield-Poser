#pragma once

// A live local body uses the same physical playback session as a VMD.
// Transport, visibility, props, camera, root motion and audio stay separate.
static void MmdRetainBodyObject(MmdSession &s,void *object) {
  if (object && il2cpp_gchandle_new && il2cpp_gchandle_free) {
    const uint32_t h=il2cpp_gchandle_new(object,false);
    if(h) s.references->handles.push_back(h);
  }
}
static void MmdCaptureOwner(MmdSession &s) {
  s.animator = g_charAnimator;
  s.root = GetCharRootTransform();
  s.revision = s_bonesRev;
  s.wasFrozen = g_frozen;
  s.freezeAccessories = g_freezeAccessories;
  s.animatorWasEnabled = g_animatorWasEnabled;
  s.references = std::make_shared<GripReferences>();
  MmdRetainBodyObject(s,s.animator);
  MmdRetainBodyObject(s,s.root);
}
static void MmdCaptureBody(MmdSession &s) {
  for (auto &b : s_allBones) {
    MmdRetainBodyObject(s,b.transform);
    s.transforms.push_back({b.transform, GetBoneLocalPos(b.transform),
                            GetBoneLocalRot(b.transform)});
  }
  s.accessories = s_accessoryBones;
  s.chains = s_accessoryChains;
  CollectIKComponents();
  std::set<void *> components;
  components.insert(g_charAnimator);
  components.insert(g_charAnimComp);
  components.insert(s_animatorMono);
  for (int i = 0; i < s_ikBipedCount; i++)
    components.insert(s_ikBiped[i]);
  for (int i = 0; i < s_ikGrounderCount; i++)
    components.insert(s_ikGrounder[i]);
  for (int i = 0; i < s_ikLookAtCount; i++)
    components.insert(s_ikLookAt[i]);
  for (int i = 0; i < s_ikDamperCount; i++)
    components.insert(s_ikDamper[i]);
  for (auto &b : s_accessoryBones)
    for (void *c : b.physicsComps)
      components.insert(c);
  for (void *c : components)
    if (LiveBehaviour(c)) {
      bool enabled=false;
      if(!ReadBehaviourEnabled(c,enabled)) continue;
      MmdRetainBodyObject(s,c);
      s.components.push_back({c,enabled});
    }
}
template<class Freeze>
static bool MmdBeginBodyPhysics(MmdSession &s,bool freezeCloth,bool preview,bool preserveCurrent,Freeze freeze) {
  if(!preserveCurrent) {
    g_freezeAccessories=freezeCloth;
    if(!preview && !freezeCloth) BeginActorCloth(s.root);
    if(g_frozen && !freezeCloth) SetAllPhysicsEnabled(true,true);
  }
  if(!g_frozen && !freeze()) return false;
  if(!preserveCurrent && freezeCloth) {
    CaptureAccessorySnapshot();
    SetAllPhysicsEnabled(false,true);
  }
  return true;
}
static void MmdPrepareSecondary(MmdSession &s,const mmd::RetargetProfile &profile) {
  if(poser_secondary::enabled)
    poser_secondary::Prepare(s.secondary,s.animator,poser_secondary::ModelKey(profile.model),s_allBones,s.transforms,MmdNow());
}
static void MmdUpdateAccessoryFreeze(bool freeze) {
  g_freezeAccessories=freeze;
  if(freeze) CaptureAccessorySnapshot();
  SetAllPhysicsEnabled(!freeze,true);
}
static void MmdRestoreComponents(const MmdSession &s) {
  for(const auto &c:s.components) MmdEnable(c.component,c.enabled);
}
static void MmdRestoreEditorPhysics(const MmdSession &s) {
  g_frozen=s.wasFrozen;
  g_freezeAccessories=s.freezeAccessories;
  g_animatorWasEnabled=s.animatorWasEnabled;
  s_accessoryBones=s.accessories;
  s_accessoryChains=s.chains;
}

// The source owns the pose cursor. A prepared pose is submitted once before
// the physics clock advances. Secondary bones use the exact same time base.
static void SubmitActorPhysics(const mmd::RetargetProfile &profile,ClothBoneGuard guard,
                             double seconds,uint64_t epoch,bool bodyMotion,mmd::Timeline *playback=nullptr,
                             MmdSession *body=nullptr,bool submitCloth=true) {
  if(submitCloth) ClothService(true,guard,seconds*30.);
  const bool held=submitCloth && g_clothPlaybackGate.Holding(1u,s_clothRequestGeneration);
  if(playback) playback->holdClock(held,MmdNow());
  const bool moving=!held && (!playback || playback->state==mmd::PlayState::Playing);
  if(submitCloth) ClothTurnSubmit(profile,s_allBones,seconds,epoch,moving,bodyMotion);
  if(body) poser_secondary::Tick(body->secondary,body->animator,poser_secondary::ModelKey(profile.model),
      s_allBones,body->transforms,MmdSimulationNow(),seconds,epoch,moving,bodyMotion);
}
