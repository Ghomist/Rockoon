# AGENTS.md

High-signal notes for AI coding sessions in this repo. Rockoon is a Ballance game launcher: **React 18 + TypeScript** frontend, **Go + Wails v2** single-window backend (`main.go` + `internal/`), and a C++ BMLPlus native module (`src-bmodp/`). The TAS editor was extracted into a separate repository (`ballance-tas-editor`).

> **Backend is Go + Wails v2, frontend is React.** Legacy Tauri/Rust code is archived on the `legacy/tauri` branch. Default trunk branch is `master`; releases are triggered by pushing git tags (`v*`).

## Commands

```bash
pnpm install          # must be pnpm (not npm/yarn)
pnpm wails:dev        # full dev: runs `pnpm dev` (vite :1420) + Go Wails backend
pnpm dev              # frontend-only (vite, no backend)
pnpm build            # UI + C++ module (runs build:ui then build:bmodp)
pnpm build:ui         # tsc --noEmit + vite build (type-check gates the build)
pnpm build:bmodp      # C++ module via src-bmodp/build.ps1 -> internal/assets/builtin-mods/
pnpm wails:build      # release Windows single-file binary (build/bin/rockoon.exe)
pnpm test:go          # Go backend unit tests (go test -v ./internal/...)
pnpm version:sync     # sync wails.json version to package.json, windows manifest, app.go
pnpm version:check    # CI version consistency check
pnpm lint             # eslint + prettier + stylelint (all with --fix)
pnpm update-all       # pnpm update + go get -u ./... + go mod tidy
```

Verify changes with `pnpm build:ui`, `pnpm test:go`, and `pnpm wails:build`.

## First-time setup gotchas

- **Git submodule**: `src-bmodp/3rd-party/Virtools-SDK-2.1` is a submodule. Clone with `git submodule update --init --recursive` before any C++ build.
- **不内置游戏文件**：启动器里没有 Player、nmo 或原版游戏包。装游戏从下载站下载，原版素材只内置 hash 清单（`internal/assets/vanilla/manifest.json`）。`go test ./...` 不需要先准备任何游戏文件或 C++ 构建产物。
- **BMLPlus SDK**: `build.ps1` auto-downloads it (version pinned in `src-bmodp/config.ps1`) into `src-bmodp/3rd-party/BMLPlus/` on first build. Set `BMLP_PROXY` in `config.ps1` if behind a proxy.
- **C++ is 32-bit**: CMake invokes `-A Win32` because Ballance is a 32-bit game. The built `RockoonIO.bmodp` is copied to `internal/assets/builtin-mods/` and embedded via `//go:embed builtin-mods` (`internal/assets/assets.go`). Requires CMake 4.0+ and C++20.
- **发版流程（基于 tag）**：修改 `wails.json` 的 `info.productVersion` → `pnpm version:sync` → 写 `release-notes/<版本>.md`（可选，缺省则由 GitHub 自动生成）→ 提交到 `master` → 打 tag `git tag v<版本> && git push origin v<版本>`，触发 `.github/workflows/release.yml`。

## Architecture

Communication flow: `React Component → store/service → src/backend wrapper → tauri invoke → Rust #[command]`.

### Frontend (`src/`)

