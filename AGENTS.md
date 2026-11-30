# AGENTS.md

High-signal notes for AI coding sessions in this repo. Rockoon is a Ballance game launcher: **React 18 + TypeScript** frontend, Tauri 2.0 (Rust) backend, and a C++ BMLPlus native module. Windows first, plus an experimental macOS port via Wine (see `CLAUDE.md` → macOS). Deeper architecture notes live in `CLAUDE.md`.

> **Frontend is React, not Vue.** The codebase was migrated from Vue 3 to React; `src/` contains **no `.vue` files** and type-checking uses `tsc`, not `vue-tsc`. Any remaining mention of Vue / Pinia / Naive UI / shadcn-vue anywhere in this repo (including `.wolf/` logs) is stale — trust the code.

## Commands

```bash
pnpm install          # must be pnpm (not npm/yarn)
pnpm tauri dev        # full dev: runs `pnpm dev` (vite :1420) + Rust backend. RUST_LOG=info preset.
pnpm dev              # frontend-only (vite, no backend)
pnpm build            # UI + C++ module (runs build:ui then build:bmodp)
pnpm build:ui         # tsc --noEmit + vite build (type-check gates the build)
pnpm build:bmodp      # C++ module via src-bmodp/build.ps1
pnpm tauri build      # release bundle (nsis installer + updater artifacts)
pnpm lint             # eslint + prettier + stylelint (all with --fix)
pnpm icon             # regenerate app icons from public/logo.png
pnpm update-all       # pnpm update + cargo update
```

No test suite exists. Do not invent test commands; verify changes by running the app or `pnpm build:ui` (type-check).

## First-time setup gotchas

- **Git submodule**: `src-bmodp/3rd-party/Virtools-SDK-2.1` is a submodule. Clone with `git submodule update --init --recursive` before any C++ build.
- **原版游戏包**: `pnpm tauri dev` / `pnpm tauri build` 会先跑 `pnpm fetch:game`，把约 65MB 的内嵌游戏包下载到 `src-tauri/resources/game/`（gitignore）。如果只跑 `cargo build` / `cargo test`，先手动跑一次 `pnpm fetch:game`，否则 tauri-build 找不到这个资源会失败（依赖它的 Rust 测试会跳过）。
- **BMLPlus SDK**: `build.ps1` auto-downloads it (version pinned in `src-bmodp/config.ps1`) into `src-bmodp/3rd-party/BMLPlus/` on first build. Set `BMLP_PROXY` in `config.ps1` if behind a proxy.
- **C++ is 32-bit**: CMake invokes `-A Win32` because Ballance is a 32-bit game. The built `RockoonIO.bmodp` is copied to `src-tauri/resources/builtin-mods/` and bundled as a Tauri resource. Requires CMake 4.0+ and C++20.
- `pnpm tauri build` triggers `pnpm build` via `beforeBuildCommand`, so the C++ module rebuilds automatically — but only if the submodule is present.

## Architecture

Communication flow: `React Component → store/service → src/backend wrapper → tauri invoke → Rust #[command]`.

### Frontend (`src/`)

- **Backend abstraction (`src/backend/index.ts`)**: All `invoke()` calls live here. The default export merges four groups: `common` (log, window, devtools), `ballance` (options, launch config, mod config), `fs` (file ops, unzip, skybox analysis), `process` (execute/kill/check), plus BRP helpers (`validateBrp`, `importBrp`, `startBrpImport`, `cancelBrpImport`). Import `backend` from `@/backend` and call methods. **Never call `invoke()` directly** from components or stores.
- **Instance detection (`src/backend/instance.ts`)**: `instanceBackend` uses file `checklists` (`ballance` / `bml` / `bmlp` / `newPlayer`) to identify a game folder; arrays in a checklist mean "any of these files". Also builds default options and installs the built-in mod.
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
  `tauri.macos.conf.json` / `tauri.lite.conf.json` **故意不写 `version`** —— 配置是叠加的，不写就继承主配置，
  所以标准版 / macOS / lite 三个产物天生同版本（NSIS 包名、`latest.json` 都跟它走）。
  发版流程：改这里的 `version` → `pnpm version:sync`（把 `package.json` 对齐；CI 里 `pnpm version:check`
  不一致直接拒发，release / build-macos / lite 三个 job 都会跑）→ 写 `release-notes/<版本>.md`
  （CI 缺了直接拒发）→ `chore: bump x.y.z` 提交并 push 到 `release` 分支。

