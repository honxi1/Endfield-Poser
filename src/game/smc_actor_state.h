#pragma once
#include "adapter_endfield/interaction_face_neutral.h"
// Independent SMC caches for the editor and up to four squad actors. The pose
// mutex protects registration and callbacks; thread-local scope selection is
// constant-time and never copies the large expression arrays per frame.
#define SMC_MAX_SLIDERS (SMC_NUM_MOUTH + 32)
#define SMC_MAX_REJECTED 64
#define SMC_SNAPSHOT_MAX 4096
struct SMCMotionFrame {
  bool active=false; void* animator=nullptr; float weights[(SMC_NUM_MOUTH + 32)]={};
  bool gazeCamera=false;float gazeStrength=1;
  void* eyes[2]={}; Quat eyeRotation[2]; bool eyeDriven[2]={};
  uint64_t generation=0;
  face_mixing::Settings settings;
  std::shared_ptr<const character_face::Profile> profile;
  std::array<float,character_face::MaxMorphs> expressions{};
  float fallbackWeights[(SMC_NUM_MOUTH + 32)]={};
  bool interaction=false;
  std::shared_ptr<const interaction_face::Neutral> interactionNeutral;
};
struct SMCActorState {
  struct EyelidCache {
    uint64_t generation=0,signature=0;
    const character_face::Profile *profile=nullptr;
    bool characterReady=false;
    std::shared_ptr<const interaction_face::Neutral> interactionNeutral;
    face_eyelid::Limits character,native,combined;
  } eyelids;
  poser_gaze::Context gaze;
  void *actor = nullptr, *root = nullptr;
  bool frozen = true;
  int revision = 0;
  std::vector<AllBone> bones;
  SMCAutomationPause automation;
  uint32_t retainedCore = 0;
  ~SMCActorState(){FreeGripHandle(retainedCore);}
  bool morphWeightProbed = false;
  bool fieldsDumped = false;
  bool allMorphsIsFloatArray = false;
  int allMorphsWeightOff = -1;
  char allMorphsClass[64] = "";
  void *smcCore = nullptr;
  void *confirmedSMC = nullptr;
  int frame = 0;
  volatile bool driving = false;
  bool smcOwnershipVerified = false;
  std::vector<SMCMorphBoneEntry> capturedExpression;
  void *capturedBuffer = nullptr;
  bool bigListCaptured = false;
  SMCFaceBone faceBones[SMC_MAX_FACE_BONES]{};
  SMCFaceBone faceRestPose[SMC_MAX_FACE_BONES]{};
  std::array<face_native::Reference,SMC_MAX_FACE_BONES> nativeReference{};
  int faceBoneCount = 0;
  bool faceBonesCaptured = false;
  bool faceBoneTouched[SMC_MAX_FACE_BONES] = {};
  bool faceBoneEvalOk = false;
  std::vector<face_geometry::Bone> faceNodes{};
  std::shared_ptr<const character_face::Profile> characterProfile{};
  character_face::Binding characterBinding{};
  uint64_t characterBindingGeneration=0;
  std::string characterModel{};
  face_mixing::Hierarchy faceHierarchy{};
  std::array<int,SMC_MAX_FACE_BONES> faceRegions=[] {
  std::array<int,SMC_MAX_FACE_BONES> regions;regions.fill(-1);return regions;
}();
  uint64_t faceGeneration=1;
  int faceBindingRevision=-1;
  bool mmdFaceMode=true;
  mmd_face_controls::State manualFace{};
  void **faceBoneRefs = nullptr;
  bool captureNeutral = false;
  int neutralFrames = 0;
  SMCFaceBone driveBase[SMC_MAX_FACE_BONES]{};
  bool driveBaseReady = false;
  float fitW[SMC_NUM_MOUTH + 32] = {};
  SMCFaceBone lastFacePoseBuf[SMC_MAX_FACE_BONES]{};
  bool lastFacePoseValid = false;
  bool wasFrozen = false;
  bool holdApplied = false;
  int boneIDToIdx[SMC_BONE_MAP_SIZE]{};
  int boneIDMapCount = 0;
  bool boneMapReady = false;
  SMCMouthShape mouthShapes[SMC_NUM_MOUTH] = {
    {"A", 299073642, -1, -1, -1, -1, -1, false},
    {"I", 1271943943, -1, -1, -1, -1, -1, false},
    {"U", 1701661734, -1, -1, -1, -1, -1, false},
    {"E", -781522180, -1, -1, -1, -1, -1, false},
    {"O", -348812070, -1, -1, -1, -1, -1, false},
};
  float mouthWeights[SMC_NUM_MOUTH] = {};
  bool mouthResolved = false;
  SMCExtraMorph extraMorphs[19] = {
    {"\xe3\x81\xbe\xe3\x81\xb0\xe3\x81\x9f\xe3\x81\x8d", "blink",
     {{"eye_thinkcloseeyes_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_thinkcloseeyes_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe7\xac\x91\xe3\x81\x84", "smile_eye",
     {{"eye_relax_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_relax_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe3\x82\xa6\xe3\x82\xa3\xe3\x83\xb3\xe3\x82\xaf", "wink_L",
     {{"eye_thinkcloseeyes_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     1, 0, 0},
    {"\xe3\x82\xa6\xe3\x82\xa3\xe3\x83\xb3\xe3\x82\xaf\xe5\x8f\xb3", "wink_R",
     {{"eye_thinkcloseeyes_a_R_ctrl", 0, -1, -1, -1, -1, false}},
     1, 0, 0},
    {"\xe3\x81\xaa\xe3\x81\x94\xe3\x81\xbf", "nagomi",
     {{"eye_relax_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_relax_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe3\x81\xb3\xe3\x81\xa3\xe3\x81\x8f\xe3\x82\x8a", "surprise_eye",
     {{"eye_relax_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_relax_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe4\xb8\x8a", "brow_up",
     {{"brow_offset_u_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_offset_u_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe4\xb8\x8b", "brow_down",
     {{"brow_offset_d_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_offset_d_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe6\x80\x92\xe3\x82\x8a", "brow_angry",
     {{"brow_attack_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_attack_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe5\x9b\xb0\xe3\x82\x8b", "brow_sad",
     {{"brow_relax_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_relax_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe3\x81\xab\xe3\x81\x93\xe3\x82\x8a", "brow_smile",
     {{"brow_relax_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_relax_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe3\x82\xa6\xe3\x82\xa3\xe3\x83\xb3\xe3\x82\xaf\xef\xbc\x92", "wink2_L",
     {{"eye_thinkcloseeyes_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     1, 0, 0},
    {"\xe3\x82\xa6\xe3\x82\xa3\xe3\x83\xb3\xe3\x82\xaf\xef\xbc\x92\xe5\x8f\xb3",
     "wink2_R",
     {{"eye_thinkcloseeyes_a_R_ctrl", 0, -1, -1, -1, -1, false}},
     1, 0, 0},
    {"\xef\xbd\xb3\xef\xbd\xa8\xef\xbe\x9d\xef\xbd\xb8\xef\xbc\x92\xe5\x8f\xb3",
     "wink2_R_half",
     {{"eye_thinkcloseeyes_a_R_ctrl", 0, -1, -1, -1, -1, false}},
     1, 0, 0},
    {"\xe6\x82\xb2\xe3\x81\x97\xe3\x81\x84", "sad_eye",
     {{"eye_relax_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_relax_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe7\x9c\x9f\xe9\x9d\xa2\xe7\x9b\xae", "serious",
     {{"brow_attack_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_attack_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe5\x89\x8d", "forward",
     {{"brow_offset_d_R_ctrl", 0, -1, -1, -1, -1, false},
      {"brow_offset_d_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe3\x81\x98\xe3\x83\xbc\xe3\x81\xa3", "stare",
     {{"eye_attack_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_attack_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
    {"\xe3\x81\xaf\xe3\x81\x85", "hau",
     {{"eye_thinkcloseeyes_a_R_ctrl", 0, -1, -1, -1, -1, false},
      {"eye_thinkcloseeyes_a_L_ctrl", 0, -1, -1, -1, -1, false}},
     2, 0, 0},
};
  bool extraMorphsResolved = false;
  void *smcRejected[SMC_MAX_REJECTED] = {};
  int smcRejectedCount = 0;
  int smcRejectStrikes = 0;
  void *smcCheckedInstance = nullptr;
  void *charBoneXforms[SMC_SNAPSHOT_MAX] = {};
  int charBoneXformCount = 0;
  int charBoneXformRev = -1;
  SRWLOCK motionFaceLock = SRWLOCK_INIT;
  SMCMotionFrame motionFaceMailbox{};
  SMCMotionFrame interactionFaceMailbox{};
  uint64_t interactionEvaluations=0, interactionMoving=0;
  SMCMotionFrame cameraFaceMailbox{};
  SMCMotionFrame motionFaceCurrent{};
  SMCMotionFrame bindingPreview{};
  ULONGLONG bindingPreviewDeadline=0;
  bool motionFaceSaved=false;
  bool motionSavedDriving=false;
  bool motionSavedBaseReady=false;
  void* motionSavedCore=nullptr;
  uint64_t motionSavedGeneration=0;
  float motionSavedWeights[SMC_MAX_SLIDERS]={};
  SMCFaceBone motionSavedBase[SMC_MAX_FACE_BONES]{};
  char smcReadStatus[128] = "";
};
static std::shared_ptr<SMCActorState> s_editorSMCPtr=std::make_shared<SMCActorState>();
#define s_editorSMC (*s_editorSMCPtr)
// A null override follows the current editor state, even after actor handoff.
static thread_local SMCActorState *s_activeSMC = nullptr;
static SMCActorState *SMCActiveState() {return s_activeSMC ? s_activeSMC : &s_editorSMC;}
static std::map<void*,SMCActorState*> s_retainedSMC; // Frozen/camera actors outside the editor.
static std::array<SMCActorState *,5> s_squadSMC{}; // 0..3 squad; 4 retained single playback
static bool s_editorSquadFrozen=false;
struct SMCActorScope {
  SMCActorState *previous;
  explicit SMCActorScope(SMCActorState *next):previous(s_activeSMC) {
    s_activeSMC = next ? next : &s_editorSMC;
  }
  ~SMCActorScope() { s_activeSMC=previous; }
};
static void *SMCAnimator() {return SMCActiveState()==&s_editorSMC?g_charAnimator:SMCActiveState()->actor;}
static void *SMCRoot() {return SMCActiveState()==&s_editorSMC?GetCharRootTransform():SMCActiveState()->root;}
namespace interaction_pose_service { static bool AutomaticFreeze(); }
static bool SMCBaseFrozen() {
  if(SMCActiveState()!=&s_editorSMC) return SMCActiveState()->frozen;
  // A local body grip must not hold a facial expression. The dedicated
  // interaction mailbox below controls only a valid, calibrated face.
  return s_editorSquadFrozen || (g_frozen && !interaction_pose_service::AutomaticFreeze());
}
static bool SMCFrameMatches(const SMCMotionFrame &f) {
  return f.active && f.animator==SMCAnimator() && f.generation==SMCActiveState()->faceGeneration;
}
// An interaction can drive the face without freezing the animator or any
// other actor. Publication and all SMC callbacks are under the pose mutex.
static bool SMCFrozen() {
  return SMCBaseFrozen() || SMCFrameMatches(SMCActiveState()->interactionFaceMailbox);
}
static poser_gaze::Context &SMCGazeContext() {return SMCActiveState()==&s_editorSMC?poser_gaze::editor:SMCActiveState()->gaze;}
static int SMCRevision() {return SMCActiveState()==&s_editorSMC?s_bonesRev:SMCActiveState()->revision;}
static const std::vector<AllBone> &SMCBones() {return SMCActiveState()==&s_editorSMC?s_allBones:SMCActiveState()->bones;}
static SMCAutomationPause &SMCAutomation() {return SMCActiveState()==&s_editorSMC?s_smcAutomation:SMCActiveState()->automation;}
static SMCActorState *SMCFindActor(void *core);
#define s_morphWeightProbed (SMCActiveState()->morphWeightProbed)
#define s_fieldsDumped (SMCActiveState()->fieldsDumped)
#define s_allMorphsIsFloatArray (SMCActiveState()->allMorphsIsFloatArray)
#define s_allMorphsWeightOff (SMCActiveState()->allMorphsWeightOff)
#define s_allMorphsClass (SMCActiveState()->allMorphsClass)
#define s_smcCore (SMCActiveState()->smcCore)
#define s_confirmedSMC (SMCActiveState()->confirmedSMC)
#define s_frame (SMCActiveState()->frame)
#define s_driving (SMCActiveState()->driving)
#define s_smcOwnershipVerified (SMCActiveState()->smcOwnershipVerified)
#define s_capturedExpression (SMCActiveState()->capturedExpression)
#define s_capturedLen (static_cast<int>(SMCActiveState()->capturedExpression.size()))
#define s_bigListCaptured (SMCActiveState()->bigListCaptured)
#define s_faceBones (SMCActiveState()->faceBones)
#define s_faceRestPose (SMCActiveState()->faceRestPose)
#define s_faceBoneCount (SMCActiveState()->faceBoneCount)
#define s_faceBonesCaptured (SMCActiveState()->faceBonesCaptured)
#define s_faceBoneTouched (SMCActiveState()->faceBoneTouched)
#define s_faceBoneEvalOk (SMCActiveState()->faceBoneEvalOk)
#define s_faceNodes (SMCActiveState()->faceNodes)
#define s_characterProfile (SMCActiveState()->characterProfile)
#define s_characterBinding (SMCActiveState()->characterBinding)
#define s_characterBindingGeneration (SMCActiveState()->characterBindingGeneration)
#define s_characterModel (SMCActiveState()->characterModel)
#define s_faceHierarchy (SMCActiveState()->faceHierarchy)
#define s_faceRegions (SMCActiveState()->faceRegions)
#define s_faceGeneration (SMCActiveState()->faceGeneration)
#define s_faceBindingRevision (SMCActiveState()->faceBindingRevision)
#define s_mmdFaceMode (SMCActiveState()->mmdFaceMode)
#define s_manualFace (SMCActiveState()->manualFace)
#define s_faceBoneRefs (SMCActiveState()->faceBoneRefs)
#define s_captureNeutral (SMCActiveState()->captureNeutral)
#define s_neutralFrames (SMCActiveState()->neutralFrames)
#define s_driveBase (SMCActiveState()->driveBase)
#define s_driveBaseReady (SMCActiveState()->driveBaseReady)
#define s_fitW (SMCActiveState()->fitW)
#define s_lastFacePoseBuf (SMCActiveState()->lastFacePoseBuf)
#define s_lastFacePoseValid (SMCActiveState()->lastFacePoseValid)
#define s_wasFrozen (SMCActiveState()->wasFrozen)
#define s_holdApplied (SMCActiveState()->holdApplied)
#define s_boneIDToIdx (SMCActiveState()->boneIDToIdx)
#define s_boneIDMapCount (SMCActiveState()->boneIDMapCount)
#define s_boneMapReady (SMCActiveState()->boneMapReady)
#define s_mouthShapes (SMCActiveState()->mouthShapes)
#define s_mouthWeights (SMCActiveState()->mouthWeights)
#define s_mouthResolved (SMCActiveState()->mouthResolved)
#define s_extraMorphs (SMCActiveState()->extraMorphs)
#define s_extraMorphsResolved (SMCActiveState()->extraMorphsResolved)
#define s_smcRejected (SMCActiveState()->smcRejected)
#define s_smcRejectedCount (SMCActiveState()->smcRejectedCount)
#define s_smcRejectStrikes (SMCActiveState()->smcRejectStrikes)
#define s_smcCheckedInstance (SMCActiveState()->smcCheckedInstance)
#define s_charBoneXforms (SMCActiveState()->charBoneXforms)
#define s_charBoneXformCount (SMCActiveState()->charBoneXformCount)
#define s_charBoneXformRev (SMCActiveState()->charBoneXformRev)
#define s_motionFaceLock (SMCActiveState()->motionFaceLock)
#define s_motionFaceMailbox (SMCActiveState()->motionFaceMailbox)
#define s_cameraFaceMailbox (SMCActiveState()->cameraFaceMailbox)
#define s_motionFaceCurrent (SMCActiveState()->motionFaceCurrent)
#define s_motionFaceSaved (SMCActiveState()->motionFaceSaved)
#define s_motionSavedDriving (SMCActiveState()->motionSavedDriving)
#define s_motionSavedBaseReady (SMCActiveState()->motionSavedBaseReady)
#define s_motionSavedCore (SMCActiveState()->motionSavedCore)
#define s_motionSavedGeneration (SMCActiveState()->motionSavedGeneration)
#define s_motionSavedWeights (SMCActiveState()->motionSavedWeights)
#define s_motionSavedBase (SMCActiveState()->motionSavedBase)
#define s_smcReadStatus (SMCActiveState()->smcReadStatus)