- **Backend abstraction (`src/backend/index.ts`)**: All `invoke()` calls live here. The default export merges four groups: `common` (log, window, devtools), `ballance` (options, launch config, mod config), `fs` (file ops, unzip, skybox analysis), `process` (execute/kill/check), plus BRP helpers (`validateBrp`, `importBrp`, `startBrpImport`, `cancelBrpImport`). Import `backend` from `@/backend` and call methods. **Never call `invoke()` directly** from components or stores.
- **Instance detection (`src/backend/instance.ts`)**: a folder counts as a game when `GAME_FILES` all exist; Player / BML / BML+ (and their versions) come from the Rust `game_components` command (see「补丁与版本识别」). Also builds default options and installs the built-in mod.
- **Stores (`src/stores/`)** — **zustand** (`create()`, some with `subscribeWithSelector`): `app` (selected instance + running process), `pref` (theme/lang/route, persisted to localStorage via `utils/storage.ts`), `profiles` (option profiles persisted to `<instance>/.rockoon/profiles.json`, plus `Bin/Player.ini` and `ModLoader/Configs` handling). `initStores()` in `stores/index.ts` wires debounced persistence, restores the last instance, syncs language, and **watches `selectedInstanceData.options` — changes are written back to the instance's `Database.tdb`** through the Rust backend, so editing options has a side effect.
- **Services (`src/services/`)**: plain functions, no composables. `launcher.ts` (launch/kill instance), `brp.ts` (BRP resource import: validate → download with progress events → install, cancellable), `updater.ts` (self-update via `@tauri-apps/plugin-updater`).
- **Router (`src/routers/`)**: `menu.ts` defines the sidebar menu **and** the route→component mapping (group items nest children, `"-"` entries are separators); `index.tsx` builds the `<Route>` tree from it. `<MemoryRouter>` in `main.tsx` (desktop, no URL bar). Adding a page = add an entry to `menu.ts`, no separate route file.
- **i18n (`src/i18n/index.ts`)**: zustand-based; eagerly globs `src/i18n/languages/*.json` (`en.json`, `zh.json`), exposes `t()` with dotted keys and `{param}` interpolation, falls back to English, and follows `pref.language`.
- **Logger (`src/utils/logger.ts`)**: `registerLoggers()` hooks all `console.*` and forwards to Rust via `backend.log()`. Frontend logs appear in the Rust log stream; set `RUST_LOG` for Rust-side level.
- **Global types (`src/types/*.d.ts`)**: `Instance`, `BallanceOptions`, `ModConfig`, BRP types, etc. are ambient — no imports needed.
- **TAS 编辑器（`src/views/tas/` + `src/tas/`）**：独立窗口（`?window=tas`，见 `src/services/tasWindow.ts`；侧边栏入口是个 `action`，紧挨在「下载任务」上方），右上有一块按分辨率 1:1 的游戏区域，游戏窗口由 `src-tauri/src/commands/embed.rs` 以「顶层窗口 + owner」摆进去（**不要**改成 `SetParent`，原因见文档 §8.1；默认点击穿透、不抢前台，否则 DirectInput 会吃掉鼠标，§8.2）。回放调速在 `RockoonIO.bmodp`（`src-bmodp/src/FramePacer.*`）里做，编辑器经共享内存 `Local\RockoonIO.FrameLimit.<pid>` 随时改目标帧率（`src-tauri/src/commands/frame_limit.rs`，§8.3）。`src/tas/editing.ts` 是**纯数据操作**（不碰 DOM，能在 node 里直接跑）、`render.ts` 是 canvas 渲染、`viewport.ts` 是坐标换算 —— 改交互先改这里，视图层只调它们。编辑器偏好走**单独的 localStorage 键**（`src/tas/prefs.ts`），**不要**并进 `pref` store（两个 webview 同时写会把对方抹了），而这个窗口的弹窗走 `dialog.create` + `main.tsx` 里那一份 `GlobalDialogHost`。规格与交互表见 `docs/tas-editor.md`。
- Path alias: `@/` → `src/`.

### Backend (`src-tauri/`)

- Commands live in `src-tauri/src/commands/{app,fs,process,ballance,brp}.rs` and are registered in `lib.rs` via `tauri::generate_handler![]`. Adding a command requires registering it there.
- Plugins enabled in `lib.rs`: http, updater, upload, single-instance, positioner, dialog, shell, deep-link.
- **Error types** (`src-tauri/src/common/exception.rs`): `RcError` is a `thiserror` enum with `From` impls for `io::Error`, `zip::ZipError`, `tauri::Error`. It serializes to a string for the frontend.
  - `RcResult = Result<(), RcError>` — use for void commands (no generic param).
  - `RcResultWith<T> = Result<T, RcError>` — use when returning data.
- Ballance logic (`src-tauri/src/ballance/`): `options.rs` reads/writes `Database.tdb` (game options + scores), `tdb/` is a custom Virtools DB parser, `mod_config.rs` handles BML/BMLPlus INI configs, `brp.rs` validates/installs BRP resource packages.
- **BRP 模组（`category: "mod"`）**：一个包里可以同时带 `.bmod`（老 BML）与 `.bmodp`（BML+）两份产物 —— 两种加载器各自只认自己的扩展名（BML+ 的 `ExploreMods` 只挑 `.zip`/`.bmodp`，老 BML 只挑 `.bmod`），对方的文件放着无害。安装时按实例**启用中**的加载器（`BuildingBlocks/BMLPlus.dll` / `BML.dll`，`.disable` 不算数）只装匹配的那一份；包里没匹配的就把现有的装上并置 `modVariantMismatch`（前端提示用户）；没有加载器时两份都装。目标目录与老类别一致：`ModLoader/Mods/`。`bmod`/`bmodp` 类别保留兼容。下载站侧规则见 `ballance-resource-hub/docs/mod-category.md`。
- Serde structs must use `#[serde(rename_all = "camelCase")]` so Rust snake_case maps to the TS frontend.
- **Commands without `async` run on the main thread** (the window / WebView event loop). Anything that waits — spawning a process and reading its output, sleeping, polling for a window — must be `#[command(async)]` (or `async fn`), otherwise the whole UI freezes while it runs. The TAS editor used to poll `check(pid)` every 400ms, which spawned `tasklist` (~330ms) on the main thread and made the editor stutter during playback. Prefer native Win32 calls (`OpenProcess`, Toolhelp snapshots) over spawning `tasklist`.
- `tauri.conf.json` 是**版本的唯一真源**（`package.json` 的 `version` 不参与发版，所以曾长期停在 0.1.0）。
  `tauri.macos.conf.json` **故意不写 `version`** —— 配置是叠加的，不写就继承主配置，所以各产物天生同版本。
  发版流程：改这里的 `version` → `pnpm version:sync`（把 `package.json` / `Cargo.toml` 对齐；`Cargo.lock` 里 rockoon
  的版本要手动改；CI 里 `pnpm version:check` 不一致直接拒发）→ 按「更新日志写作规范」写 `release-notes/<版本>.md`
  （CI 缺了直接拒发，文件必须以换行结尾）→ `chore: bump x.y.z` 提交并 push 到 `release` 分支。

