#pragma once
// Application requests run under the pose lock on an admitted game callback.
// They return owned data and never perform network I/O.
#include "core/http_response.h"
#include "config.h"
#include "core/user_agreement.h"
#include "game/skeleton.h"
#include "game/freeze.h"
#include "game/external_hands.h"
#include "game/pose_library.h"
#include "game/pose_selection.h"
#include "game/interaction_pose_service.h"

static nlohmann::json ApiBones() {
  nlohmann::json arr = nlohmann::json::array();
  for (int i = 0; i < s_humanBoneCount; i++) {
    nlohmann::json o;
    o["i"] = i;
    o["name"] = s_humanBones[i].name;
    o["locked"] = s_humanBones[i].locked;
    if (s_humanBones[i].transform) {
      Vec3 p = GetBoneWorldPos(s_humanBones[i].transform);
      o["x"] = p.x; o["y"] = p.y; o["z"] = p.z;
      Quat lr = GetBoneLocalRot(s_humanBones[i].transform);
      Vec3 lp = GetBoneLocalPos(s_humanBones[i].transform);
      o["lrx"] = lr.x; o["lry"] = lr.y; o["lrz"] = lr.z; o["lrw"] = lr.w;
      o["lpx"] = lp.x; o["lpy"] = lp.y; o["lpz"] = lp.z;
      int pi = FindTransformIndex(
          g_transform_get_parent
              ? Invoke(g_transform_get_parent, s_humanBones[i].transform)
              : nullptr);
      o["parent"] = pi;
    } else {
      o["parent"] = -1;
    }
    arr.push_back(o);
  }
  return arr;
}

