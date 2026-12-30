#pragma once

// Pose-library operations shared by the overlay and application service.

#include "core/game_hooks.h"
#include "config.h"
#include "game/skeleton.h"
#include "math/pose_file.h"

// 窗口开关定义在 config.h（g_showLibrary）—— 它会被写回 poser_config.txt

#include <cstdio>
#include <string>
#include <vector>

static std::vector<std::string> g_poseFiles;
static int g_selectedPose = -1;
static char g_poseName[128] = "";
static char g_poseStatus[256] = "";

static void RefreshPoseList() {
  g_poseFiles.clear();
  g_selectedPose = -1;
  CreateDirectoryA(g_defaultPoseDir, nullptr);
  std::string pat = std::string(g_defaultPoseDir) + "\\*.poser.json";
  WIN32_FIND_DATAA fd;
  HANDLE h = FindFirstFileA(pat.c_str(), &fd);
  if (h == INVALID_HANDLE_VALUE)
    return;
  do {
    if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
      g_poseFiles.push_back(fd.cFileName);
  } while (FindNextFileA(h, &fd));
  FindClose(h);
}

static std::string PoseFilePath(int idx) {
  return std::string(g_defaultPoseDir) + "\\" + g_poseFiles[idx];
}

// 自动编号：Pose_001, Pose_002, ...（跳过已存在的最大号）
static void MakeNextPoseName(char *out, size_t sz) {
  int maxN = 0;
  for (const auto &f : g_poseFiles) {
    int n = 0;
    if (sscanf(f.c_str(), "Pose_%d.poser.json", &n) == 1 && n > maxN)
      maxN = n;
  }
  snprintf(out, sz, "Pose_%03d", maxN + 1);
}

static void SavePoseToFile(const char *name) {
  if (s_humanBoneCount <= 0) {
    snprintf(g_poseStatus, sizeof(g_poseStatus),
             "\u5148\u51bb\u7ed3\u5e76\u6446\u597d\u59ff\u52bf"); // 先冻结并摆好姿势
    return;
  }
  char autoName[64];
  if (!name || !name[0]) {
    RefreshPoseList(); // 确保编号基于最新文件列表
    MakeNextPoseName(autoName, sizeof(autoName));
    name = autoName;
  }
  PoseDoc doc = CapturePoseDoc(name);
  std::string json = PoseToJson(doc);
  std::string path = std::string(g_defaultPoseDir) + "\\" + name + ".poser.json";
  FILE *f = nullptr;
  if (fopen_s(&f, path.c_str(), "wb") == 0 && f) {
    fwrite(json.data(), 1, json.size(), f);
    fclose(f);
    snprintf(g_poseStatus, sizeof(g_poseStatus), "\u5df2\u4fdd\u5b58 %s", name);
  } else {
    snprintf(g_poseStatus, sizeof(g_poseStatus),
             "\u4fdd\u5b58\u5931\u8d25 %s", path.c_str());
  }
  RefreshPoseList();
  g_selectedPose = (int)g_poseFiles.size() - 1;
}

static void LoadPoseFromFile(int idx) {
  if(MmdOwnsCurrentActor()) { snprintf(g_poseStatus,sizeof(g_poseStatus),"Stop MMD playback before loading a pose"); return; }
  if (idx < 0 || idx >= (int)g_poseFiles.size())
    return;
  FILE *f = nullptr;
  if (fopen_s(&f, PoseFilePath(idx).c_str(), "rb") != 0 || !f)
    return;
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
    snprintf(g_poseStatus, sizeof(g_poseStatus), "\u5df2\u52a0\u8f7d %s",
             g_poseFiles[idx].c_str());
  } catch (...) {
    snprintf(g_poseStatus, sizeof(g_poseStatus), "\u89e3\u6790\u5931\u8d25 %s",
             g_poseFiles[idx].c_str());
  }
}

static void DeletePoseFile(int idx) {
  if (idx < 0 || idx >= (int)g_poseFiles.size())
    return;
  DeleteFileA(PoseFilePath(idx).c_str());
  snprintf(g_poseStatus, sizeof(g_poseStatus), "\u5df2\u5220\u9664 %s",
           g_poseFiles[idx].c_str());
  RefreshPoseList();
}
