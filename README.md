# Rockoon

Rockoon 是一款集成了 **下载、管理、启动** 于一体的 Ballance 启动器。

本启动器基于 [Wails v2](https://wails.io/)（Go 后端 + React 前端）开发，在 Windows 上使用系统内置的 Microsoft Edge WebView2 运行时，支持单文件便携版直接运行与自更新。

> 旧版 Tauri (Rust) 代码归档在 [`legacy/tauri`](https://github.com/Ghomist/Rockoon/tree/legacy/tauri) 分支。

## 功能

- **一键安装与补丁管理**
  - 启动器本身不内置游戏文件：支持从 [Ballance 资源下载站](https://dl.ballance.top/) 断点续传安装原版游戏，自动校验 SHA-256
  - 一键安装与升级 **New Player**、**BML**、**BMLPlus**，通过 PE 版本资源自动识别已安装版本（不依赖安装记录）
  - **原版素材校验与恢复**：内置原版关卡/机关/核心组件/材质/天空盒/音效 hash 清单，支持分组检测与一键恢复
- **游戏启动与实例管理**
  - 一键启动 Ballance 或直接进入指定自制地图（支持 `rockoon://play?map=<相对 ModLoader/Maps 的路径>` 深链试玩）
  - 绿色便携识别：启动器放在游戏目录同层时自动识别当前实例
  - 外部读写 `Database.tdb`：修改音量、键位、画面同步、云层、解锁原版关卡、编辑/重置排行榜
  - **New Player** 启动参数（`Bin/Player.ini`）与 **BML / BMLPlus** Mod 配置管理
  - 多配置档（Profiles）快照切换与游玩时间统计
- **资源管理与下载站联动**
  - 本地自制地图、Mod（支持启用/禁用）、天空盒（含 3D/方向预览及 `Sky_X_*` 目标关卡字母替换）、贴图（自动转码 TGA 预览）、音效管理
  - 完整支持 **BRP（Ballance Resource Package）** 校验与导入：拖拽 `.brp`/`.zip` 导入，或从下载站通过 `rockoon://import` / `rockoon://bundle` 一键安装并自动展开依赖
  - 自动按文件 SHA-256 检查本地地图与 Mod 的下载站更新
- **制图工具集成**
  - 内嵌在线制图器 [Ballance Vibe Mapping](https://ghomist.github.io/ballance-vibe-mapping/)，支持导出与一键试玩（开发时可通过 `VITE_BVM_URL` 指向本地 BVM）
  - **Blender + BBP（Ballance Blender Plugin）** 自动检测、一键安装配置与地图一键导入编辑
- **其他**
  - 支持系统代理 / 自定义 HTTP & SOCKS5 代理 / 直连切换与连通性测试，支持下载站主备域名切换
  - 支持单文件版自更新
  - 中文 / 英文双语切换（快捷键 `Ctrl+T`）、浅色/深色主题与多套主题色预设

如有功能需求或问题反馈，欢迎提交 Issue，或前往 Ballance 中文社区交流。

## 开发

### 环境依赖

- **Go** 1.24+（仓库 `go.mod` 当前使用 Go 1.27）
- **Wails CLI** v2（`go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.1`）
- **Node.js** v22+ 与 **pnpm** v10/v11+
- **CMake** 4.0+ 与 MSVC（仅构建 32 位 C++ 内置模组 `RockoonIO.bmodp` 时需要；克隆时请同步初始化子模块 `git submodule update --init --recursive`）

### 常用命令

```shell
pnpm install          # 安装前端依赖
pnpm wails:dev        # 联调模式（Vite :1420 + Go Wails 后端）
pnpm dev              # 仅启动前端 Vite
pnpm build:ui         # TypeScript 类型检查 + 前端生产构建
pnpm build:bmodp      # 构建 32 位 C++ 模块 RockoonIO.bmodp
pnpm test:go          # 运行 Go 后端单元测试（含 Database.tdb / BRP / 原版校验等）
pnpm wails:build      # 构建 Windows 生产单文件产物（build/bin/rockoon.exe）
pnpm lint             # 运行 eslint + prettier + stylelint
```

### 发版流程（基于 Tag）

`wails.json` 中的 `info.productVersion` 是版本号的唯一真源：

```shell
# 1. 修改 wails.json 中的 info.productVersion
pnpm version:sync
# 2. （可选）编写 release-notes/<版本>.md
# 3. 提交到 master 后打 tag 并推送，自动触发 .github/workflows/release.yml
git tag v<版本>
git push origin v<版本>
```

## 技术栈

- **前端**：React 18 + TypeScript + Tailwind CSS v4 + shadcn/ui + Zustand + React Router
- **后端**：Go + [Wails v2](https://wails.io/)（原生 Win32 syscall，零 cgo）
- **内置模组**：C++20（BMLPlus 插件 `RockoonIO.bmodp`，32 位 CMake 构建）

## 引用与鸣谢

Rockoon 致力于打造 Ballance 社区的一站式启动器与管理工具，感谢以下项目及背后的社区贡献者：

- [Ballance Wiki](https://ballance.jxpxxzj.cn/)
- [Ballance 资源下载站](https://dl.ballance.top/)
- [BML (Ballance Mod Loader)](https://github.com/Gamepiaynmo/BallanceModLoader)
- [BMLPlus (Ballance Mod Loader Plus)](https://github.com/doyaGu/BallanceModLoaderPlus)
- [New Player](https://github.com/doyaGu/BallancePlayer)
- [Ballance Blender Helper (BBP)](https://github.com/yyc12345/BallanceBlenderHelper)
- 感谢 [Chris](https://github.com/chirs241097/)、[61](https://github.com/ShadowPower)、[yyc](https://github.com/yyc12345) 提供的 MenuLevel 动态渲染图（名称为圈内常用缩写称呼）
