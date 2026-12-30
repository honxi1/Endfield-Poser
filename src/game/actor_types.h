#pragma once
#include "game/actor_context.h"

enum HumanBodyBones {
  Hips = 0, LeftUpperLeg = 1, RightUpperLeg = 2,
  LeftLowerLeg = 3, RightLowerLeg = 4, LeftFoot = 5, RightFoot = 6,
  Spine = 7, Chest = 8, UpperChest = 54,
  Neck = 9, Head = 10,
  LeftShoulder = 11, RightShoulder = 12,
  LeftUpperArm = 13, RightUpperArm = 14,
  LeftLowerArm = 15, RightLowerArm = 16,
  LeftHand = 17, RightHand = 18,
  LeftToes = 19, RightToes = 20,
  LeftEye = 21, RightEye = 22, Jaw = 23,
  LeftThumbProximal = 24, LeftThumbIntermediate = 25, LeftThumbDistal = 26,
  LeftIndexProximal = 27, LeftIndexIntermediate = 28, LeftIndexDistal = 29,
  LeftMiddleProximal = 30, LeftMiddleIntermediate = 31, LeftMiddleDistal = 32,
  LeftRingProximal = 33, LeftRingIntermediate = 34, LeftRingDistal = 35,
  LeftLittleProximal = 36, LeftLittleIntermediate = 37, LeftLittleDistal = 38,
  RightThumbProximal = 39, RightThumbIntermediate = 40, RightThumbDistal = 41,
  RightIndexProximal = 42, RightIndexIntermediate = 43, RightIndexDistal = 44,
  RightMiddleProximal = 45, RightMiddleIntermediate = 46, RightMiddleDistal = 47,
  RightRingProximal = 48, RightRingIntermediate = 49, RightRingDistal = 50,
  RightLittleProximal = 51, RightLittleIntermediate = 52, RightLittleDistal = 53,
  LastBone = 55,
};
inline constexpr int kHumanBoneCount = 55;

struct BoneHandle {
  HumanBodyBones humanBone;
  void *transform;
  char name[128];
  bool locked; // 锁定后：ApplyPoseSnapshot 等操作跳过此骨
  Vec3 localPos;
  Quat localRot;
};

struct AllBone {
  void *transform = nullptr;
  void *parent = nullptr;
  char name[128] = {0};
  int parentIdx = -1; // -1 = 根
};
struct AccessoryBone {
  void *transform;
  char name[128];
  int parentIdx;  // 原始遍历列表中的父骨下标（-1 = 根）
  int chainId;    // 所属从骨链 id
  bool locked;    // 锁定：钉在当前姿势，恢复等操作跳过
  bool faceDriven; // 表情驱动骨（脸/唇/眉/眼/颊/舌…）：由 SMC 表情链路负责，
                   // 冻结维持不能每帧把它们钉回快照，否则和表情互抢（"眼睛嘴巴抖"）
  Vec3 localPos;
  Quat localRot;
  Vec3 frozenPos; // 冻结瞬间姿态（"复位到冻结时刻"用，不随手动编辑改变）
  Quat frozenRot;
  std::vector<void *> physicsComps; // 该骨 GameObject 上的物理/布料组件实例
};

struct AccessoryChain {
  int rootBoneIdx;
  char name[128];
  bool physicsEnabled;
  std::vector<int> bones; // 链上骨在 s_accessoryBones 中的下标
};

using ActorContext=poser::BasicActorContext<BoneHandle,AllBone,AccessoryBone,AccessoryChain,kHumanBoneCount>;
inline ActorContext g_actorContext;
// Compatibility views for existing game adapters; all reference one owner.
inline void *&g_charAnimator=g_actorContext.animator;
inline void *&g_charAnimComp=g_actorContext.component;
inline void *&g_mainCharEntity=g_actorContext.entity;
inline void *&g_captureEntity=g_actorContext.capture;
inline volatile bool &g_charChanged=g_actorContext.changed;
inline bool &g_frozen=g_actorContext.frozen;
inline bool &g_freezeAccessories=g_actorContext.accessoriesFrozen;
inline bool &g_animatorWasEnabled=g_actorContext.animatorEnabled;
inline bool &s_restCaptured=g_actorContext.rest;
inline int &s_humanBoneCount=g_actorContext.count;
inline int &s_bonesRev=g_actorContext.revision;
inline std::string &g_curCharKey=g_actorContext.key;
inline auto &s_humanBones=g_actorContext.human;
inline auto &s_restRot=g_actorContext.restRot;
inline auto &s_restPos=g_actorContext.restPos;
inline auto &s_allBones=g_actorContext.bones;
inline auto &s_accessoryBones=g_actorContext.accessories;
inline auto &s_accessoryChains=g_actorContext.chains;