### C++ module (`src-bmodp/`)

BMLPlus plugin (`RockoonIO.bmodp`) built via CMake + `build.ps1`. Sources in `src/`, third-party in `3rd-party/` (Virtools-SDK submodule + downloaded BMLPlus SDK). `.clangd` present; CMake exports `compile_commands.json`.

## Style (non-defaults only)

- **Prettier** (`.prettierrc.js`): double quotes, `arrowParens: "avoid"`, `trailingComma: "none"`, `bracketSpacing: true`.
- **ESLint**: flat config in `eslint.config.js` is the only active config (`.eslintrc.js` has been removed). JSX elements self-close. `@typescript-eslint/no-explicit-any` is OFF. Unused vars/args prefixed with `_` are ignored. `consistent-type-imports` enforced (inline `import type`).
- **TypeScript**: `strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` — unused imports/vars fail `pnpm build:ui`. Target ES2022.
- React: function components with hooks (`export default function View()`); TSX files are `PascalCase` (`src/views/GameConfig.tsx`) and re-exported through `routers/menu.ts`. Reusable UI components live in `src/components/`, primitives in `src/components/ui/`.
- UI is **shadcn (React, "new-york" style)** on Tailwind v4 (`components.json`, CSS variables in `src/assets/styles.css`, `cn()` in `@/lib/utils`) — add primitives via the shadcn CLI, do not hand-roll them. Icons are `lucide-react`. Toasts via `sonner`. Dialogs/messages via `@/utils/ui/feedback` + `@/utils/ui/dialog-store` and `GlobalDialogHost.tsx`. **Do not add another UI library** — extend the existing shadcn set.
- Rust: `?` propagation, `thiserror` for errors, `log` crate macros (`info!`, etc.).

## 内置资源站页面（`/hub`）

用资源站的接口做的原生页面，**不嵌资源站网页**。只做匿名只读浏览 + 安装；上传、发评论、审核要论坛登录，仍在网页上。

- `services/hubApi.ts`（只读接口、缩略图地址）→ `stores/hub.ts`（筛选、列表、详情栈、安装中）→ `views/Hub.tsx` + `views/components/hub/`。
  类型在 `types/hub.d.ts`，字段保持后端的 snake_case；日期是东八区的 `YYYY-MM-DD`，按字面显示。
- 状态放 store 是因为切页会重挂载。详情不占路由，是 `stack`（依赖、合集里的地图可以一层层点进去）；
  别的页面要打开某个资源：`useHubStore.getState().open({ type: "package", id })` 再 `navigate("/hub")`。
- **安装与 `rockoon://import` 深链是同一个函数**：`services/hubInstall.ts` 的 `installFromHubUrl`；合集走 `startBundleImport`。
  地址里带 `/versions/{n}/download` 时装那个历史版本。
- 两类资源不能当 BRP 装：`tool`（原始文件，交给浏览器下载）、`source_key` 非空（上游补丁，跳补丁页；`bbp-*` 跳制图工具页）。
- 「已安装 / 有新版」来自下面的 hash 反查，所以只有地图和模组有。
- 描述与评论是用户写的 Markdown：不要加 `rehype-raw`；链接最终走 ShellExecute，`HubMarkdown.tsx` 只放行 http / https。

## 地图 / mod 更新检查

`src/services/resourceUpdates.ts`：Rust `hash_instance_resources`（`commands/resources.rs`，Maps 递归、Mods 只看根目录，含 `.disable`，按路径+大小+修改时间缓存）算出文件本身的 sha256，再 `POST /packages/by-hash` 反查（规则在下载站 `AGENTS.md`）。结果放 `useResourceUpdatesStore`，键是 `resourceKey(路径)`。

