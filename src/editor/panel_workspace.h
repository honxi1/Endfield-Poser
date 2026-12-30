#pragma once

static void DrawPoseWorkspace() {
  if (ImGui::Button(g_frozen ? u8"解冻角色" : u8"冻结角色")) {
    const bool wasPlaying = MmdOwnsCurrentActor();
    if (wasPlaying) MmdStop();
    Log("[GUI] Freeze button clicked (frozen=%d animator=%p bones=%d)",
        int(g_frozen), g_charAnimator, s_humanBoneCount);
    if (g_frozen || wasPlaying) {
      UnfreezeCharacter();
      RestoreBlendShapes();
    } else FreezeCharacter();
  }
  ImGui::SameLine();
  if (ImGui::Button(u8"刷新骨骼")) RefreshCharacterBones();

  ImGui::SeparatorText(u8"编辑工具");
  ImGui::Checkbox(u8"骨骼参数", &g_showBoneParams);
  ImGui::SameLine();
  ImGui::Checkbox(u8"姿态库", &g_showLibrary);
  ImGui::SameLine();
  ImGui::Checkbox(u8"表情", &g_showMorph);
  interaction_pose_service::SkeletonCheckbox();
  ImGui::SameLine();
  ImGui::Checkbox(u8"全量骨骼", &g_fullBones);
  if (ImGui::IsItemHovered()) ImGui::SetTooltip(u8"全量骨骼模式可在画面中拾取手指和其他从骨。");
  if (g_selectedName[0]) ImGui::TextWrapped(u8"选中骨骼 %s", g_selectedName);

  ImGui::BeginDisabled(MmdOwnsCurrentActor());
  if (ImGui::Button(u8"重置全部骨骼")) PoseOpResetToFreeze();
  if (ImGui::IsItemHovered()) ImGui::SetTooltip(u8"恢复到冻结那一帧的骨骼姿态。");
  if (ImGui::Checkbox(u8"同时冻结飘带、裙子和头发", &g_freezeAccessories) && g_frozen) {
    if(interaction_pose_service::AutomaticFreeze())
      interaction_pose_service::s_binding.physics->freezeAccessories=g_freezeAccessories;
    if (g_freezeAccessories && s_accessoryChains.empty()) RebuildAccessories();
    if (g_freezeAccessories && interaction_pose_service::LocalPhysics()) CaptureAccessorySnapshot();
    SetAllPhysicsEnabled(!g_freezeAccessories);
  }
  ImGui::EndDisabled();

  if (ImGui::Checkbox(u8"IK 控制器（实验）", &g_ikFeatureEnabled)) {
    g_ikEnabled = g_ikFeatureEnabled;
    SaveConfigValue("ik_enabled", g_ikFeatureEnabled ? "1" : "0");
    Log("[IK] feature %s (toggled from the panel)", g_ikFeatureEnabled ? "ON" : "OFF");
  }
  DrawCharacterCalibration();
}

static void DrawPlaybackWorkspace() {
  ImGui::Checkbox(u8"单人播放器", &g_mmd.show);
  ImGui::SameLine();
  ImGui::Checkbox(u8"多人播放器", &g_squad.show);
  DrawMmdRecording();
  poser_jelly::Draw();
}

static void DrawCameraWorkspace() {
  DrawFirstPersonControls(false);
#ifndef POSER_DESKTOP_ONLY
  if (ImGui::CollapsingHeader(u8"VR 头显（实验）")) {
    ImGui::TextDisabled(mmd_camera::vrSession.active(GetTickCount64()) ?
        u8"已连接" : u8"等待独立 VR 工具连接");
    if (ImGui::Button(u8"重新定位头显")) ++mmd_camera::vrRecenterRequest;
    if (ImGui::IsItemHovered()) ImGui::SetTooltip(u8"戴好头显并面向正前方后点击。");
  }
#endif
  bool hide = poser_clean_view::requested.load() != poser_clean_view::Visible;
  if (ImGui::Checkbox(u8"隐藏游戏 UI", &hide))
    poser_clean_view::Request(hide ? poser_clean_view::GameOnly : poser_clean_view::Visible);
  char key[48]{};
  HotkeyDisplay(g_cleanViewVK, g_cleanViewCtrl, key, sizeof(key));
  ImGui::TextDisabled(u8"%s 隐藏或恢复游戏 UI，Esc 恢复", key);
  if (hide || poser_clean_view::Pending() || poser_clean_view::failed)
    ImGui::TextWrapped("%s", poser_clean_view::status);
  DrawTransparentCapture();
}