// ---- 处理一个请求 ----
static void HandlePoseRequest(poser::HttpResponse &c, const std::string &path,
                          const std::string &body) {
  if (!poser_agreement::Allowed() && path != "/api/status") {
    poser::HttpJson(c, {{"ok", false}, {"err", "agreement_required"},
      {"message", u8"请在游戏内打开 Poser 面板，阅读并确认用户协议后使用插件。"}}, 403);
    return;
  }

  if(poser_close::Closing()) {
    poser::HttpJson(c,{{"ok",false},{"error","Poser is closing"}},503);
    return;
  }
  constexpr char blenderPrefix[]="/api/blender/";
  if(path.rfind(blenderPrefix,0)==0) {
    const auto command=path.substr(sizeof(blenderPrefix)-1);
    const auto data=nlohmann::json::parse(body,nullptr,false);
    if(!data.is_object()) {
      poser::HttpJson(c,poser_blender::Error("Expected a JSON object"),400);
      return;
    }
    try {
      poser::HttpJson(c,poser_blender::Execute(command,data));
    } catch(const std::exception &e) {
      if(command=="begin")poser_blender::End();
      poser::HttpJson(c,poser_blender::Error(e.what()));
    }
    return;
  }

  const bool readOnly = path=="/" || path=="/index.html" || path=="/api/status" || path=="/api/actors/status" || path=="/api/mmd/status" || path=="/api/mmd/squad/status" || path=="/api/bones" || path=="/api/allbones" || path=="/api/face" || path=="/api/vision/profile" || ((path=="/api/pose" || path=="/api/hands") && body.empty());
  if(!readOnly&&!body.empty()) {
    auto request=nlohmann::json::parse(body,nullptr,false);
    if(request.is_object()&&request.contains("actor_key")&&request["actor_key"]!=g_curCharKey) {
      poser::HttpJson(c,{{"ok",false},{"err","editor_actor_changed"}},409);return;
    }
  }
  if(MmdOwnsCurrentActor() && !readOnly && path!="/api/hands") {
    poser::HttpJson(c, {{"ok",false},{"err","MMD playback owns this actor; stop playback before editing it"}},409);
    return;
  }

  if (path == "/" || path == "/index.html") {
    // 内嵌网页：画布骨骼小人 + 滑条 + 按钮
    extern const char *g_poserHtml;
    poser::HttpReply(c, "text/html; charset=utf-8", g_poserHtml);
    return;
  }
  if (path == "/api/status") {
    const auto &binding=interaction_pose_service::s_binding;
    const auto session=interaction_pose_service::ActiveBus().connected.load();
    const auto &solver=binding.local;
    std::string solverState;
    if(solver)solver->state.read(solverState);
    const bool current=session && session==binding.control.session;
    const auto &overlay=binding.overlay;
    const bool drawn=overlay.at>0 && interaction::Now()-overlay.at<.25;
    poser::HttpJson(c, {{"ok", true}, {"actor_key",g_curCharKey}, {"frozen", g_frozen},
                 {"local_solver",{{"active",bool(solver)},{"frames",solver?solver->frames.load():0u},
                     {"engine",solver && solver->engine},
                     {"engine_version",solver && solver->ready.load()?solver->engineVersion:""},
                     {"anchor_mask",solver?solver->anchors.load():0u},
                     {"switching",binding.restart.has_value()},
                     {"auto_frozen",binding.freeze.owned},
                     {"observer",solver && solver->observing.load()},
#ifndef POSER_DESKTOP_ONLY
                     {"vr_observer",solver && solver->observingVr.load()},
#endif
                     {"state",solverState},
                     {"foot_contacts",{binding.legs.feet[0].planted,binding.legs.feet[1].planted}},
                     {"foot_samples",binding.footStats.samples},{"peak_foot_xz_mm",binding.footStats.maxSlide*1000},
                     {"peak_foot_y_mm",binding.footStats.maxHeightError*1000}}},
                 {"interaction",{{"paired",!solver && session!=0},{"state",!session?"offline":current?binding.control.state:"pending"},
                     {"reason",current?binding.control.reason:""},{"receiving",current && binding.animator &&
                         binding.poseSession.displayed() && !binding.poseSession.releasing()},{"rig",binding.animator?binding.poseSession.rig():-1}}},
                 {"game_grab",{{"enabled",binding.animator && binding.control.grab && !binding.poseSession.releasing()},
                     {"visible",drawn?overlay.visible:0},{"draggable",drawn?overlay.draggable:0},
                     {"rig_joints",drawn?overlay.joints:0},{"camera",drawn?overlay.camera:"hidden"},
                     {"camera_age_ms",binding.view.at>0?(interaction::Now()-binding.view.at)*1000:-1.},
                     {"viewport",{binding.view.rect.x,binding.view.rect.y,binding.view.rect.width,binding.view.rect.height}},
                     {"focused",drawn && overlay.focused},{"alt",drawn && overlay.alt},{"cursor",drawn && overlay.cursor},
#ifndef POSER_DESKTOP_ONLY
                     {"vr_head",binding.vrFresh()},{"vr_tracked",binding.vrFresh() && binding.vrTracked},
                     {"vr_hand",binding.vrGrip.hand()},{"vr_starts",binding.vrStarts},
#endif
                     {"desktop_enabled",binding.desktop.enabled},{"desktop_view",binding.desktop.cameraActive},
                     {"desktop_online",binding.desktop.online},{"desktop_tracked",binding.desktop.tracking},
                     {"desktop_hand",binding.desktop.hands.hand()},{"desktop_touches",binding.desktop.touches},
                     {"desktop_holds",binding.desktop.holds},
                     {"max_handles",binding.maxHandles},{"starts",binding.grabStarts}}},
                 {"interaction_face",{{"active",binding.face.active},{"channels",binding.timeline.skeleton.expressionCount},
                     {"neutral",binding.face.rejected?"rejected":!binding.face.active?"inactive":binding.face.neutral?"avatar":"sampled"},
                     {"usable",binding.face.neutral?binding.face.neutral->binding.usableCount:s_characterBinding.usableCount},
                     {"mapped",binding.face.mapped},{"evaluations",SMCActiveState()->interactionEvaluations},
                     {"non_neutral",SMCActiveState()->interactionMoving}}},
                 {"agreement_required", !poser_agreement::Allowed()},
                 {"agreement_revision", poser_agreement::kRevision},
                 {"bones", s_humanBoneCount},
                 {"bones_rev", s_bonesRev},
                 {"selected", g_selectedBone},
                 {"freeze_accessories", g_freezeAccessories}});
    return;
  }
  if(path=="/api/actors/status") {
    nlohmann::json actors=nlohmann::json::array();
    for(auto &entry:s_mmdPlayers.all()) {
      auto &m=*entry.second;if(m.actorKey.empty())continue;
      actors.push_back({{"actor_key",m.actorKey},{"editing",&m==s_selectedMmd},
        {"frozen",&m==s_selectedMmd?g_frozen:m.context&&m.context->frozen},
        {"active",m.session.active},{"preview",m.preview},{"state",int(m.timeline.state)},
        {"seconds",m.timeline.seconds},{"file",m.file},{"calibrated",m.profile.valid()},
        {"lock_game_movement",m.lockGameMovement},{"movement_locked",m.session.movement&&m.session.movement->active()}});
    }
    poser::HttpJson(c,{{"ok",true},{"editor_actor",g_curCharKey},{"actors",actors},
      {"music_owner",g_mmdShared.musicBinding.key},{"camera_owner",g_mmdShared.cameraBinding.key}});return;
  }
  if (path == "/api/bones") {
    poser::HttpJson(c, {{"ok", true}, {"actor_key",g_curCharKey}, {"bones", ApiBones()}});
    return;
  }
  if (path == "/api/mmd/squad/status") {
    auto &s=g_squad;nlohmann::json slots=nlohmann::json::array();
    for(int i=0;i<4;++i) {
      auto &slot=s.slots[i];auto *a=s.actors[i].get();
      ClothActorScope clothScope(unsigned(i)+1);
      s_collisionInspect.store(true);
      const auto cloth=CollisionGetUi();
      slots.push_back({{"slot",i+1},{"enabled",slot.enabled},{"member",slot.member},
        {"ready",s.roster.members[i].animator!=nullptr},{"file",slot.file},{"status",slot.status},
        {"calibrated",slot.calibrated},{"calibration",slot.calibration},
        {"active",a!=nullptr},{"bones",a?a->bones.size():0},
        {"terrain_status",a?a->saved.terrain.status:""},{"terrain_root",a?a->saved.terrain.rootOffset:0},
        {"terrain_contacts",a?a->saved.terrain.contacts:0},
        {"cloth_active",s_cloth.active},{"cloth_failed",s_cloth.failed},
        {"cloth_preparing",cloth.autoPreparing},{"cloth_restoring",s_cloth.releasing||cloth.boneRestoring},
        {"cloth_authored",cloth.authoredApplied},{"cloth_connections",cloth.autoConnectionsApplied},
        {"cloth_skin",cloth.autoSkinApplied},{"cloth_partial",cloth.autoPartialApplied},
        {"cloth_preserved",cloth.autoPreserved},{"cloth_issue",cloth.boneIssue},
        {"face_ready",a&&a->face&&a->face->smcOwnershipVerified},
        {"face_neutral_source",a&&a->face&&a->face->faceBonesCaptured?"sampled":"pending"},
        {"offset",{slot.offset.x,slot.offset.y,slot.offset.z}}});
    }
    poser::HttpJson(c,{{"active",s.active},{"pending",s.pending.active},{"loading",s.loading},
      {"state",int(s.timeline.state)},{"frame",s.timeline.seconds*30},{"last_frame",s.timeline.duration*30},
      {"status",s.status},{"roster_status",poser_squad::status},{"roster_valid",s.roster.valid},
      {"terrain_enabled",s.terrain.enabled},{"auto_scale",s.autoScale},{"gaze_camera",s.gazeCamera},
      {"cloth_enhancement_enabled",s_clothSquadAutoEnabled.load()},
      {"origin",{s.anchor.origin.x,s.anchor.origin.y,s.anchor.origin.z}},{"slots",slots}});
    return;
  }
  if (path == "/api/mmd/status") {
    auto &m=g_mmd;
    s_collisionInspect.store(true);
    const auto enhancement=CollisionGetUi();
    nlohmann::json clothDetails=nlohmann::json::array();
    for(int n=0;n<s_cloth.count;++n) {
      const auto &i=s_cloth.instances[n];
      clothDetails.push_back({{"name",i.name},{"phase",int(i.startup.phase)},
        {"status",i.startup.reason},{"weight",i.last.weight},{"animation_pose_ratio",i.last.ratio},
        {"running",i.last.state.running},{"active",i.last.state.active},
        {"culled",i.last.state.culled},{"skirt",i.skirt}});
    }
    poser::HttpJson(c, {{"active",m.session.active},{"actor_key",m.actorKey},{"music_owner",g_mmdShared.musicBinding.key},{"camera_owner",g_mmdShared.cameraBinding.key},{"loading",m.loading},{"preview",m.preview},
      {"state",int(m.timeline.state)},{"frame",m.timeline.seconds*30.},
      {"last_frame",m.timeline.duration*30},{"speed",m.timeline.speed},{"loop",m.timeline.loop},
      {"camera_keys",MmdCameraKeys().size()},{"camera_file",m.cameraFile},
      {"camera_enabled",m.cameraSettings.enabled},{"camera_origin",int(m.cameraSettings.origin)},
      {"camera_offset",{m.cameraSettings.offset.x,m.cameraSettings.offset.y,m.cameraSettings.offset.z}},
      {"camera_ready",mmd_camera::ready},{"camera_status",std::string(mmd_camera::status.load())},
      {"camera_callback_age",mmd_camera::lastCallback < 0 ? -1.0 : MmdNow()-mmd_camera::lastCallback},
      {"camera_applied",mmd_camera::applied.load()},{"camera_restore_pending",!mmd_camera::desiredActive.load()&&mmd_camera::restorePending.load()},
      {"camera_sequence",mmd_camera::lastSequence.load()},{"camera_source_frame",mmd_camera::sourceFrame.load()},
      {"camera_repeated_samples",mmd_camera::repeatedFrames.load()},{"camera_driver_paused",mmd_camera::driverPaused.load()},
      {"camera_focus_ready",mmd_camera::focusOffset!=0},{"camera_focus_active",mmd_camera::focusActive.load()},
      {"camera_focus_distance",mmd_camera::focusDistance.load()},
      {"camera_settings",mmd::WriteCameraSettings(m.cameraSettings)},
      {"hotkey_target",g_mmdSquadBridge.hotkeyTarget&&g_mmdSquadBridge.hotkeyTarget()?"squad":"single"},
      {"in_place",m.inPlace},{"scale",m.scale},{"status",m.status},
      {"auto_scale",m.autoScale},{"terrain_enabled",m.terrain.enabled},
      {"terrain_status",m.session.terrain.status},{"terrain_root",m.session.terrain.rootOffset},
      {"terrain_contacts",m.session.terrain.contacts},{"terrain_queries",m.session.terrain.queries},
      {"gaze_camera",m.gazeCamera},{"gaze_strength",m.gazeStrength},
      {"cloth_enhancement",{{"enabled",ClothEnhancementEnabled()},
        {"configured",ClothEnhancementSetting().load()},
        {"preparing",enhancement.autoPreparing},{"restoring",enhancement.boneRestoring},
        {"authored",enhancement.authoredApplied},{"connections",enhancement.autoConnectionsApplied},
        {"skin",enhancement.autoSkinApplied},{"partial",enhancement.autoPartialApplied},
        {"preserved",enhancement.autoPreserved},{"catalog",enhancement.catalogCount},
        {"source",enhancement.catalogSource},{"issue",enhancement.boneIssue},
        {"geometry",s_collisionGeometry.load()},{"ribbon_damping",s_clothRibbonDamping.load()},
        {"verbose_diagnostics",s_clothVerboseDiagnostics.load()}}},
      {"cloth_mode","native"},{"cloth_requested",s_clothRequested},
      {"interaction_cloth",{{"active",s_ClothActorRequest.Get().live.active()},
        {"mmd_physics",interaction_pose_service::LocalPhysics()},
        {"preparing",interaction_pose_service::s_binding.preparing},
        {"reason",s_ClothActorRequest.Get().preparationReason},
        {"secondary_active",interaction_pose_service::LocalPhysics() &&
            bool(interaction_pose_service::s_binding.physics->secondary.driver)},
        {"pose_samples",s_ClothActorRequest.Get().live.poses}}},
      {"cloth_inertia",{{"enabled",s_clothTurnEnabled},{"boundary",s_clothSurfaceHook},
        {"hair",s_clothTurn.hair},{"tail",s_clothTurn.tail},{"clothing",s_clothTurn.clothing},
        {"accessories",s_clothTurn.accessories},{"fault",s_clothTurn.fault},
        {"force_submissions",s_clothTurn.submissions},{"peak_force",s_clothTurn.peakForce},
        {"verified",s_clothTurn.readbacks},{"readback_failures",s_clothTurn.readbackFailures},
        {"status",s_clothTurn.status}}},
      {"cloth_active",s_cloth.active},{"cloth_failed",s_cloth.failed},
      {"cloth_restore_pending",s_cloth.releasing || (!s_clothRequested && s_cloth.active)},
      {"cloth_hip_radius",s_skirtHipRadiusDelta.load()},{"cloth_details",clothDetails},
      {"freeze_cloth",m.freezeCloth},
      {"calibration",m.calibrationStatus},
      {"avatar_calibration_error",s_mmdCalibrationDetail},
      {"character_ready",MmdCharacterReady()},
      {"source_rig",m.rig.name},{"source_preset",m.sourcePreset},
        {"ik_mode",int(m.ikMode)},{"pmx_reference",m.reference},
        {"motion_amplitude",mmd::AmplitudeJson(m.amplitude)},
      {"leg_ik_left",m.session.active && !m.preview && m.mapper.output.legIkActive[0]},
      {"leg_ik_right",m.session.active && !m.preview && m.mapper.output.legIkActive[1]},
      {"rig_bones",m.rig.bones.size()},
      {"adaptation",mmd::AdaptationJson(m.adaptation,m.sourcePreset,m.ikMode)},
      {"adaptation_file",m.adaptationFile},
      {"music_file",m.musicFile},{"music_enabled",m.musicEnabled},
      {"music_playing",m.audio.running()},{"music_offset",m.musicOffset},
      {"music_volume",m.musicVolume},{"music_error",m.musicError},
      {"music_duration",m.audio.clip() ? m.audio.clip()->duration() : 0},
      {"game_frame_sync",g_frameDiagnostics.gameDriven},
      {"frame_source",g_frameDiagnostics.source},
      {"game_thread",g_frameGameThreadId.load()},{"play_pending",s_mmdStartRequest.active},
      {"update_hz",g_frameDiagnostics.hz},{"max_gap_ms",g_frameDiagnostics.maxGapMs},
      {"max_update_ms",g_frameDiagnostics.maxCostMs},{"busy_skips",g_frameDiagnostics.busy},
      {"calibrated",m.profileAnimator == g_charAnimator &&
                       m.profileRevision == s_bonesRev && m.profile.valid()},
      {"model",CurrentCharModelKey()},{"file",m.file},{"report",m.report},
      {"hidden_props",m.session.active ? m.session.props.size() : 0},
      {"smc_ready",SMCSectionReady()},{"bone_tracks",m.clip.bones.size()},
      {"smc_owner_verified",s_smcOwnershipVerified},
      {"face_neutral_source",s_faceBonesCaptured?"sampled":"pending"},
      {"native_face_paused",s_smcAutomation.confirmed},
      {"face_mode","character"},{"face_fallback",m.faceSettings.fallback},
      {"face_strength",m.faceSettings.strength},{"face_regions",face_mixing::Write(m.faceSettings)["regions"]},
      {"face_profile",m.characterFace?m.characterFace->key:""},
      {"face_profile_ready",s_characterBinding.ready},{"face_profile_matched",s_characterBinding.matched},
      {"face_profile_usable",s_characterBinding.usableCount},{"face_profile_error",s_characterBinding.error},
      {"face_library_count",m.faceLibrary.size()},{"face_library_loading",m.faceLibraryLoading},
      {"face_library_error",m.faceLibraryError},
      {"morph_tracks",m.clip.morphs.size()}});
    return;
  }
  if(path=="/api/face") {
    nlohmann::json bones=nlohmann::json::array(),missing=nlohmann::json::array();
    nlohmann::json expressions=nlohmann::json::array(),native=nlohmann::json::array();
    const auto &face=s_motionFaceCurrent;
    const auto *neutral=SMCMotionActive()?face.interactionNeutral.get():nullptr;
    const auto &nodes=neutral?neutral->nodes:s_faceNodes;
    const auto &calibration=neutral?neutral->binding:s_characterBinding;
    if(face.profile)for(int i=0;i<int(face.profile->morphs.size());++i)
      if(face.expressions[i]!=0)expressions.push_back({{"name",face.profile->morphs[i].name},{"weight",face.expressions[i]}});
    for(int i=0;i<SMC_NUM_MOUTH+s_extraMorphCount;++i)
      if(face.weights[i]!=0||face.fallbackWeights[i]!=0)
        native.push_back({{"name",SMCSliderLabel(i)},{"weight",face.weights[i]},{"fallback",face.fallbackWeights[i]}});
    for(int i=0;i<int(nodes.size());++i) {
      const auto &b=nodes[i];auto v=b.neutral.position();
      bones.push_back({{"name",b.name},{"parent",b.parent},{"position",{v.x,v.y,v.z}},
        {"region",s_faceRegions[i]},{"matrix",b.neutral.m}});
      if(i<s_faceBoneCount) {
        const auto &rest=s_faceRestPose[i],&evaluated=s_faceBones[i];
        bones.back()["neutral_local"]={rest.px,rest.py,rest.pz};
        bones.back()["neutral_rotation"]={rest.rx,rest.ry,rest.rz,rest.rw};
        if(neutral) {
          const auto &ref=neutral->hierarchy.rest[i];
          bones.back()["neutral_local"]={ref.position.x,ref.position.y,ref.position.z};
          bones.back()["neutral_rotation"]={ref.rotation.x,ref.rotation.y,ref.rotation.z,ref.rotation.w};
        }
        const auto scale=neutral?neutral->hierarchy.scale[i]:rest.scale;
        bones.back()["neutral_scale"]={scale.x,scale.y,scale.z};
        bones.back()["evaluated_scale"]={evaluated.scale.x,evaluated.scale.y,evaluated.scale.z};
        bones.back()["evaluated_local"]={evaluated.px,evaluated.py,evaluated.pz};
        bones.back()["evaluated_rotation"]={evaluated.rx,evaluated.ry,evaluated.rz,evaluated.rw};
      }
    }
    if(s_characterProfile)for(int i=0;i<int(calibration.slots.size())&&i<int(s_characterProfile->bones.size());++i)
      if(calibration.slots[i]<0)missing.push_back(s_characterProfile->bones[i].name);
    poser::HttpJson(c,{{"model",CurrentCharModelKey()},{"generation",s_faceGeneration},{"ready",calibration.ready},
      {"neutral_source",neutral?"avatar":s_faceBonesCaptured?"sampled":"pending"},
      {"error",calibration.error},{"sampled_error",s_characterBinding.error},{"usable",calibration.usableCount},
      {"status",calibration.status},{"bones",bones},{"missing",missing},
      {"motion",{{"active",SMCMotionActive()},{"evaluated",s_faceBoneEvalOk},
        {"profile",face.profile?face.profile->key:""},{"settings",face_mixing::Write(face.settings)},
        {"expressions",expressions},{"native",native}}},
      {"gaze",{{"model",poser_gaze::editor.modelKey},{"pmx_reference",poser_gaze::binding.pmxReference},
        {"estimated_limits",poser_gaze::binding.estimatedLimits},{"settings",eye_gaze::WriteProfile(poser_gaze::ProfileFor())}}}});return;
  }
  if (path == "/api/allbones") {
    // 全骨骼（含手指/配饰等），供 Blender 桥接构建完整 Armature
    nlohmann::json arr = nlohmann::json::array();
    for (size_t i = 0; i < s_allBones.size(); i++) {
      nlohmann::json o;
      o["i"] = (int)i;
      o["name"] = s_allBones[i].name;
      o["parent"] = s_allBones[i].parentIdx;
      if (s_allBones[i].transform) {
        Vec3 p = GetBoneWorldPos(s_allBones[i].transform);
        o["x"] = p.x; o["y"] = p.y; o["z"] = p.z;
        Quat lr = GetBoneLocalRot(s_allBones[i].transform);
        Vec3 lp = GetBoneLocalPos(s_allBones[i].transform);
        o["lrx"] = lr.x; o["lry"] = lr.y; o["lrz"] = lr.z; o["lrw"] = lr.w;
        o["lpx"] = lp.x; o["lpy"] = lp.y; o["lpz"] = lp.z;
      }
      arr.push_back(o);
    }
    poser::HttpJson(c, {{"ok", true}, {"rev", s_bonesRev}, {"bones", arr}});
    return;
  }
  // 外部手部姿态（实验）：摄像头端的视觉识别把双手 21 个关键点发进来。
  // 只用到方向，所以归一化坐标也能直接喂；先发一次 reset 做标定。
  if (path == "/api/hands") {
    auto accepted=body.empty()?true:external_hands::Submit(body);
    auto response=external_hands::Status();response["ok"]=accepted;
    poser::HttpJson(c,response);
    return;
  }
  if (path == "/api/vision/profile") {
    auto *cameraTarget=external_hands::DesiredTarget();
    external_hands::StateScope cameraState(cameraTarget?*cameraTarget:external_hands::Current());
    if(cameraTarget&&cameraTarget->identity!=g_charAnimator&&!cameraTarget->actor) {
      poser::HttpJson(c,{{"ok",false},{"pending",true},{"error","Waiting for camera target calibration"}});return;
    }
    auto profile=external_hands::Current().actor?external_hands::Current().mapper.profile():MmdCurrentProfile();
    if (!external_hands::Current().actor) {
      if(g_mmd.profileAnimator==g_charAnimator && g_mmd.profileRevision==s_bonesRev && g_mmd.profile.valid())
        profile=g_mmd.profile;
      else if(!MmdLoadCalibration(profile)) {
        // Avatar metadata must be read on the game thread, never this HTTP worker.
        static void *requestedActor=nullptr;static int requestedRevision=-1;
        if(!MmdOwnsPose() && !g_mmd.preview && !MmdSquadBusy() &&
           (requestedActor!=g_charAnimator || requestedRevision!=s_bonesRev)) {
          requestedActor=g_charAnimator;requestedRevision=s_bonesRev;g_mmd.calibrateRequested=true;
        }
        poser::HttpJson(c, {{"ok",false},{"pending",g_mmd.calibrateRequested},
          {"error",g_mmd.calibrateRequested?"Waiting for game-thread MMD calibration":
            std::string("MMD target calibration unavailable: ")+s_mmdCalibrationDetail}});return;
      }
    }
    if(!external_hands::Current().actor) {
      void *root=GetCharRootTransform();
      if(!root||!UnityObjAlive(root)) {poser::HttpJson(c,{{"ok",false},{"error","Character root unavailable"}});return;}
      const Vec3 up=Conj(GetBoneWorldRot(root))*Vec3{0,1,0};
      if(!mmd::CalibrationTPoseValid(profile,up)&&!mmd::MakeCalibrationTPose(profile,up)) {
        poser::HttpJson(c,{{"ok",false},{"error","MMD reference pose incomplete"}});return;
      }
    }
    nlohmann::json bones=nlohmann::json::array();
    for(const auto &b:profile.bones)bones.push_back({{"name",b.name},{"parent",b.parent},{"role",b.role},
      {"pos",{b.localPos.x,b.localPos.y,b.localPos.z}},{"rot",{b.localRot.x,b.localRot.y,b.localRot.z,b.localRot.w}},
      {"scale",{b.localScale.x,b.localScale.y,b.localScale.z}},{"calibrated",b.calibrated}});
    poser::HttpJson(c,{{"ok",true},{"model",profile.model},{"fingerprint",profile.fingerprint},
      {"revision",external_hands::Current().actor?external_hands::Current().revision:s_bonesRev},{"bones",bones}});
    return;
  }
  if (path == "/api/select") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    int i = j.value("i", -1);
    if (i >= 0 && i < s_humanBoneCount)
      SelectTransform(s_humanBones[i].transform, s_humanBones[i].name);
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  if (path == "/api/freeze") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    bool acc = j.value("accessories", g_freezeAccessories);
    if (acc != g_freezeAccessories) {
      if(interaction_pose_service::AutomaticFreeze())
        interaction_pose_service::s_binding.physics->freezeAccessories=acc;
      g_freezeAccessories = acc;
      if (g_frozen) {
        if (acc) {
          if (s_accessoryChains.empty())
            RebuildAccessories();
          if (interaction_pose_service::LocalPhysics()) CaptureAccessorySnapshot();
          SetAllPhysicsEnabled(false);
        } else {
          SetAllPhysicsEnabled(true);
        }
      }
    }
    bool on = j.value("on", !g_frozen);
    if (on) {
      if (!g_frozen)
        FreezeCharacter();
    } else {
      if (g_frozen)
        UnfreezeCharacter();
    }
    poser::HttpJson(c, {{"ok", true}, {"frozen", g_frozen},
                 {"freeze_accessories", g_freezeAccessories}});
    return;
  }
  if (path == "/api/tpose") {
    ApplyTPose();
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  if (path == "/api/refresh") {
    RefreshCharacterBones();
    poser::HttpJson(c, {{"ok", true}, {"bones", s_humanBoneCount}});
    return;
  }
  if (path == "/api/reset") {
    ApplyPoseSnapshot();
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  if (path == "/api/setrot") {
    // 增量旋转：绕骨局部轴 {axis} 转 d 度
    auto j = nlohmann::json::parse(body, nullptr, false);
    int i = j.value("i", -1);
    int axis = j.value("axis", 0);
    float d = j.value("d", 0.0f);
    if (i >= 0 && i < s_humanBoneCount && !s_humanBones[i].locked) {
      const float kD2R = 3.14159265f / 180.0f;
      Vec3 axs[3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
      Quat cur = GetBoneLocalRot(s_humanBones[i].transform);
      SetBoneLocalRot(s_humanBones[i].transform,
                      NormQ(Quat::AxisAngle(axs[axis], d * kD2R) * cur));
    }
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  if (path == "/api/setpos") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    int i = j.value("i", -1);
    if (i >= 0 && i < s_humanBoneCount && !s_humanBones[i].locked) {
      Vec3 p = GetBoneLocalPos(s_humanBones[i].transform);
      if (j.contains("x")) p.x = j["x"];
      if (j.contains("y")) p.y = j["y"];
      if (j.contains("z")) p.z = j["z"];
      SetBoneLocalPos(s_humanBones[i].transform, p);
    }
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  if (path == "/api/setbonerot") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    int i = j.value("i", -1);
    if (i >= 0 && i < s_humanBoneCount && !s_humanBones[i].locked &&
        j.contains("q")) {
      Quat q{0, 0, 0, 1};
      const auto &qq = j["q"];
      if (qq.is_array() && qq.size() >= 4) {
        q.x = qq[0].get<float>();
        q.y = qq[1].get<float>();
        q.z = qq[2].get<float>();
        q.w = qq[3].get<float>();
      }
      SetBoneLocalRot(s_humanBones[i].transform, NormQ(q));
    }
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  if (path == "/api/pose") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    if (j.contains("pose")) {
      int applied = 0;
      for (auto &e : j["pose"]) {
        if (!e.is_object())
          continue;
        void *tr = nullptr;
        bool locked = false;
        if (e.contains("n")) {
          // 按名字匹配全骨骼（Blender 桥接主路径，含手指/配饰）
          std::string nm = e["n"].get<std::string>();
          for (size_t k = 0; k < s_allBones.size(); k++) {
            if (strcmp(s_allBones[k].name, nm.c_str()) == 0) {
              tr = s_allBones[k].transform;
              for (int h = 0; h < s_humanBoneCount; h++) {
                if (strcmp(s_humanBones[h].name, nm.c_str()) == 0) {
                  locked = s_humanBones[h].locked;
                  break;
                }
              }
              break;
            }
          }
        } else if (e.contains("i")) {
          int i = e.value("i", -1);
          if (i >= 0 && i < s_humanBoneCount) {
            tr = s_humanBones[i].transform;
            locked = s_humanBones[i].locked;
          }
        }
        if (!tr || locked)
          continue;
        if (e.contains("q")) {
          Quat q{0, 0, 0, 1};
          const auto &qq = e["q"];
          if (qq.is_array() && qq.size() >= 4) {
            q.x = qq[0].get<float>();
            q.y = qq[1].get<float>();
            q.z = qq[2].get<float>();
            q.w = qq[3].get<float>();
          }
          SetBoneLocalRot(tr, NormQ(q));
        }
        if (e.contains("p")) {
          Vec3 p{0, 0, 0};
          const auto &pp = e["p"];
          if (pp.is_array() && pp.size() >= 3) {
            p.x = pp[0].get<float>();
            p.y = pp[1].get<float>();
            p.z = pp[2].get<float>();
          }
          SetBoneLocalPos(tr, p);
        }
        applied++;
      }
      poser::HttpJson(c, {{"ok", true}, {"applied", applied}});
      return;
    }
    // 返回当前姿势（整姿，供 Blender 同步）：全骨骼（含手指/配饰），按名匹配
    nlohmann::json arr = nlohmann::json::array();
    for (size_t i = 0; i < s_allBones.size(); i++) {
      if (!s_allBones[i].transform)
        continue;
      Quat q = GetBoneLocalRot(s_allBones[i].transform);
      Vec3 p = GetBoneLocalPos(s_allBones[i].transform);
      arr.push_back({{"n", s_allBones[i].name},
                     {"q", {q.x, q.y, q.z, q.w}},
                     {"p", {p.x, p.y, p.z}}});
    }
    poser::HttpJson(c, {{"ok", true}, {"pose", arr}});
    return;
  }
  if (path == "/api/drag") {
    // 拖拽关节点：旋转其父骨，让 骨i 在面板平面(世界XY)对准 (wx,wy)
    auto j = nlohmann::json::parse(body, nullptr, false);
    int i = j.value("i", -1);
    float wx = j.value("wx", 0.0f), wy = j.value("wy", 0.0f);
    if (i >= 0 && i < s_humanBoneCount && !s_humanBones[i].locked) {
      void *t = s_humanBones[i].transform;
      void *parent =
          g_transform_get_parent ? Invoke(g_transform_get_parent, t) : nullptr;
      if (parent) {
        Vec3 pj = GetBoneWorldPos(t);
        Vec3 pp = GetBoneWorldPos(parent);
        float curA = atan2f(pj.y - pp.y, pj.x - pp.x);
        float tgtA = atan2f(wy - pp.y, wx - pp.x);
        float da = tgtA - curA;
        if (fabsf(da) > 1e-4f)
          ApplyWorldRotDelta(parent, Quat::AxisAngle(Vec3{0, 0, 1}, da));
      }
    }
    poser::HttpJson(c, {{"ok", true}});
    return;
  }
  // ---- 姿态预设库（WebUI 文字输入保存/载入，不依赖游戏内输入）----
  if (path == "/api/poses") {
    nlohmann::json arr = nlohmann::json::array();
    CreateDirectoryA(g_defaultPoseDir, nullptr);
    std::string pat = std::string(g_defaultPoseDir) + "\\*.poser.json";
    WIN32_FIND_DATAA fd;
    HANDLE h = FindFirstFileA(pat.c_str(), &fd);
    if (h != INVALID_HANDLE_VALUE) {
      do {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
          std::string fn = fd.cFileName;
          size_t dot = fn.rfind(".poser.json");
          if (dot != std::string::npos)
            fn = fn.substr(0, dot);
          arr.push_back(fn);
        }
      } while (FindNextFileA(h, &fd));
      FindClose(h);
    }
    poser::HttpJson(c, {{"ok", true}, {"poses", arr}});
    return;
  }
  if (path == "/api/poses/save") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    std::string name = j.value("name", "");
    if (name.empty()) {
      char buf[64];
      RefreshPoseList();
      MakeNextPoseName(buf, sizeof(buf));
      name = buf;
    }
    bool bad = name.size() > 64;
    for (char ch : name)
      if (strchr("\\/:*?\"<>|", ch)) { bad = true; break; }
    if (!bad && s_humanBoneCount > 0) {
      CreateDirectoryA(g_defaultPoseDir, nullptr);
      PoseDoc doc = CapturePoseDoc(name.c_str());
      std::string json = PoseToJson(doc);
      std::string path = std::string(g_defaultPoseDir) + "\\" + name + ".poser.json";
      FILE *f = nullptr;
      if (fopen_s(&f, path.c_str(), "wb") == 0 && f) {
        fwrite(json.data(), 1, json.size(), f);
        fclose(f);
        poser::HttpJson(c, {{"ok", true}});
        return;
      }
    }
    poser::HttpJson(c, {{"ok", false}, {"err", "save failed"}});
    return;
  }
  if (path == "/api/poses/load") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    std::string name = j.value("name", "");
    bool bad = name.empty();
    for (char ch : name)
      if (strchr("\\/:*?\"<>|", ch)) { bad = true; break; }
    if (!bad) {
      std::string path = std::string(g_defaultPoseDir) + "\\" + name + ".poser.json";
      FILE *f = nullptr;
      if (fopen_s(&f, path.c_str(), "rb") == 0 && f) {
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        fseek(f, 0, SEEK_SET);
        std::string text(sz > 0 ? sz : 0, '\0');
        if (sz > 0)
          fread(&text[0], 1, (size_t)sz, f);
        fclose(f);
        try {
          PoseDoc doc = PoseFromJson(text);
          ApplyPoseDoc(doc);
          poser::HttpJson(c, {{"ok", true}});
          return;
        } catch (...) {
        }
      }
    }
    poser::HttpJson(c, {{"ok", false}, {"err", "load failed"}});
    return;
  }
  if (path == "/api/poses/delete") {
    auto j = nlohmann::json::parse(body, nullptr, false);
    std::string name = j.value("name", "");
    bool bad = name.empty();
    for (char ch : name)
      if (strchr("\\/:*?\"<>|", ch)) { bad = true; break; }
    if (!bad) {
      std::string path = std::string(g_defaultPoseDir) + "\\" + name + ".poser.json";
      DeleteFileA(path.c_str());
      poser::HttpJson(c, {{"ok", true}});
      return;
    }
    poser::HttpJson(c, {{"ok", false}});
    return;
  }
  poser::HttpJson(c, {{"ok", false}, {"err", "unknown api"}});
}