- **三个时机**：打开启动器（`components/ResourceUpdateGuard.tsx`，每次运行一次）、开游戏（`launcher.ts` 的 `passResourceUpdateCheck`，最多等 2.5 秒，失败放行；对话框没挂载的 TAS 窗口跳过）、进地图 / 模组页（`useResourceUpdateCheck`）。
- 弹窗只提示 `seenResourceUpdates`（pref）里没记过的新版，「稍后」/「继续启动」后同一版本不再弹；页面右上角与行尾的更新按钮不受影响。
- **更新**（`updateResources`）走 `importFromUrl`，靠 `onInstalled` 收尾：安装器只往 Maps / Mods 根目录放，所以要把新文件挪回旧文件的文件夹、删掉改了名的旧文件、保持禁用状态。游戏运行时不让更新。

## 原版游戏安装（从下载站下载）

启动器不内置原版游戏包。安装 = 从下载站下载 `/game/download`（约 65MB）并解压。

- **前端**：`services/game.ts` 的 `useVanillaInstall` 先读 `/game/info` 拿 sha256（读不到就不校验，照装），
  再调 `backend.startInstall(hubUrl("/game/download"), sha256, targetDir)`。地址经 `hubUrl`，跟随用户选的下载站域名。
- **后端**：Rust `start_game_install`（`commands/game.rs`）断点续传下载 → 核对 sha256 → 解压（进度走
  `game-install:*` 事件，阶段 `connecting` → `downloading` → `importing`，可取消；取消会删掉这次写出的文件）→
  校验 `Bin/Player.exe`。前端再把它设为当前实例、按勾选装补丁。
- 下载站上的游戏包自带新 Player 0.3.9（vc6 构建）；补丁仍然各自从下载站装。

## 安装版与单文件版

只有一份 tauri 配置（macOS 另有叠加配置），**一次 Windows 构建产出两种分发形式**：

- **安装版**：NSIS 安装包 `rockoon_<版本>_x64-setup.exe`，自更新走更新插件（`latest.json`）。
- **单文件版**：同一次构建的 `target/release/rockoon.exe`，发布时改名为 `rockoon_<版本>_x64-portable.exe`。
  它旁边不需要任何文件：内置模组 `RockoonIO.bmodp` 由 `build.rs` 嵌进二进制，原版 hash 清单是 `include_str!`，
  `bundle.resources` 为空。
- **运行时区分**：Rust `commands/app.rs` 的 `is_portable()`：Windows release 构建且 exe 旁边**没有** NSIS 写的
  `uninstall.exe` 即为单文件版（开发构建一律当安装版）。`capabilities` 据此返回 `selfUpdate` / `portableUpdate`，
  前端存在 `src/stores/capabilities.ts`，`services/updater.ts` 按它选更新路径。
- **单文件版自更新**（`commands/portable_update.rs`）：读 release 里的 `portable.json`（版本 / url / sha256 / size / notes）
  → 下到 `<exe>.new` → 校验 → 运行中的 exe 改名为 `<exe>.old`、新的顶上 → `cmd` 隔 3 秒拉起新 exe 后退出 →
  下次启动 `cleanup_old_exe` 删掉 `.old`。单文件版的条目**不进** `latest.json`。
- **兼容旧 lite 版**：2.8.11 ~ 2.8.13 发过「Rockoon Lite」（独立 identifier `com.ghomist.rockoon.lite`），它读 `lite.json`。
  发版时同一份清单也以 `lite.json` 上传，老 lite 用户由此升级为单文件版（identifier 不同，启动器设置不会带过来，
  但放在游戏目录里的单文件版会自动认出旁边的游戏）。
- **deep link（`rockoon://`）两种形式都支持**：`lib.rs` 的 `setup` 每次启动都调 `deep_link().register_all()`，
  把 `HKCU\Software\Classes\rockoon` 指向**当前运行的 exe**。所以单文件版运行过一次之后，资源站的「一键安装」就能拉起它；
  安装版与单文件版并存时以最后启动的那个为准，挪动单文件版的位置后需要再打开一次。两者 identifier 相同，
  已在运行时由单实例插件把链接转给正在运行的那个。
- **WebView2 要靠系统**：单文件版没有安装器，`src/common/webview2.rs` 在建窗口之前查一次运行时，缺了就弹原生对话框并
  打开下载页，然后退出。
- **发布**：`release.yml` 的 `publish-windows` 在 tauri-action 之后收集单文件版、生成 `portable.json` / `lite.json`，
  一起 `gh release upload`（**先传 exe 再传清单**）。`RockoonIO.bmodp` **不进 release**：Windows job 把它作为 artifact
  `rockoon-io` 上传，`publish-macos` 在同一次运行里 `download-artifact` 到 `src-tauri/resources/builtin-mods/`。

## 实例选择（记住的路径 → 启动器所在文件夹）