static void DrawConnectionWorkspace() {
  interaction_pose_service::Draw();
  if (!ImGui::CollapsingHeader(u8"摄像头动捕")) return;
  auto &camera = external_hands::Current();
  bool enabled = camera.switchOn;
  if (ImGui::Checkbox(u8"摄像头驱动上肢（实验）", &enabled)) {
    external_hands::SetEnabled(enabled);
    Log("[CAM] external upper body %s", camera.switchOn ? "ON" : "OFF");
  }
  if (ImGui::IsItemHovered()) ImGui::SetTooltip(
      u8"冻结角色并停止此角色的 MMD 与肢体 IK 后，运行 tools/vision/hand_camera.py。\n"
      u8"切换编辑角色后，摄像头会继续驱动原目标。");
  if (auto *target = external_hands::DesiredTarget())
    ImGui::TextWrapped(u8"摄像头目标 %s%s", target->label.c_str(),
        target->identity == g_charAnimator ? u8"（当前编辑角色）" : u8"（独立驱动）");
  if (!camera.switchOn) return;
  if (ImGui::SmallButton(u8"预览参考姿态")) external_hands::RequestDefaultPose();
  ImGui::SameLine();
  if (ImGui::SmallButton(u8"角色标定")) g_openCharacterCalibration = true;
  ImGui::TextWrapped("%s", camera.status.c_str());
  ImGui::Checkbox(u8"头部跟随", &camera.headEnabled);
  ImGui::SameLine();
  ImGui::Checkbox(u8"表情映射", &camera.face.enabled);
  if (camera.face.enabled) ImGui::TextWrapped("%s", camera.face.status.c_str());
  ImGui::SliderFloat(u8"平滑", &camera.smooth, 0.f, .9f, "%.2f");
  if (ImGui::IsItemHovered()) ImGui::SetTooltip(u8"数值越大越稳，也越滞后。脚本重启时会应用自身的 --smooth。");
  if (ImGui::TreeNode(u8"摄像头诊断")) {
    ImGui::TextWrapped(u8"左右映射在摄像头端设置，角色方向不随观察镜头变化。");
    if (!camera.error.empty()) ImGui::TextWrapped("%s", camera.error.c_str());
    ImGui::TextDisabled(u8"已应用 %llu 帧", (unsigned long long)camera.frames);
    ImGui::TreePop();
  }
}