### C++ module (`src-bmodp/`)

BMLPlus plugin (`RockoonIO.bmodp`) built via CMake + `build.ps1`. Sources in `src/`, third-party in `3rd-party/` (Virtools-SDK submodule + downloaded BMLPlus SDK). `.clangd` present; CMake exports `compile_commands.json`.

## Style (non-defaults only)

- **Prettier** (`.prettierrc.js`): double quotes, `arrowParens: "avoid"`, `trailingComma: "none"`, `bracketSpacing: true`.
- **ESLint**: flat config in `eslint.config.js` is the only active config (`.eslintrc.js` has been removed). JSX elements self-close. `@typescript-eslint/no-explicit-any` is OFF. Unused vars/args prefixed with `_` are ignored. `consistent-type-imports` enforced (inline `import type`).
- **TypeScript**: `strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` — unused imports/vars fail `pnpm build:ui`. Target ES2022.
- React: function components with hooks (`export default function View()`); TSX files are `PascalCase` (`src/views/GameConfig.tsx`) and re-exported through `routers/menu.ts`. Reusable UI components live in `src/components/`, primitives in `src/components/ui/`.
- UI is **shadcn (React, "new-york" style)** on Tailwind v4 (`components.json`, CSS variables in `src/assets/styles.css`, `cn()` in `@/lib/utils`) — add primitives via the shadcn CLI, do not hand-roll them. Icons are `lucide-react`. Toasts via `sonner`. Dialogs/messages via `@/utils/ui/feedback` + `@/utils/ui/dialog-store` and `GlobalDialogHost.tsx`. **Do not add another UI library** — extend the existing shadcn set.
- Rust: `?` propagation, `thiserror` for errors, `log` crate macros (`info!`, etc.).

## 地图 / mod 更新检查

`src/services/resourceUpdates.ts`：Rust `hash_instance_resources`（`commands/resources.rs`，Maps 递归、Mods 只看根目录，含 `.disable`，按路径+大小+修改时间缓存）算出文件本身的 sha256，再 `POST /packages/by-hash` 反查（规则在下载站 `AGENTS.md`）。结果放 `useResourceUpdatesStore`，键是 `resourceKey(路径)`。

- **三个时机**：打开启动器（`components/ResourceUpdateGuard.tsx`，每次运行一次）、开游戏（`launcher.ts` 的 `passResourceUpdateCheck`，最多等 2.5 秒，失败放行；对话框没挂载的 TAS 窗口跳过）、进地图 / 模组页（`useResourceUpdateCheck`）。
- 弹窗只提示 `seenResourceUpdates`（pref）里没记过的新版，「稍后」/「继续启动」后同一版本不再弹；页面右上角与行尾的更新按钮不受影响。
- **更新**（`updateResources`）走 `importFromUrl`，靠 `onInstalled` 收尾：安装器只往 Maps / Mods 根目录放，所以要把新文件挪回旧文件的文件夹、删掉改了名的旧文件、保持禁用状态。游戏运行时不让更新。

## 原版游戏安装（内嵌，离线）

原版游戏包内嵌在启动器里，安装 = 解压本地 zip，**不联网**；补丁仍然从下载站装。

- **包** `src-tauri/resources/game/ballance-original.zip`（完整原版游戏，约 65MB，含
  Textures/Sounds）。它**不进 git**：`pnpm fetch:game`（`scripts/fetch-game.mjs`，PIN 里有
  version/size/sha256）在构建前从下载站 `/game/info` 与 `/game/download` 取到该位置；
  `tauri.conf.json` / `tauri.macos.conf.json` 的 `beforeDevCommand` / `beforeBuildCommand`
  已接好，CI 两个平台也缓存这个目录。下载站上的包和 PIN 不一致时脚本直接报错 ——
  内置包必须和入库的 `manifest.json` 是同一份。
- **安装**：`backend.startInstall(targetDir)` → Rust `start_game_install`
  （`commands/game.rs`）解压内置包，进度走 `game-install:*` 事件（阶段 `importing`，
  百分比按解压后字节算），可取消（取消会删掉这次写出的文件）。装完校验
  `Bin/Player.exe`，前端再把它设为当前实例、按勾选装补丁。
- 开发构建没跑过 `pnpm fetch:game` 时，Rust 会报「启动器里没有内置的原版游戏包」；
  `cargo test` 里依赖内置包的测试会跳过并打印提示。