`initStores()`（`src/stores/index.ts`）的顺序：先 `loadInstance(pref.instancePath)`，没记住或已失效
就 `adoptAdjacentInstance()`（`stores/app.ts`）→ `instanceBackend.getAdjacentInstance()`（`src/backend/instance.ts`）
→ Rust `app_dir`（Windows = exe 目录，macOS 上溯到放 `.app` 的目录）→ `getInstanceData()` 按 checklists 判断。
命中就当成当前实例并写回 `pref.instancePath`。

- 这是给「绿色版」准备的：把 `Rockoon.exe` 丢进游戏目录，一进启动器就直接认到那份游戏，不用先手动选目录。
- 判断标准与手动选目录**完全一样**（同一个 `getInstanceData` 的 checklists），不是游戏目录就静默返回
  null、什么都不改。

## 补丁与版本识别（Patches）

补丁页（`/patches`）对接下载站的补丁资源（BML / BML+ / 新 Player）。

- **清单来源**：`GET https://dl.ballance.top/patches`。每一项自带安装提示：
  `install_target`（`game` = 游戏根 / `bin` = 游戏根下的 Bin）、`strip_top_level`
  （上游包外层是否多套一层目录，新 Player 包是）、`marker`（装完用来校验的文件）。
  启动器不写死组件清单 —— 新增补丁只改下载站配置。
- **版本识别读文件本身**（Rust `ballance/components.rs` → `game_components` 命令），不依赖安装记录，手动装的也认得出：
  读 PE 版本资源里的 `VS_FIXEDFILEINFO`。上游全部发布物（2026-12 核对）：
  新 Player v0.3.0 ~ v0.3.9 的 `Bin/Player.exe` 为 `0.3.N.0`；BML+ v0.3.0 ~ v0.3.14 的 `BuildingBlocks/BMLPlus.dll` 为 `0.3.N.0`；
  BML 0.3.24 ~ 0.3.40 的 `BuildingBlocks/BML.dll` 为 `0.3.0.NN`（补丁号在第四段）。
  BML 0.3.31 的 DLL 与 0.3.30 逐字节相同，按 0.3.31 算。核对用的测试：
  `ROCKOON_COMPONENT_SAMPLES=<dir> cargo test --lib real_binaries -- --ignored`（文件名 `<期望版本>__<原文件名>`）。
- **新 Player 与原版 Player 不能按大小区分**（下载站游戏包里的 0.3.9 vc6 构建正好 155648 字节，与原版一样）：
  看内容特征——版本信息公司名 `Kakuty`（UTF-16，v0.3.0 起都有）或 `Player.ini` 字符串（v0.3.3 起都有）。
  0.3.9 不再读 `[Graphics]` 下的 17 个渲染选项（上游 d70e413），`renderOptions` 按 exe 里有没有 `DisableDithering` 判断，
  设置页据此隐藏这些选项。
- **版本号有两套，别弄混**：`GET /packages/{id}/versions` 里 `version` 是文件序号
  （1、2、3…，用于下载与删除），`note` 才是与上游 GitHub 对齐的版本号（如 `v0.3.13`）。
  下载地址用序号：`/packages/{id}/versions/{序号}/download`；传 tag 会 422。
  文件里读出的版本（`0.3.14`）由 `patches.ts` 的 `asTag` 写成下载站 tag 的样式（BML+ / 新 Player 带 `v`，BML 不带）再比较。
- **安装**：`backend.patches.install(url, targetDir, stripTopLevel)` → Rust
  `start_patch_install`，与原版游戏安装共用 `game-install:*` 事件与 `cancelInstall`。
  装完校验 `marker` 是否存在，并在游戏目录的 `ModLoader/.rockoon-patch.json` 记下版本（只在读不出文件版本时兜底）。
- **更新提醒**：`PatchUpdateWatcher` 启动时只检查**装过的**补丁（没装过的不打扰，
  安装入口在补丁页）；用户点「稍后」会把版本写进 `seenPatchVersions`，同一版本不再提示。
- **装原版游戏时**会先弹 `PatchOptionsDialog`，默认勾选新 Player + BML+（BML+ 依赖
  新 Player，按这个顺序装），失败不推翻已装好的游戏，只提示去补丁页重试。

## 原版素材校验与恢复

启动器只内置原版游戏的 **hash 清单**（`src-tauri/resources/vanilla/manifest.json`，359 个文件，编译时 `include_str!`），
不内置任何游戏文件。恢复从下载站安装对应的原版补丁包。

