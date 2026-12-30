#pragma once
#include "editor/panel_scale.h"

// Task 3.3：姿态预设库面板。
// 展示 plugin/poses/*.poser.json，点选加载/覆盖/删除；输入名字可另存为。
// 复用 math/pose_file.h 的 PoseDoc 序列化 + game/skeleton.h 的采集/应用。

#include "imgui.h"
#include "game/pose_library.h"

static void DrawLibraryPanel() {
  ImGui::TextDisabled(u8"\u59ff\u6001\u9884\u8bbe (plugin/poses/*.poser.json)");
  ImGui::Separator();

  if (ImGui::SmallButton(u8"\u4fdd\u5b58\u9884\u8bbe")) // 一键保存（自动编号）
    SavePoseToFile(g_poseName[0] ? g_poseName : nullptr);
  ImGui::SameLine();
  if (ImGui::SmallButton(u8"\u5237\u65b0\u5217\u8868"))
    RefreshPoseList();
  ImGui::Separator();

  if (g_poseFiles.empty()) {
    ImGui::TextDisabled(u8"\uff08\u6682\u65e0\u9884\u8bbe\uff09");
  } else {
    ImGui::BeginChild("##poselist", poser_ui::Size(0, 160), true);
    for (size_t i = 0; i < g_poseFiles.size(); i++) {
      bool sel = ((int)i == g_selectedPose);
      if (ImGui::Selectable(g_poseFiles[i].c_str(), sel))
        g_selectedPose = (int)i;
    }
    ImGui::EndChild();

    ImGui::Spacing();
    ImGui::BeginDisabled(MmdOwnsCurrentActor());
    if (ImGui::SmallButton(u8"\u52a0\u8f7d") && g_selectedPose >= 0)
      LoadPoseFromFile(g_selectedPose);
    ImGui::EndDisabled();
    ImGui::SameLine();
    if (ImGui::SmallButton(u8"\u8986\u76d6\u4fdd\u5b58") && g_selectedPose >= 0) {
      std::string fn = g_poseFiles[g_selectedPose];
      const char *ext = ".poser.json";
      size_t p = fn.rfind(ext);
      if (p != std::string::npos)
        fn = fn.substr(0, p);
      SavePoseToFile(fn.c_str());
    }
    ImGui::SameLine();
    if (ImGui::SmallButton(u8"\u5220\u9664") && g_selectedPose >= 0)
      DeletePoseFile(g_selectedPose);
  }

  if (g_poseStatus[0]) {
    ImGui::Spacing();
    ImGui::TextColored(ImVec4(0.6f, 0.9f, 0.6f, 1.0f), "%s", g_poseStatus);
  }

  // ---- 命名 + 保存位置提示 ----
  ImGui::Separator();
  ImGui::TextDisabled(u8"命名");
  ImGui::SetNextItemWidth(-1);
  ImGui::InputTextWithHint("##posename", u8"名称（留空则自动编号 Pose_001）",
                           g_poseName, sizeof(g_poseName));
  ImGui::Checkbox(u8"不保存/不套用表情", &g_poseSkipFaceBones);
  if (ImGui::IsItemHovered())
    ImGui::SetTooltip(
        u8"默认勾选：姿态只含身体与从骨。眼/下巴由 SMC 表情驱动，跨角色套用会错乱\n"
        u8"取消勾选：姿态会带上眼睛/下巴（仅同角色使用）");
  ImGui::TextDisabled(u8"保存位置：%s", g_defaultPoseDir);
  if (ImGui::IsItemHovered())
    ImGui::SetTooltip(u8"改路径：poser_config.txt 里的 default_pose_dir");
}
