# AwakenPet 动作素材署名与许可

`motion-data.mjs` 包含下列七段经修改的动作数据。原素材按各自的许可提供。AwakenPet 的代码许可不限制接收者根据这些许可享有的权利。动作素材的许可也不授权使用 AwakenPet 的程序代码、AwakenCore 或角色模型。

## 素材来源

- **Open Motion Project by ACCAD/The Ohio State University**。取自 [ACCAD 动作捕捉资料库](https://accad.osu.edu/research/motion-lab/mocap-system-and-data) 的 [Female 1 BVH](https://accad.osu.edu/sites/accad.osu.edu/files/Female1_bvh.zip)，采用 [Creative Commons Attribution 3.0 Unported（CC BY 3.0）](https://creativecommons.org/licenses/by/3.0/)。
- **[The 100STYLE Dataset - Ian Mason](https://www.ianxmason.com/100style/)**。采用 [Creative Commons Attribution 4.0 International（CC BY 4.0）](https://creativecommons.org/licenses/by/4.0/)。使用作者提供的原始 BVH。
- **[Universal Animation Library 2 by Quaternius](https://quaternius.com/packs/universalanimationlibrary2.html)**。使用 KinemIQ 统一骨架的 [Action – surprise](https://kinemiq.app/animations/action-surprise/)（[GLB 包 v1.0](https://github.com/Kinemiq/free-game-animations/releases/tag/v1.0)），按 [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) 提供。

## AwakenPet 所做的修改

将动作重定向到人形骨架，按原文件截取以下区间。帧号从 0 开始，包含首帧和末帧。GLB 按 30 Hz 采样。表中的手臂包括肩、上臂、前臂和手。

| 片段 | 素材 | 文件 | 帧号 | 帧率 | 保留部位 |
| --- | --- | --- | --- | --- | --- |
| shrug | ACCAD | Female1_D3_ConversationGestures.bvh | 140–201 | 30 | 双臂 |
| stretch | ACCAD | Female1_D2_Wait.bvh | 782–902 | 30 | 脊柱、胸、颈、头、双臂 |
| look | ACCAD | Female1_A04_Look.bvh | 35–107 | 30 | 颈、头 |
| inspect | ACCAD | Female1_D2_Wait.bvh | 225–327 | 30 | 颈、头、左臂 |
| startle | Quaternius 经 KinemIQ | surprise.glb | 0–20 | 30 | 左臂 |
| hip | ACCAD | Female1_A02_SwayT2.bvh | 230–296 | 30 | 左臂 |
| swing | 100STYLE | Elated_ID.bvh | 783–860 | 60 | 双臂 |

ACCAD 片段按原文件首秒的平均肩位校准肩线，保留相对肩部动作。所有片段均移除根位移、骨盆和下肢轨道，仅保留相对父骨骼的局部旋转。四元数各分量量化至 16 位，解码时归一化并统一相邻帧的符号方向，供局部动作混合使用。

## 再分发

上述素材均允许商业使用、改编与再分发。分发 CC BY 素材及其改编版本时，请随附相应的作品名、署名、来源、许可链接及修改记录。再次改编时请注明新的修改。不得暗示原作者认可或推荐本产品，也不得附加限制他人行使许可权利的法律条款或技术措施。CC0 素材无需署名，此处保留出处供查证。具体条款以各许可原文为准。