- **分组**（Rust `commands/vanilla.rs` 的 `group_of`，前端 `src/services/vanilla.ts`；扩展名大小写不敏感）：

  | 组 | 范围 | 文件数 | 下载站资源 |
  | --- | --- | --- | --- |
  | `levels` 原版关卡 | `3D Entities/Level/*.nmo` | 13 | 898（x-patch） |
  | `ph` 原版机关 | `3D Entities/PH/*.nmo` | 26 | 899（x-patch） |
  | `core` 原版核心组件 | `3D Entities/*.nmo` | 12 | 900（x-patch） |
  | `textures` 原版材质 | `Textures/*.{bmp,tga,avi}` | 81 | 799（texture） |
  | `sky` 原版天空盒 | `Textures/Sky/*.bmp` | 60 | 785 ~ 796（sky，A ~ L，安装时指定关卡字母） |
  | `sounds` 原版音效 | `Sounds/*.wav` | 62 | 798（sound） |

  898 ~ 900 是 2026-12-01 从原版游戏包原样提取上传的（作者 @ghomist）。换了资源 id 只改 `services/vanilla.ts`。
- **启动时校验**：`services/launcher.ts` 的 `passVanillaCheck()` 只校验 `LAUNCH_GROUPS`（关卡 / 机关 / 核心组件）——
  材质、音效、天空盒常被玩家主动替换，不拦启动。`launchMap()` 不校验。不一致就弹
  `src/components/VanillaGuard.tsx`：「仍然启动 / 去补丁页恢复 / 取消」。**没挂这个对话框的窗口（TAS 编辑器）会跳过校验**，
  否则 `await` 永远等不到人点按钮。
- **补丁页卡片**（`views/components/VanillaAssets.tsx`）：全部分组的状态，可以单组或全部恢复；恢复走普通的资源导入
  （`importFromUrl`，进度在「下载任务」页），游戏运行时禁用。x-patch 只覆盖包里的文件，原版里没有的文件不动。
- **重新生成清单**：`powershell -File tools/gen-vanilla-assets.ps1 -SourceDir <解压好的原版游戏>`；换原版游戏包时要同时更新
  下载站上的各原版补丁包，再跑 `cargo test --lib vanilla`（各组文件数必须与补丁包一致）。

## 制图工具（Blender + BBP）

- 页面 `src/views/Mapping.tsx`（`/mapping`），逻辑 `src/services/mapping.ts`，后端
  `src-tauri/src/commands/blender.rs`；地图页每行的笔形按钮调 `editMapInBlender()`。
- **Blender 不代装**：`blender_find` 只找本机已装的（Windows 卸载项注册表 / Program Files /
  Steam / PATH；macOS `/Applications/Blender*.app`），用户手选的存在 pref `blenderPath`。
- 与 Blender 交互一律 `blender -b --python <脚本> -- 参数`，脚本在 `commands/blender_py/`
  （`include_str!` 进二进制，运行时写到临时目录），结果是 stdout 里一行 `ROCKOON_…`。
- **BBP 一键安装**：上游 `yyc12345/BallanceBlenderHelper` 已归档，**优先从下载站装**（`latestBbpRelease()`：
  `hubFetch` 列 `x-patch` 找 `source_key` = `bbp-windows` / `bbp-macos`，取当前版本的序号下载地址；
  下载站这两个是一次性存档、不周期同步，见 `ballance-resource-hub/docs/patches.md`），
  下载站不通才回落 GitHub 最新 release（Rust `bbp_latest_release`）→
  删掉旧的 `<user_default 扩展目录>/bbp_ng` → 复用 `start_patch_install` 解压（进度在下载任务）→
  `configure.py` 启用并把 `ballance_texture_folder` 设成当前游戏的 Textures。
  **不要**改用 `blender --command extension install-file`：BBP 已启用时它会把 BMap.dll
  载进执行命令的那个 Blender，覆盖安装报 `BMap operation failed`。Blender 开着时旧目录删不掉，提示用户先关。
- 一键编辑 = GUI 启动 Blender 跑 `open_map.py`：清空默认场景 → 设材质目录 → `bbp.import_virtools`
  （导入编码为空时补 cp1252 / gbk，否则 BBP 拒绝导入）。
- 最新 BBP（v4.4）要求 Blender ≥ 4.5；上游只发 windows-amd64 / macos-arm64 / linux-amd64 三个包。

## Downloads (所有下载都走一条路)

- 中枢：`src/stores/downloads.ts`；界面：`src/views/Downloads.tsx`（菜单项在「启动器设置」上面）。
- 四条链路必须在此登记任务，**不要自己弹模态框**：下载站一键安装 / 深链
  （`src/App.tsx` + `src/services/brp.ts`）、原版游戏与补丁（`src/services/game.ts` / `patches.ts`）、
  启动器自更新（`src/services/updater.ts`）。
- 去重靠 `begin()` 的 key：同 key 已有 running 任务时会返回已有任务 + `duplicate: true`，
  调用方必须立即 return（重复点「一键下载」不能再下一次）。
- 任务 id 要用后端 id：先 `begin()` 拿去重结论，`start*` 返回后
  `update(id, { id: backendId })` 换过去 —— 否则任务页上的「取消」打不到后端任务。
