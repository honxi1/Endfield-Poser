# @awaken-core/pose-solver 许可与署名

Copyright (c) 2026 honxi1

本求解器作为一个程序采用 [AGPL-3.0-only](LICENSE)。自有的求解、交互、协议处理、表演和适配代码适用第 3 版。下列材料保留各自的授权，既有许可继续有效。

## 代码来源

- **npc-runtime contributors** © 2026。求解器源于 npc-runtime `06ee9ff`，经 AwakenCore `9214f0c` 重构。[场景演示](src/scene/demo.mjs)和[起身参考代码](src/motion/fall-reference.mjs)沿用 [MIT](licenses/npc-runtime-MIT.txt)。命令行入口 `bin/local-solver.mjs` 以及其他文件中来自旧版的代码同样保留该 MIT 声明。自有新增实现采用 AGPL-3.0-only。
- **AwakenPet**。表演模块从 `587d202` 的自有实现演进而来。2026-12-26 的快照调整了触碰反馈、取消处理和表演输出。
- **three.js authors** © 2010–2025。外部依赖 [three 0.180.0](https://github.com/mrdoob/three.js/tree/r180) 的 [MIT 原文](licenses/three-0.180.0-MIT.txt)随附。

## 动作与测量

[七段动作及修改记录](src/three-adapter/MOTION_NOTICES.md)列出 ACCAD / The Ohio State University（CC BY 3.0）、Ian Mason（CC BY 4.0）和 Quaternius 经 KinemIQ（CC0 1.0）的作品与许可。`motion-data.mjs` 中的自有解码代码适用 AGPL-3.0-only。请在分发片段时一并保留素材署名和修改记录。

跌倒和起身参考 [CMU Graphics Lab Motion Capture Database](https://mocap.cs.cmu.edu/) 第 90、140 组。保留派生测量值与插值曲线。原站允许在产品中使用数据，禁止直接转售数据或其格式转换版本。

> The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.