## 纯启动器 lite 构建（不带原版游戏包）

同一份代码、两套产物：标准版内嵌原版游戏包，lite 版只当启动器。**不做编译期 feature、不删功能代码**
—— 标准版还要装游戏，删了就得维护两套前端。

- **产物是单个 portable exe，没有安装包**：`pnpm tauri:lite`（= `tauri build --config
  src-tauri/tauri.lite.conf.json --no-bundle`，另有 `pnpm tauri:dev:lite`）只产出
  `target/release/rockoon.exe`（2.8.11 实测 **17.2 MiB**，含内嵌的 `RockoonIO.bmodp` 与 5.3MB 关卡包），
  发布时改名成 `rockoon-lite_<版本>_x64.exe`（跟标准版 `rockoon_<版本>_x64-setup.exe` 一个风格）。
  用户直接丢进游戏文件夹就行，没有卸载项、也不需要签名密钥。
- **lite 也能自升级**（自 2.8.11）：没有安装器可用，所以 `commands/lite_update.rs` 自己干 ——
  读 release 里的 `lite.json`（版本 / url / sha256 / size / notes）→ 下到 `<exe>.new` →
  校验 → **运行中的 exe 不能覆盖但能改名**：旧的改成 `<exe>.old`、新的顶上去 →
  `cmd` 隔 3 秒拉起新 exe 后 `exit(0)`（先退自己，否则单实例插件会把新进程顶掉）→
  下次启动开局 `cleanup_old_exe` 删 `.old`。前端在 `services/updater.ts` 里分两条路：
  `selfUpdate` 走更新插件，`portableUpdate` 走这套，弹窗与下载任务页表现完全一致。
  **lite 的条目不进 `latest.json`**（那个是更新插件的），进去了只会把 lite 用户换成标准版。
- lite 配置只覆盖四处：`productName: "Rockoon Lite"`、`identifier: com.ghomist.rockoon.lite`、
  `bundle.resources: []`（什么都不带）、`plugins.updater.endpoints: []` +
  `createUpdaterArtifacts: false`；`beforeBuildCommand` 换成 `pnpm build`（不跑 `fetch:game`）。
- **内置模组与关卡包都不靠旁文件**：`RockoonIO.bmodp` 与 `resources/vanilla/levels.br` 都在
  `build.rs` 里 `include_bytes!` 进二进制（`src/common/assets.rs` 的 `BUILTIN_MOD` / `VANILLA_LEVELS`，
  文件不存在就 `None`，所以 `cargo check` 不用先跑 C++），`bundle.resources: []` 才成立。
  `commands/fs.rs` 的 `install_rockoon_mod` 先找 resources 目录里的文件（标准版），找不到就用嵌入的
  那份（lite）。原版素材清单是 `include_str!`，运行时本来就不需要旁文件。
- **WebView2 要靠系统**：portable 没有安装器，所以 `src/common/webview2.rs` 在建窗口之前查一次
  注册表（`EdgeUpdate\Clients\{F3017226-…}\pv`，三处：HKLM / WOW6432Node / HKCU），缺了就弹原生
  `MessageBoxW` 并可以把下载页 `ShellExecuteW` 出去，然后退出 —— 否则用户看到的是「双击没反应」。
- **运行时判定**：Rust `commands/app.rs` 的 `capabilities` —— `bundledGame` 看内置游戏包**在不在**
  （`GAME_ARCHIVE_REL` 能不能 resolve 成文件），`vanillaRestore` 看内嵌关卡包在不在
  （`assets::VANILLA_LEVELS`，两种产物都有），`selfUpdate` 看 `plugins.updater.endpoints` 是不是
  空数组，`portableUpdate` 就是它的反面（= lite 自己换 exe）。
  前端读进 `src/stores/capabilities.ts`（`initStores` 里在 `booted` 之前先问完，免得闪一下用不了的按钮）。
- **新增靠内置包 / 升级能力的入口，必须用这几个标志包住**（现在的清单）：`views/Start.tsx` 与
  `views/Settings.tsx`、`views/Onboarding.tsx`（首次引导里的「下载原版游戏」）用 `bundledGame`；
  `views/Patches.tsx`（原版素材卡片 + `checkVanilla`）与 `services/launcher.ts` 的 `passVanillaCheck`
  用 `vanillaRestore`（lite 也有）；`main.tsx` 的自动检查更新用 `selfUpdate || portableUpdate`，
  设置页「检查更新」用同一个判断。漏一个，lite 用户就会点到一个必然失败的按钮。