- 启动器自更新没有取消接口（`cancellable: false`），不要加假取消按钮；
  它的「提醒」仍然是模态弹窗，但下载本身在后台。
- 进度/成功/失败一律写进任务；需要用户决策的（选目录、选补丁版本、更新提醒）才用弹窗。
  旧的 `ImportProgressDialog`（锁死式进度弹窗）已删除，不要再引回来。

## 下载代理（系统 / 自定义 / 直连）

- 所有走 `ureq` 的网络请求（下载器、BBP release、BRP 校验）都经 `src-tauri/src/common/net.rs` 的
  `agent()` / `agent_builder()`；**不要自己 `ureq::get` / `ureq::AgentBuilder::new()`**，否则那条路径不吃代理。
- 三种模式存在 pref（`downloadProxyMode` / `downloadProxy`），Rust 只存内存：
  `initStores()` 里 `initDownloadProxy()`（`src/services/network.ts`）启动时推一次，之后跟随 pref 变化。
- `system` = Windows「Internet 选项」的静态代理（`ProxyEnable` + `ProxyServer`，有 `http=`/`https=` 分项时
  优先 `https=`），没有再看 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`。**不支持** PAC 脚本、
  `ProxyOverride` 绕过表、`NO_PROXY` —— 要绕开就选「直连」；只配了 PAC 的系统请用「自定义代理」。
- `agent_builder()` 里 `try_proxy_from_env(false)` 是故意的：走不走代理由配置决定，`direct` 必须能压住环境变量。
- 界面：启动器设置页的「网络」卡片 → `src/components/ProxyDialog.tsx`（代理 + 下载站域名）。
  「测试连接」由 Rust `test_network_config` 用**草稿**配置请求 `<选中的域名>/patches`（`hubUrlFor()`），
  不保存也能试；同一弹窗里换域名也会直接打在草稿域名上。

## 更新日志写作规范（release-notes）

`release-notes/<版本>.md` 同时是 GitHub release 正文和启动器「发现新版本」弹窗里的内容，面向普通玩家。
格式（标题、条目语法）见 `release-notes/README.md`；**措辞**按以下规则：

- **用书面语，不用口语**。不写「了」字收尾的口头叙述、语气词、反问、感叹号、玩笑；不写「不用再……」「就行」「啦」之类的说法。
  示例：写「新增 BLinguist 一键安装」，不写「现在可以一键装多语言 mod 了！」。
- **每条一句话说明改了什么、对玩家有什么影响**，以动词或名词短语开头（「新增……」「修复……的问题」「……改为……」）。
  原因只在玩家需要知道时写，一句为限。
- **不写实现细节**：不出现内部文件名、函数名、Rust / React 等技术名词、提交号；必须提到的文件（如 `Bin/Player.ini`）用代码格式。
- **术语统一**：「启动器」「资源站」「新 Player」「BML+」「单文件版」「安装版」；数字与单位之间留空格（`5 MB`）。
- **只写这一版相对上一版的变化**，不写开发过程、试错和撤回的改动。
- 文件必须以换行结尾（CI 用它生成 `$GITHUB_OUTPUT`，缺换行会发版失败）。

## Operational gotchas

- PowerShell 5.1 写仓库里的文件**不要用 `Set-Content -Encoding UTF8`** —— 它会带 UTF-8 BOM，
  Rust 侧解析 `src-tauri/tauri.conf.json` 会直接失败（CI 的 tauri-action 步骤莫名挂掉，run #78 就是这么挂的）。
  改用 `[System.IO.File]::WriteAllText($p, $text, (New-Object System.Text.UTF8Encoding $false))`；
  中文 commit message 也照这个写法先落文件再 `git commit -F`。

- **下载站有备用域名（`.top` 会被部分运营商拦）**：`dl.bcrc.site` 是 `dl.ballance.top` 的
  别名（同一台 nginx、同一份后端）。用哪个由**用户在「设置 → 网络」里选**（pref 的
  `downloadOriginMode`：`primary` = `.top` 默认 / `mirror` = `.bcrc.site`），
  **不做自动切换**（以前的自动探测 + 记住已删掉）：被拦时用户自己去弹窗里换，换完所有下载站请求跟着走。
- 所有跟下载站打交道的代码一律走 `src/services/hub.ts`，**业务代码里不要写域名**：
  `hubUrl(path)` / `hubUrlFor(mode, path)` 拼给 Rust 下载器与外部浏览器的地址；
  `hubFetch(path)` 是带 5s 超时 + 「响应像不像下载站」校验的 fetch（不再域名回落，失败直接抛，
  错误里带完整 URL）；`hubOrigin()` 是当前基地址；`rebaseHubUrl(url)` 把深链里的旧域名换成当前选的。
  域名由 `usePrefStore.getState()` 现取，所以不需要任何「推送 / 初始化」调用（`hubReady()` 已删除）。
  CSP 的 `connect-src`、`plugins.updater.endpoints` 里仍然并列写着两个域名（那是启动器自更新用的，与 hub 选择无关）。

- **前端直连下载站要改 CSP**：`tauri.conf.json` 的 `app.security.csp` 必须写上
  `connect-src ... https://dl.ballance.top`，否则 webview 里的 `fetch` 会被
  `default-src 'self'` 静默拦截（只在 webview 控制台报错，业务代码只会看到网络失败）。
  历史上所有网络请求都走 Rust（ureq，不受 CSP 管），所以这是加「补丁页 / 深链读依赖」
  时第一次踩到的坑。同理，以后要显示远程图片得加 `img-src`。
