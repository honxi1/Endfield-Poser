#pragma once
#include "game/mmd_player.h"
#include "editor/ik_control.h"
#include "game/external_hands.h"
#include "imgui.h"

static bool g_openCharacterCalibration=false;

static void DrawCharacterCalibration() {
  auto &m=g_mmd;
  const bool ready=MmdCharacterReady();
  const bool mmdCalibrated=m.profileAnimator==g_charAnimator && m.profileRevision==s_bonesRev && m.profile.valid();
  const bool cameraCalibrated=external_hands::Current().actor==g_charAnimator && external_hands::Current().enabled;
  const bool calibrated=mmdCalibrated || cameraCalibrated;
  if(g_openCharacterCalibration || m.preview) {
    ImGui::SetNextItemOpen(true);g_openCharacterCalibration=false;
  }
  const char *title=m.preview?u8"角色标定 · 预览中###character-calibration":
    calibrated?u8"角色标定 · 已就绪###character-calibration":
    u8"角色标定###character-calibration";
  if(!ImGui::CollapsingHeader(title))return;
  ImGui::Indent();
  ImGui::TextWrapped(u8"身体参考标定由 MMD 和摄像头驱动共用，按角色保存。");
  if(m.characterFace && !m.characterFace->label.empty())
    ImGui::Text(u8"当前角色：%s",m.characterFace->label.c_str());
  if(!ready)ImGui::TextWrapped(u8"请先进入角色场景，等待骨架就绪。");
  else if(m.calibrateRequested)ImGui::TextWrapped(u8"正在读取角色骨架……");
  else if(cameraCalibrated && !mmdCalibrated)ImGui::TextWrapped("%s",external_hands::Current().status.c_str());
  else ImGui::TextWrapped("%s",m.calibrationStatus.c_str());

  if(m.preview) {
    ImGui::TextWrapped(u8"用骨骼面板调整游戏角色：身体直立、双臂水平、双腿伸直。");
    ImGui::TextWrapped("%s",m.status.c_str());
    if(ImGui::Button(u8"确认保存标定"))MmdConfirmCalibration();
    ImGui::SameLine();
    if(ImGui::Button(u8"取消并恢复"))MmdStop();
  }else {
    const bool cameraTracking=external_hands::Current().inbox.fresh(FrameNow());
    const bool busy=m.session.active || m.loading || MmdSquadBusy() || cameraTracking || IkOwnsPose();
    ImGui::BeginDisabled(!ready || busy || m.calibrateRequested);
    if(ImGui::Button(calibrated?u8"重新自动适配":u8"自动适配角色")) {
      m.profileRevision=-1;m.calibrateRequested=true;
      m.calibrationStatus=u8"正在读取角色骨架……";
    }
    if(ImGui::TreeNode(u8"备用手动 T 姿")) {
      ImGui::TextWrapped(u8"自动适配不可用时使用；预览游戏角色的参考姿态，无需真人摆姿。");
      if(ImGui::Button(u8"开始角色 T 姿预览"))MmdBeginCalibration();
      ImGui::TreePop();
    }
    ImGui::EndDisabled();
    if(busy)ImGui::TextWrapped(u8"停止单人或多人播放、摄像头跟踪及肢体 IK 后可调整标定。");
    if(ImGui::TreeNode(u8"拇指参考（高级）")) {
      ImGui::BeginDisabled(busy);
      bool thumbs=m.adaptation.characterThumbs;
      if(ImGui::Checkbox(u8"按角色 PMX 校准拇指（含归零）",&thumbs)) {
        auto next=m.adaptation;next.characterThumbs=thumbs;
        if(MmdApplyAdaptation(next,m.sourcePreset))m.thumbStatus.clear();
      }
      ImGui::EndDisabled();
      ImGui::TextWrapped(u8"单人、多人共用；可随适配预设保存。关闭后恢复原生基准。");
      if(!m.thumbStatus.empty())ImGui::TextWrapped("%s",m.thumbStatus.c_str());
      ImGui::TreePop();
    }
  }
  if(!s_mmdCalibrationDetail.empty()&&ImGui::TreeNode(u8"自动适配诊断")) {
    ImGui::TextWrapped("%s",s_mmdCalibrationDetail.c_str());ImGui::TreePop();
  }
  ImGui::Unindent();
}
