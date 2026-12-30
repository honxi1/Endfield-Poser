# EFPoser 0.4.27 · Applepie Manager 桌面预览版

[下载 Windows x64 包](https://github.com/honxi1/Endfield-Poser/releases/download/v0.4.27-applepie.dev17/EndfieldPoser-v0.4.27-applepie.dev17-win-x64.zip) · [对应源码](https://github.com/honxi1/Endfield-Poser/tree/v0.4.27-applepie.dev17) · [AwakenCore dev.17](https://github.com/honxi1/AwakenCore/releases/tag/v0.3.0-dev.17)

EFPoser 为《明日方舟：终末地》提供角色摆姿和桌面交互。这版专供已使用 [Applepie Manager 0.2.3](https://github.com/zonemodAE/ApplepieManager/tree/a237d96936a3a184f70edb2cd20ba9e6ed30e91d) 的 Windows x64 环境，采用 APH ABI 1.1。原有独立版用户可继续使用 [v0.4.5](https://github.com/honxi1/Endfield-Poser/releases/tag/v0.4.5)。

## 下载和使用

取带 `win-x64.zip` 的附件，配套校验文件名以 `.zip.sha256` 结尾。插件内含 AwakenCore 0.3.0-dev.17 的 JavaScript 求解器、旧版 Companion、Node.js 24.14.0 和 Three.js 0.180.0。无需另装 AwakenCore DLL、表演 SDK 或全局 Node。需要 Applepie Manager 和 Microsoft Visual C++ x64 运行库。包内不含游戏、Manager 本体、独立版加载器、VR 插件、完整角色模型或额外表情校准包。

1. 退出游戏。在游戏目录外解压，先备份旧版 `plugin/poser.dll`、`plugin/poser-local/` 和个人配置。请勿同时加载独立版与 Manager 版。
2. 将包中的 `plugin/poser.dll` 和 `plugin/poser-local/` 作为一组放入 Manager 使用的插件目录。保留其他插件、用户配置和个人校准。不要只更新 DLL。
3. 启动后在 Manager 中确认 **Endfield Poser 0.4.27** 已启用。按 `L` 打开面板并选中角色，在「联动 → 交互源 → 本机求解器」选择 **Engine**，点「开始本机交互」。
4. 确认面板显示 `AwakenCore 0.3.0-dev.17` 且帧数递增。按住 `Alt` 用鼠标拖动手腕，松开后观察角色复位。同一面板可切回「旧版」对照。

若启动失败，请检查两份脚本 `src/engine-solver.mjs` 和 `src/local-solver.mjs` 以及 `runtime/node.exe` 是否都在 `plugin/poser-local/` 下。回退时先退出游戏，只撤下本版 DLL 和配套目录，恢复备份。请保留其他插件及用户数据。

## 验证范围

本版以离线测试为主。涵盖 Windows x64 构建、插件清单与 ABI、模拟接入和空闲停用、12 项衣物资源校验、旧版与新版求解器切换、抓取与松手、追镜头和步态切换。未在游戏内验收。切换角色、运行中停用后恢复、多插件同时控制动画或镜头仍需验证，建议先单独使用。

## 适配关系

这版通过 [Applepie Manager](https://github.com/zonemodAE/ApplepieManager) 加载。EFPoser 读取相机、骨骼和鼠标输入，使用 [Poser Core](https://github.com/honxi1/AwakenCore/tree/v0.3.0-dev.17/poser/core) 处理投影与抓取。[本机连接器](src/adapter_endfield/local_solver.h)为每个角色启动独立的 [Node 入口](solver/src/engine-solver.mjs)，[角色会话](solver/engine/game-session.mjs)把引擎算出的姿态与终末地专用反馈交回插件。

开发其他宿主可从 [AwakenCore 适配指南](https://github.com/honxi1/AwakenCore/tree/main/poser) 和 [Grab v1](https://github.com/honxi1/AwakenCore/blob/v0.3.0-dev.17/core/docs/grab-v1.md) 开始。UE4SS 有独立的通用框架，安装 EFPoser 无需 UE4SS。

## 从同一标签构建

在 Windows 使用 PowerShell 7、MSVC x64、Windows SDK 和 Python 3.10+。将 [固定提交的八个 SDK 头文件](https://github.com/zonemodAE/ApplepieManager/tree/a237d96936a3a184f70edb2cd20ba9e6ed30e91d/sdk) 放到 `build/applepie-framework/sdk/`。摘要见 `tools/applepie/applepie-sdk.json`。从仓库根目录运行以下命令。

```powershell
pwsh -NoProfile -File ./tools/build_msvc.ps1
```

编译产物在 `build/poser-aph/plugin/poser.dll`。脚本一并验证资源及离线插件接口。所需的归一化拇指参考已在源码内，构建不需要 PMX 模型。维护参考的可选脚本另需 NumPy 等依赖。

求解器和适配源文件在 `solver/`。打包时可从**同版下载包**的 `plugin/poser-local/` 取运行依赖，也可从 [Node.js Windows x64 发行包](https://nodejs.org/dist/v24.14.0/) 和 [Three.js 0.180.0](https://registry.npmjs.org/three/-/three-0.180.0.tgz) 提取 `tools/runtime-lock.json` 列出的六个文件，按清单的相对路径放入一个目录。下面假设该目录为 `build/deps`。

```powershell
python tools/package.py --dependencies build/deps
```

工具只从依赖目录读取清单中通过 SHA-256 校验的文件，使用本次编译的 DLL 和仓库中的求解器源码组包。输出目录为 `build/release/`。

## 用户协议与免责声明

本项目是非官方工具，与游戏厂商没有隶属或合作关系。请遵守游戏规则和素材许可，仅在允许的单人摄影场景中使用，避免影响其他玩家。插件可能随游戏更新失效，使用第三方插件存在账号和数据风险。请先备份，无法接受风险时请勿使用。

Copyright © 2026 honxi1。自有代码按 [AGPL-3.0-only](LICENSE) 提供。上游贡献与第三方材料保留各自许可，见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)、`licenses/`、[求解器署名](https://github.com/honxi1/AwakenCore/blob/v0.3.0-dev.17/core/pose-solver/NOTICE.md) 及运行时随附许可。本版保留内嵌衣物适配数据。游戏、模型和参照素材的权利归各自权利人所有。欢迎在 [Issues](https://github.com/honxi1/Endfield-Poser/issues) 报告兼容性或内容问题，提交前请移除配置密钥和个人信息。