- **本地音效预览要 `media-src`**：`<audio>`（HTMLMediaElement）受 **`media-src`** 管，不受
  `img-src` / `connect-src` 管。`convertFileSrc()` 生成的是**另一个源**的 URL
  （Windows 上 `http://asset.localhost/...`），所以只给 `img-src` 放行时，图片能显示、
  音频却会被 `default-src 'self'` 拦掉，报 `NotSupportedError` + 控制台一条
  `securitypolicyviolation (media-src)`，业务代码只看到「播放失败」。
  修法：`media-src 'self' asset: http://asset.localhost`（与 `img-src` 同源列表）。
  验证方法：`.local-logs/audio-csp-test/` —— 两个端口的双源复现（页面带/不带 `media-src`），
  用无头 Edge 抓 DOM 看 `play()` 结果与 `csp-violation` 事件。
- **CSP 会连内联脚本一起拦**：`default-src 'self'` 下 `securitypolicyviolation` 之外的
  内联 `<script>` 不执行 —— 写临时验证页时要外链 JS，否则页面看起来「没反应」。
- **Windows first**: both platforms ship from the same `release.yml`. `publish-windows` (`windows-latest`) creates the release and owns `latest.json`; `publish-macos` (`macos-latest`, universal dmg) runs **after** it, `gh release upload`s the dmg + `rockoon.app.tar.gz` (+ `.sig`), then merges `darwin-aarch64` / `darwin-x86_64` (both → the same universal tarball) into that `latest.json` and re-uploads it (`--clobber`). Upload the **tarball before the manifest** so clients never see a manifest pointing at a missing asset. Still do **not** move the mac build into the tauri-action matrix — each matrix entry would generate its own `latest.json` and overwrite the other (and macOS bundle keys are just `darwin-<arch>`). `.github/workflows/build-macos.yml` is the manual, artifact-only build (no release) for testing. Details in `CLAUDE.md` → macOS.
- **Hot reload**: Vite ignores `src-tauri/**` (`vite.config.ts`). Rust changes require restarting `pnpm tauri dev`.
- **Vite port 1420 is strict** (`strictPort: true`) — if taken, dev fails rather than incrementing.
- **Release flow**: pushing to the `release` branch (or manual dispatch) triggers `release.yml`: `publish-windows` builds via `tauri-apps/tauri-action` with `submodules: recursive`, signs with `TAURI_SIGNING_PRIVATE_KEY` secret, and publishes a GitHub release tagged `rockoon-v<version>`; then `publish-macos` builds the universal dmg and attaches it to that release (`gh release upload --clobber`). Ordering matters — `publish-macos` downloads this run's `rockoon-io` artifact (the 32-bit `RockoonIO.bmodp` built by the Windows job) and attaches its dmg to the release the Windows job created. Locally on a Mac, `pnpm fetch:bmodp` downloads the latest `rockoon-io` artifact (needs `gh auth login` / `GITHUB_TOKEN`; artifacts expire after 90 days) and otherwise extracts it from the 2.8.13 installer. The updater pulls `latest.json` from that release. **Every release must ship `release-notes/<version>.md`** (Added/Changed/Removed sections, template in `release-notes/_TEMPLATE.md`) — the workflow fails before building without it. That file becomes the GitHub release body *and* the `notes` in `latest.json`, i.e. the changelog shown in the in-app update dialog (`src/components/UpdateNotes.tsx`).
- **Debugging Rust in VSCode**: `.vscode/launch.json` has CodeLLDB configs (`Tauri Development Debug` / `Tauri Production Debug`) with preLaunch tasks `ui:dev` / `ui:build`.
- **File operations** go through the Rust backend (security model) — no direct filesystem access from the frontend.
- **Game files**: `Database.tdb` = game options/scores, `Options.ini` = mod config, `Player.exe` = game executable.
- Tooling dirs `.wolf/`, `.omo/` hold OpenWolf session logs (`memory.md`, `buglog.json`) that are auto-generated edit trails, **not** a reliable description of the current code or of real bugs.