- **两个产物可以共存在一台机器上**（identifier 不同 → 各自的配置 / 日志目录，productName 不同 →
  各自的安装目录），但「当前实例」也是各自记的。两者都自升级，但走的是两套清单：标准版看
  `latest.json`（更新插件 + NSIS），lite 看 `lite.json`（自己换 exe）。
- **发布**：`.github/workflows/release.yml` 的 `publish-lite` job（`needs: publish-windows`，
  等 release 建好再 `gh release upload` 那个 portable exe **和 `lite.json`**，并同时传一份 artifact）。
  `lite.json` 由 job 里一段 node 生成（version / url / sha256 / size / notes，notes 取自
  `release-notes/<版本>.md`），**先传 exe 再传清单**，否则已经装了 lite 的人会看到一个指向
  还不存在的资产的清单。下载站那边要单独加条目（不在本仓库）。
- **版本号跟标准版一致**：`tauri.lite.conf.json` **不写 `version`**（叠加配置，不写就继承
  `tauri.conf.json`），所以同一个 tag 下两个产物：`rockoon_<版本>_x64-setup.exe`（安装包）与
  `rockoon-lite_<版本>_x64.exe`（portable）。改版本只改主配置那一处，再 `pnpm version:sync`
  对齐 `package.json` 和 `src-tauri/Cargo.toml`（`pnpm version:check` 不一致时三个 job 都直接拒发）。

## 实例选择（记住的路径 → 启动器所在文件夹）

`initStores()`（`src/stores/index.ts`）的顺序：先 `loadInstance(pref.instancePath)`，没记住或已失效
就 `adoptAdjacentInstance()`（`stores/app.ts`）→ `instanceBackend.getAdjacentInstance()`（`src/backend/instance.ts`）
→ Rust `app_dir`（Windows = exe 目录，macOS 上溯到放 `.app` 的目录）→ `getInstanceData()` 按 checklists 判断。
命中就当成当前实例并写回 `pref.instancePath`。

- 这是给「绿色版」准备的：把 `Rockoon.exe` 丢进游戏目录，一进启动器就直接认到那份游戏，不用先手动选目录。
- 判断标准与手动选目录**完全一样**（同一个 `getInstanceData` 的 checklists），不是游戏目录就静默返回
  null、什么都不改。

## Patches (download-site patches)

补丁页（`/patches`）不是本地文件管理页：它对接下载站的补丁资源（BML / BML+ / 新 Player）。

- **清单来源**：`GET https://dl.ballance.top/patches`。每一项自带安装提示：
  `install_target`（`game` = 游戏根 / `bin` = 游戏根下的 Bin）、`strip_top_level`
  （上游包外层是否多套一层目录，新 Player 包是）、`marker`（装完用来校验的文件）。
  启动器不写死组件清单 —— 新增补丁只改下载站配置。
- **版本号有两套，别弄混**：`GET /packages/{id}/versions` 里 `version` 是文件序号
  （1、2、3…，用于下载与删除），`note` 才是与上游 GitHub 对齐的版本号（如 `v0.3.13`）。
  下载地址用序号：`/packages/{id}/versions/{序号}/download`；传 tag 会 422。
  对用户展示、与 `latest` 对比、记录已装版本，都用 `note`。
- **安装**：`backend.patches.install(url, targetDir, stripTopLevel)` → Rust
  `start_patch_install`，与原版游戏安装共用 `game-install:*` 事件与 `cancelInstall`。
  装完校验 `marker` 是否存在，然后把版本记进 pref store 的 `patchVersions`。
- **更新提醒**：`PatchUpdateWatcher` 启动时只检查**装过的**补丁（没装过的不打扰，
  安装入口在补丁页）；用户点「稍后」会把版本写进 `seenPatchVersions`，同一版本不再提示。
- **装原版游戏时**会先弹 `PatchOptionsDialog`，默认勾选新 Player + BML+（BML+ 依赖
  新 Player，按这个顺序装），失败不推翻已装好的游戏，只提示去补丁页重试。
- 手动装的补丁没有版本记录：界面显示「已安装（版本未知）」，更新按钮仍可用。

## 原版素材校验（3D Entities）