static void DrawSettingsWorkspace(bool &close) {
  char panelKey[48]{}, freezeKey[48]{};
  HotkeyDisplay(g_guiToggleVK, g_guiToggleCtrl, panelKey, sizeof(panelKey));
  HotkeyDisplay(g_freezeVK, g_freezeCtrl, freezeKey, sizeof(freezeKey));
  ImGui::TextDisabled(u8"面板 %s · 冻结 %s", panelKey, freezeKey);
  if (g_hotkeyConflict && g_xxmiDetected) ImGui::TextWrapped("%s", g_hotkeyConflictMsg);
#if POSER_ENABLE_XXMI_BRIDGE
  DrawModBridgeConflictNotice();
#endif
  if (g_hotkeyCaptureReq) ImGui::SetNextItemOpen(true);
  if (ImGui::CollapsingHeader(u8"快捷键")) {
    DrawHotkeySetting(u8"呼出或隐藏面板", "gui_toggle_key", &g_guiToggleVK, &g_guiToggleCtrl, 1);
    DrawHotkeySetting(u8"冻结或解冻", "freeze_key", &g_freezeVK, &g_freezeCtrl, 2);
    const char *mmdLabels[] = {u8"MMD 播放", u8"MMD 暂停", u8"MMD 停止并恢复", u8"MMD 重置到首帧"};
    for (int i = 0; i < 4; ++i)
      DrawHotkeySetting(mmdLabels[i], k_mmdHotkeyKeys[i], &g_mmdHotkeyVK[i], &g_mmdHotkeyCtrl[i], 3+i);
    DrawHotkeySetting(u8"隐藏或恢复游戏 UI", "clean_view_key", &g_cleanViewVK, &g_cleanViewCtrl, 7);
    if (g_hotkeyRiskyMsg[0]) ImGui::TextWrapped("%s", g_hotkeyRiskyMsg);
  }
  poser_ui::DrawDisplaySettings();
  if (ImGui::CollapsingHeader(u8"窗口布局")) {
    ImGui::Checkbox(u8"锁定窗口", &g_pinPanels);
    ImGui::SameLine();
    if (ImGui::SmallButton(u8"重排窗口")) { g_pinPanels = false; g_resetPanelLayoutFrames = 2; }
    ImGui::TextDisabled(u8"按住 Alt 操作面板，拖动标题栏移动窗口");
  }
  const int limit = poser_frame_limit::requested.load();
  int mode = limit == 30 ? 1 : limit == 60 ? 2 : 0;
  if (ImGui::Combo(u8"游戏帧率", &mode, u8"跟随游戏\0锁定 30 FPS\0锁定 60 FPS\0"))
    poser_frame_limit::Request(mode == 1 ? 30 : mode == 2 ? 60 : 0);
  if (mode || poser_frame_limit::held) ImGui::TextWrapped("%s", poser_frame_limit::status);
  if (ImGui::CollapsingHeader(u8"诊断与工具")) {
    ImGui::Text("Poser v%s", POSER_VERSION);
    ImGui::Text("Animator=%p  Bones=%d", g_charAnimator, s_humanBoneCount);
    ImGui::TextWrapped("Overlay: %s", g_overlayStatus);
    if (ImGui::Button(u8"打开日志")) OpenLogInExplorer();
    ImGui::SameLine();
    if (ImGui::Button(u8"用户协议")) g_showUserAgreement = true;
    if (ImGui::Button(u8"本次关闭 Poser")) close = true;
    if (ImGui::IsItemHovered()) ImGui::SetTooltip(u8"停止联动并恢复角色和衣物。重启游戏后重新加载。");
  }
}

template <class Draw>
static void DrawWorkspaceTab(const char *name, Draw draw, ImGuiTabItemFlags flags = 0) {
  if (!ImGui::BeginTabItem(name, nullptr, flags)) return;
  if (ImGui::BeginChild("##controls", ImVec2(0, 0), ImGuiChildFlags_AlwaysUseWindowPadding)) draw();
  ImGui::EndChild();
  ImGui::EndTabItem();
}

static bool DrawPoserWorkspace() {
  bool close = false;
  poser_ui::NextPanel("Endfield Poser", {10, 10}, {420, 450}, {350, 260}, g_resetPanelLayoutFrames > 0);
  if (ImGui::Begin("Endfield Poser", nullptr,
                   ImGuiWindowFlags_NoCollapse | (g_pinPanels ? ImGuiWindowFlags_NoMove : 0))) {
    DrawMmdActorSelector(true);
    const auto *camera = external_hands::DesiredTarget();
    const char *state = !g_charAnimator ? u8"等待角色就绪" :
        g_mmd.preview ? u8"角色标定预览中" : MmdOwnsCurrentActor() ? u8"MMD 驱动中" :
        g_actorContext.motionOwner == poser::MotionOwner::interaction ? u8"交互源接管中" :
        camera && camera->identity == g_charAnimator && camera->enabled ? u8"摄像头动捕" :
        g_frozen ? u8"已冻结" : u8"游戏动画";
    ImGui::TextDisabled("%s", state);
    if (ImGui::BeginTabBar("##workspace", ImGuiTabBarFlags_FittingPolicyScroll)) {
      DrawWorkspaceTab(u8"摆姿", DrawPoseWorkspace, g_openCharacterCalibration ? ImGuiTabItemFlags_SetSelected : 0);
      DrawWorkspaceTab(u8"MMD", DrawPlaybackWorkspace);
      DrawWorkspaceTab(u8"镜头", DrawCameraWorkspace);
      DrawWorkspaceTab(u8"联动", DrawConnectionWorkspace);
      DrawWorkspaceTab(u8"设置", [&] { DrawSettingsWorkspace(close); },
                       g_hotkeyCaptureReq ? ImGuiTabItemFlags_SetSelected : 0);
      ImGui::EndTabBar();
    }
  }
  ImGui::End();
  return close;
}