启动器内置了一份原版游戏的文件哈希，用来发现「关卡 / 组件被换掉」并一键恢复；恢复用的文件
取自**内嵌的关卡包**（`src-tauri/resources/vanilla/levels.br`，标准版与 lite 版都嵌进二进制。
以前是直接从整包游戏里取 —— lite 不带整包，所以单独抽了一份，`bundle.resources: []` 才成立）。

- **清单** `src-tauri/resources/vanilla/manifest.json`（359 个文件的 sha256，编译时
  `include_str!` 嵌进二进制，运行时不依赖它还在）。
- **关卡包** `src-tauri/resources/vanilla/levels.br`（约 5.3MB）：清单里那 51 个 nmo 的
  **brotli 压缩 tar**（19.2MB → 5.3MB），运行时用 `brotli-decompressor` 解到内存再按需取文件。
  生成：`node tools/pack-vanilla-levels.mjs <解压好的原版游戏>`（只读清单里的文件，其余一律不要）；
  它**入库**，不靠 `fetch:game`。
- **重新生成清单**：`powershell -File tools/gen-vanilla-assets.ps1 -SourceDir <解压好的原版游戏>`
  （下载 `https://dl.ballance.top/game/download` 解压到一个空目录即可），只生成清单。
  换原版包时三件事一起做：上传新包到下载站 → 改 `scripts/fetch-game.mjs` 的 PIN →
  `pnpm fetch:game --force`（换原版包时还要重跑 `tools/pack-vanilla-levels.mjs`），然后跑
  `cargo test --lib vanilla`（校验清单项数、关卡包与清单哈希一致、modified/missing 判定；
  关卡包入库，所以这三个测试在干净 clone 上也能跑）。
- **校验范围只有** `3D Entities/**/*.nmo`（扩展名大小写不敏感，原版 `.nmo`/`.NMO` 混用）：
  13 个关卡 + 组件共 51 个文件。Bin、材质、音效不在范围内。
- **启动时校验**：`src/services/launcher.ts` 的 `passVanillaCheck()` 在 `launchInstance()` 里跑
  （`launchMap()` 不校验 —— 玩家就是故意去玩自定义地图的）。不一致就弹
  `src/components/VanillaGuard.tsx`（挂在 `MainLayout` 里，因为它要用 router 跳补丁页）：
  「仍然启动 / 去补丁页恢复 / 取消」。**没挂这个对话框的窗口（TAS 编辑器）会跳过校验**，
  否则 `await` 永远等不到人点按钮，启动就卡死了。
- **一键恢复**：补丁页顶部的「原版游戏素材」卡片 → `backend.vanilla.restoreLevels()` →
  Rust `restore_vanilla_levels`（从内置游戏包里按清单取文件）。只覆盖清单里的 nmo，
  已经是原版的跳过，`3D Entities` 里多出来的文件（别人装的自定义关卡等）**不动**。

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
- **Release flow**: pushing to the `release` branch (or manual dispatch) triggers `release.yml`: `publish-windows` builds via `tauri-apps/tauri-action` with `submodules: recursive`, signs with `TAURI_SIGNING_PRIVATE_KEY` secret, and publishes a GitHub release tagged `rockoon-v<version>`; then `publish-macos` builds the universal dmg and attaches it to that release (`gh release upload --clobber`). Ordering matters — `pnpm fetch:bmodp` extracts `RockoonIO.bmodp` out of **this version's** Windows installer, and silently falls back to the latest release when the tag isn't published yet. The updater pulls `latest.json` from that release. **Every release must ship `release-notes/<version>.md`** (Added/Changed/Removed sections, template in `release-notes/_TEMPLATE.md`) — the workflow fails before building without it. That file becomes the GitHub release body *and* the `notes` in `latest.json`, i.e. the changelog shown in the in-app update dialog (`src/components/UpdateNotes.tsx`).
- **Debugging Rust in VSCode**: `.vscode/launch.json` has CodeLLDB configs (`Tauri Development Debug` / `Tauri Production Debug`) with preLaunch tasks `ui:dev` / `ui:build`.
- **File operations** go through the Rust backend (security model) — no direct filesystem access from the frontend.
- **Game files**: `Database.tdb` = game options/scores, `Options.ini` = mod config, `Player.exe` = game executable.
- Tooling dirs `.wolf/`, `.omo/` hold OpenWolf session logs (`memory.md`, `buglog.json`) that are auto-generated edit trails, **not** a reliable description of the current code or of real bugs.
