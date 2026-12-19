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

Communication flow: `React component → store / service → src/backend wrapper → Wails binding (src/wailsjs) → Go method on *App (internal/app)`.

### Frontend (`src/`)

- **Backend abstraction (`src/backend/index.ts`)**: the only place that calls the generated Wails bindings (`src/wailsjs/go/app/App`). Import `backend` from `@/backend`; **never call `WailsApp.*` / `window.go` directly** from components or stores. `src/platform/*` wraps the Wails runtime (events, dialogs, window, paths).
- **Instance detection (`src/backend/instance.ts`)**: a folder counts as a game when `GAME_FILES` all exist; Player / BML / BML+ (and their versions) come from Go `GameComponents` (see「补丁与版本识别」). Reading `Database.tdb` retries before giving up; an unreadable file is copied to `Database.tdb.broken-<time>` before defaults are written.
- **Stores (`src/stores/`)** — **zustand**: `app` (selected instance + running process), `pref` (launcher settings, persisted to `<UserConfigDir>/Rockoon/config.json`), `instanceState` (`<instance>/.rockoon/instance.json`), `profiles` (option profiles in `<instance>/.rockoon/profiles.json`, plus `Bin/Player.ini` and `ModLoader/Configs`), `downloads` (task center).
- **Game options (`src/stores/options.ts`) — read this before touching options.** `Database.tdb` holds options *and* unlocks / highscores, and the game rewrites the whole file on exit. So: edit only through `editOptions()` (works on a copy, refuses while the game runs); the write-back watcher skips objects that were just read from disk (`optionsOrigin.ts`); after the game exits `launcher.ts` reloads the file (`reloadOptionsFromDisk`). Profile switches are refused while the game runs for the same reason.
- **Services (`src/services/`)**: plain functions. `launcher.ts` (every launch path goes through `exclusiveLaunch`: no double launch, no second game), `brp.ts` (BRP import), `updater.ts` (single-file self-update, "skip this version", flushes pending writes before restarting).
- **Router (`src/routers/`)**: `menu.ts` defines the sidebar menu **and** the route→component mapping; `index.tsx` builds the `<Route>` tree. `<MemoryRouter>` in `main.tsx`. Adding a page = add an entry to `menu.ts`.
- **Error boundaries (`src/components/ErrorBoundary.tsx`)**: one around the whole window (`main.tsx`), one around the routes (`App.tsx`, reset on navigation) so a crashing page keeps the sidebar usable.
- **i18n (`src/i18n/index.ts`)**: zustand-based; globs `src/i18n/languages/*.json` (`en.json`, `zh.json`), `t()` with dotted keys and `{param}` interpolation, falls back to English.
- **Logger (`src/utils/logger.ts`)**: `registerLoggers()` hooks `console.*` and forwards to the Go log via `backend.log()`.
- **Global types (`src/types/*.d.ts`)**: `Instance`, `BallanceOptions`, `ModConfig`, BRP types, etc. are ambient — no imports needed.
- **TAS editor** lives in its own repository (`ballance-tas-editor`); the launcher only keeps `RockoonIO.bmodp`'s frame pacer.
- Path alias: `@/` → `src/`.

### Backend (`main.go` + `internal/`)

- `main.go` embeds `dist/` and starts Wails (single-instance lock forwards deep links to the running window). Every exported method on `*App` (`internal/app/*.go`) is a frontend command; after adding / changing one run `wails generate module` (or any `wails build` / `wails dev`) to refresh `src/wailsjs`, then expose it in `src/backend/index.ts`.
- Errors are plain Go `error`s; the binding rejects the promise with the message, so user-facing messages are written in Chinese on the Go side.
- **Crash-safe files (`internal/fsutil`)**: `WriteFileAtomic` (temp file + fsync + rename) for every config / save file — `Database.tdb`, mod configs, `Player.ini`, `config.json`, `profiles.json`; `Stage` for multi-file installs (BRP, patches, game package): files are written as `*.rockoon-part` and swapped in only when everything extracted, so cancel / failure leaves the folder untouched. `PreserveCorrupt` keeps an unparsable file as `*.broken-<time>` instead of overwriting it.
- **Config files are patched, never regenerated**: `SaveModConfig` / `SaveLaunchConfig` (`internal/ballance/config.go`) only replace changed values in the existing file (comments, order, header, CRLF and unknown lines survive; unchanged saves don't touch the file). `SaveOptions` loads `Database.tdb` first so unknown tables survive.
- **Downloads (`internal/app/transfer.go`)**: every HTTP download checks the status code (a 404 page is not a package), aborts after 45 s without data, and cancellation closes the connection immediately. Network clients come from `internal/netcfg` (proxy-aware) — never `http.Get` directly.
- Ballance logic (`internal/ballance/`): `options.go` + `tdb.go` (`Database.tdb`), `config.go` (mod configs / `Player.ini`), `brp.go` (BRP validation / install), `components.go` (Player / BML / BML+ version detection). Win32 helpers in `internal/win32` (process launch incl. UAC wrapper, Recycle Bin, registry).
- Legacy Tauri 2.x users: `legacy_tauri_*.go` migrates their WebView2 preferences once; the release still publishes a signed `latest.json` so old installs auto-upgrade.

## Style (non-defaults only)

- **Prettier** (`.prettierrc.js`): double quotes, `arrowParens: "avoid"`, `trailingComma: "none"`, `bracketSpacing: true`.
- **ESLint**: flat config in `eslint.config.js` is the only active config (`.eslintrc.js` has been removed). JSX elements self-close. `@typescript-eslint/no-explicit-any` is OFF. Unused vars/args prefixed with `_` are ignored. `consistent-type-imports` enforced (inline `import type`).
- **TypeScript**: `strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` — unused imports/vars fail `pnpm build:ui`. Target ES2022.
- React: function components with hooks (`export default function View()`); TSX files are `PascalCase` (`src/views/GameConfig.tsx`) and re-exported through `routers/menu.ts`. Reusable UI components live in `src/components/`, primitives in `src/components/ui/`.
- UI is **shadcn (React, "new-york" style)** on Tailwind v4 (`components.json`, CSS variables in `src/assets/styles.css`, `cn()` in `@/lib/utils`) — add primitives via the shadcn CLI, do not hand-roll them. Icons are `lucide-react`. Toasts via `sonner`. Dialogs/messages via `@/utils/ui/feedback` + `@/utils/ui/dialog-store` and `GlobalDialogHost.tsx`. **Do not add another UI library** — extend the existing shadcn set.
- Go: `gofmt`; wrap errors with context (`fmt.Errorf("...: %w", err)`); write files through `internal/fsutil`.

## 内置资源站页面（`/hub`）

用资源站的接口做的原生页面，**不嵌资源站网页**。只做匿名只读浏览 + 安装；上传、发评论、审核要论坛登录，仍在网页上。

- `services/hubApi.ts`（只读接口、缩略图地址）→ `stores/hub.ts`（筛选、列表、详情栈、安装中）→ `views/Hub.tsx` + `views/components/hub/`。
  类型在 `types/hub.d.ts`，字段保持后端的 snake_case；日期是东八区的 `YYYY-MM-DD`，按字面显示。
- 状态放 store 是因为切页会重挂载。详情不占路由，是 `stack`（依赖、合集里的地图可以一层层点进去）；
  别的页面要打开某个资源：`useHubStore.getState().open({ type: "package", id })` 再 `navigate("/hub")`。
- **安装与 `rockoon://import` 深链是同一个函数**：`services/hubInstall.ts` 的 `installFromHubUrl`；合集走 `startBundleImport`。
  地址里带 `/versions/{n}/download` 时装那个历史版本。
- `tas`（BallanceTAS 录像，平铺的 `.tas`）照常走 BRP 安装，目标是 `ModLoader/TAS/`（`internal/ballance/brp.go` 的 `targetForCategory` / `validateTas`，规则同下载站 V22）。
- 两类资源不能当 BRP 装：`tool`（原始文件，交给浏览器下载）、`source_key` 非空（上游补丁，跳补丁页；`bbp-*` 跳制图工具页）。
- 「已安装 / 有新版」来自下面的 hash 反查，所以只有地图和模组有。
- 描述与评论是用户写的 Markdown：不要加 `rehype-raw`；链接最终走 ShellExecute，`HubMarkdown.tsx` 只放行 http / https。

## 地图 / mod 更新检查

`src/services/resourceUpdates.ts`：Go `HashInstanceResources`（`internal/app/commands_extra.go`，结果缓存在 `<配置目录>/resource-hashes.json`，Maps 递归、Mods 只看根目录，含 `.disable`，按路径+大小+修改时间缓存）算出文件本身的 sha256，再 `POST /packages/by-hash` 反查（规则在下载站 `AGENTS.md`）。结果放 `useResourceUpdatesStore`，键是 `resourceKey(路径)`。

- **三个时机**：打开启动器（`components/ResourceUpdateGuard.tsx`，每次运行一次）、开游戏（`launcher.ts` 的 `passResourceUpdateCheck`，最多等 2.5 秒，失败放行；对话框没挂载的 TAS 窗口跳过）、进地图 / 模组页（`useResourceUpdateCheck`）。
- 弹窗只提示 `seenResourceUpdates`（pref）里没记过的新版，「稍后」/「继续启动」后同一版本不再弹；页面右上角与行尾的更新按钮不受影响。
- **更新**（`updateResources`）走 `importFromUrl`，靠 `onInstalled` 收尾：安装器只往 Maps / Mods 根目录放，所以要把新文件挪回旧文件的文件夹、删掉改了名的旧文件、保持禁用状态。游戏运行时不让更新。

## 原版游戏安装（从下载站下载）

启动器不内置原版游戏包。安装 = 从下载站下载 `/game/download`（约 65MB）并解压。

- **前端**：`services/game.ts` 的 `useVanillaInstall` 先读 `/game/info` 拿 sha256（读不到就不校验，照装），
  再调 `backend.startInstall(hubUrl("/game/download"), sha256, targetDir)`。地址经 `hubUrl`，跟随用户选的下载站域名。
- **后端**：Go `StartGameInstall`（`internal/app/commands_game.go`）断点续传下载 → 核对 sha256 → 解压（进度走
  `game-install:*` 事件，阶段 `connecting` → `downloading` → `importing`，可取消；取消会删掉这次写出的文件）→
  校验 `Bin/Player.exe`。前端再把它设为当前实例、按勾选装补丁。
- 下载站上的游戏包自带新 Player 0.3.9（vc6 构建）；补丁仍然各自从下载站装。

## 安装版与单文件版

一次 Windows 构建（`wails build`）产出 `build/bin/rockoon.exe`，发布成两种形式：

- **安装版**：CI 用 NSIS 把同一个 exe 打成 `rockoon_<版本>_x64-setup.exe`。
- **单文件版**：同一个 exe 改名为 `rockoon_<版本>_x64-portable.exe`。旁边不需要任何文件：`dist/`、内置模组
  `RockoonIO.bmodp`、原版 hash 清单都由 `//go:embed` 嵌进二进制（`main.go`、`internal/assets/assets.go`）。
- **运行时区分**：`platform_windows.go` 的 `platformIsPortable()`；`Capabilities()` 据此返回 `selfUpdate` / `portableUpdate`，
  前端存在 `src/stores/capabilities.ts`。
- **自更新**（`PortableUpdateCheck` / `Download` / `Install`，`updater_windows.go`）：读 release 里的 `portable.json`
  → 下到 `<exe>.new` → 校验 → 运行中的 exe 改名为 `<exe>.old`、新的顶上 → 重启；下次启动 `CleanupOldExe` 删掉 `.old`。
  启动时的静默检查会先在后台下好再提示；用户可勾「跳过此版本」（pref `skippedUpdateVersion`）。
- **兼容 2.x**：2.x 安装版读签过名的 `latest.json`、旧 Lite 读 `lite.json`，CI 都会生成，老用户无感升级到 3.x。
- **deep link（`rockoon://`）**：每次启动都把 `HKCU\Software\Classes\rockoon` 指向当前运行的 exe；
  已在运行时由单实例锁把链接转给正在运行的窗口（`OnSecondInstanceLaunch` → `deep-link:open-url` 事件）。

## 实例选择（记住的路径 → 启动器所在文件夹）

`initStores()`（`src/stores/index.ts`）的顺序：先 `loadInstance(pref.instancePath)`，没记住或已失效
就 `adoptAdjacentInstance()`（`stores/app.ts`）→ `instanceBackend.getAdjacentInstance()`（`src/backend/instance.ts`）
→ Go `AppDir`（Windows = exe 目录，macOS 上溯到放 `.app` 的目录）→ `getInstanceData()` 按 checklists 判断。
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
- **版本识别读文件本身**（Go `internal/ballance/components.go` → `GameComponents`），不依赖安装记录，手动装的也认得出：
  读 PE 版本资源里的 `VS_FIXEDFILEINFO`。上游全部发布物（2026-12 核对）：
  新 Player v0.3.0 ~ v0.3.9 的 `Bin/Player.exe` 为 `0.3.N.0`；BML+ v0.3.0 ~ v0.3.14 的 `BuildingBlocks/BMLPlus.dll` 为 `0.3.N.0`；
  BML 0.3.24 ~ 0.3.40 的 `BuildingBlocks/BML.dll` 为 `0.3.0.NN`（补丁号在第四段）。
  BML 0.3.31 的 DLL 与 0.3.30 逐字节相同，按 0.3.31 算（单测见 `internal/ballance/ballance_test.go` 的 `TestDetectComponents`）。
- **新 Player 与原版 Player 不能按大小区分**（下载站游戏包里的 0.3.9 vc6 构建正好 155648 字节，与原版一样）：
  看内容特征——版本信息公司名 `Kakuty`（UTF-16，v0.3.0 起都有）或 `Player.ini` 字符串（v0.3.3 起都有）。
  0.3.9 不再读 `[Graphics]` 下的 17 个渲染选项（上游 d70e413），`renderOptions` 按 exe 里有没有 `DisableDithering` 判断，
  设置页据此隐藏这些选项。
- **版本号有两套，别弄混**：`GET /packages/{id}/versions` 里 `version` 是文件序号
  （1、2、3…，用于下载与删除），`note` 才是与上游 GitHub 对齐的版本号（如 `v0.3.13`）。
  下载地址用序号：`/packages/{id}/versions/{序号}/download`；传 tag 会 422。
  文件里读出的版本（`0.3.14`）由 `patches.ts` 的 `asTag` 写成下载站 tag 的样式（BML+ / 新 Player 带 `v`，BML 不带）再比较。
- **安装**：`backend.patches.install(url, targetDir, stripTopLevel)` → Go
  `StartPatchInstall`，与原版游戏安装共用 `game-install:*` 事件与 `cancelInstall`。
  装完校验 `marker` 是否存在，并在游戏目录的 `ModLoader/.rockoon-patch.json` 记下版本（只在读不出文件版本时兜底）。
- **更新提醒**：`PatchUpdateWatcher` 启动时只检查**装过的**补丁（没装过的不打扰，
  安装入口在补丁页）；用户点「稍后」会把版本写进 `seenPatchVersions`，同一版本不再提示。
- **装原版游戏时**会先弹 `PatchOptionsDialog`，默认勾选新 Player + BML+（BML+ 依赖
  新 Player，按这个顺序装），失败不推翻已装好的游戏，只提示去补丁页重试。

## 原版素材校验与恢复

启动器只内置原版游戏的 **hash 清单**（`internal/assets/vanilla/manifest.json`，359 个文件，`//go:embed`），
不内置任何游戏文件。恢复从下载站安装对应的原版补丁包。

- **分组**（Go `VerifyVanilla`，`internal/app/commands_extra.go`；前端 `src/services/vanilla.ts`；扩展名大小写不敏感）：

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
  下载站上的各原版补丁包，再跑 `go test ./internal/...`（各组文件数必须与补丁包一致）。

## 制图工具（Blender + BBP）

- 页面 `src/views/Mapping.tsx`（`/mapping`），逻辑 `src/services/mapping.ts`，后端
  `internal/app/commands_extra.go`（`Blender*`）；地图页每行的笔形按钮调 `editMapInBlender()`。
- **Blender 不代装**：`BlenderFind` 只找本机已装的（Windows 卸载项注册表 / Program Files /
  Steam / PATH；macOS `/Applications/Blender*.app`），用户手选的存在 pref `blenderPath`。
- 与 Blender 交互一律 `blender -b --python <脚本> -- 参数`，脚本在 `internal/assets/blender_py/`
  （`//go:embed` 进二进制，运行时写到临时目录），结果是 stdout 里一行 `ROCKOON_…`。
- **BBP 一键安装**：上游 `yyc12345/BallanceBlenderHelper` 已归档，**优先从下载站装**（`latestBbpRelease()`：
  `hubFetch` 列 `x-patch` 找 `source_key` = `bbp-windows` / `bbp-macos`，取当前版本的序号下载地址；
  下载站这两个是一次性存档、不周期同步，见 `ballance-resource-hub/docs/patches.md`），
  下载站不通才回落 GitHub 最新 release（Go `BbpLatestRelease`）→
  删掉旧的 `<user_default 扩展目录>/bbp_ng` → 复用 `StartPatchInstall` 解压（进度在下载任务）→
  `configure.py` 启用并把 `ballance_texture_folder` 设成当前游戏的 Textures。
  **不要**改用 `blender --command extension install-file`：BBP 已启用时它会把 BMap.dll
  载进执行命令的那个 Blender，覆盖安装报 `BMap operation failed`。Blender 开着时旧目录删不掉，提示用户先关。
- 一键编辑 = GUI 启动 Blender 跑 `open_map.py`：清空默认场景 → 设材质目录 → `bbp.import_virtools`
  （导入编码为空时补 cp1252 / gbk，否则 BBP 拒绝导入）。
- 最新 BBP（v4.4）要求 Blender ≥ 4.5；上游只发 windows-amd64 / macos-arm64 / linux-amd64 三个包。

## 游戏录制（`/recording`）

录制在**游戏进程里**由内置模组 RockoonIO 完成（`src-bmodp/src/rec/`，`RecordingHooks.cpp` 接到 mod 生命周期），启动器只读它写下的文件。

- **设置跟实例走**：就是 `<实例>/ModLoader/Configs/RockoonIO.cfg` 的 `Recording` 分类（游戏里 BML+ 模组设置改的也是它）。
  字段 / 默认值在 `RecordingHooks.cpp` 的 `InitRecordingConfig` 与 `services/recording.ts` 的 `FIELDS` 两处，**改一处要改另一处**。
  页面自动保存，游戏运行时只读（BML+ 退出时整份覆盖）。文件里缺的项由 `SaveModConfig` 按 BML 格式补上。
- **只有自动回放**（按键启停已去掉）：`Mode` 0 关 / 2 开（旧配置里的 1 按关闭处理，别改成「开」，免得老用户突然开始持续录制）；
  进主菜单后自动开始。`MicDevice` 是 WASAPI 端点 ID（空 = 默认），录制页用 Go `internal/win32/audio_windows.go`
  （手写 COM 调 WASAPI）列设备、测电平，ID 与模组里 `GetDevice` 通用。
- **保存位置**：`OutputDir` 空 = `<游戏根目录>/.rockoon/recordings`，相对路径以游戏根目录为基准（模组 `ReadRecordingSettings` 与 `services/recording.ts` 的 `resolveOutputDir` 两处一致）。
- **链路**：WGC 抓顶层窗口 → 裁成客户区 → D3D11 视频处理器缩放（等比留黑边）转 NV12 → MF H.264（优先同一显卡的硬件 MFT，
  否则系统软件编码器）；音频 = 进程回环（只录游戏，Win10 2004+）+ 麦克风，按录制时钟混音 → AAC。
  封装是分片 MP4（`Mp4Mux`，每个 GOP ≈ 2 秒一片，崩了也能播；正常停止时回填 `mehd` 时长）。
  全屏也能录（靠系统的全屏优化走合成）；3 秒没有画面会在游戏里提示。
- **音画同步（别退回去）**：视频先启动，**第一帧画面到了才定录制起点**，音频用同一个起点，两条轨都从 0 开始
  （以前音频先开、视频晚 300 ms 起步，不少播放器忽略初始偏移，听起来音频整体延迟）。音频按 WASAPI 包的 QPC 时间戳摆放，
  不按到达时间；视频时间戳按 WGC `SystemRelativeTime` 估计的帧龄往前校正。`Mp4Mux` 等音频追上切点才切分片，
  每片音视频覆盖同一时段；Go 导出时所有轨减去**同一个**时间（`commonShift`）。MF AAC 编码器自己补偿了前置延迟
  （实测 2 个采样，`tests/aac_priming.cpp`），不要再加编辑列表。
- **系统组件全部延迟加载**（CMake `/DELAYLOAD`），开始录制前 `rec::RuntimeAvailable()` 检查；老系统 / Wine 上 mod 照常加载，只是录不了。
  不要给录屏代码加普通导入的新 API（`SetThreadDescription` 之类用 `GetProcAddress`）。
- **回放缓冲**：`<输出目录>/.replay/replay.ring` 一次性预分配（`CapacityFor` = 码率 × 时长 × 1.2，C++ / Go 两份公式一致），
  之后只循环覆盖；按时间窗和空间双重淘汰；跨游戏会话保留，容量变了才重建。格式写在 `rec/Sinks.h` 顶部，
  Go 侧 `internal/recording` 读同一格式（`ring.go`）并按时间段导出（`export.go`：初始化段 + 选中分片，重写 `tfdt` / `mfhd`，每次会话一个文件）。
- **拼接时间轴（预览与导出共用）**：`internal/recording/timeline.go` 的 `OpenSnapshot` 把缓冲里各次游戏会话首尾相接
  （去掉中间没录的空档；每局的长度取最后一个分片里**最晚结束的一轨**，接缝处音频不和下一局重叠），时间都是「内容时间」。
  初始化段逐字节相同的相邻会话拼成一个虚拟 MP4（init + `sidx` + 改写过 tfdt 的分片，按需从环里读），
  由 `commands_recording.go` 在 127.0.0.1 上的小 HTTP 服务（地址带随机 token）提供给 `<video>`；参数不同的另起一组，
  播完自动接下一组。导出（`ExportClip`）用**同一份快照**按内容时间截取，超出录像的部分忽略；导出中被游戏覆盖的分片跳过，
  `sidx` 末尾改写、空位用 `free` 盒子占住。前端带着快照 `token` 导出，快照最多留两份。
- 页面：`views/Recording.tsx` + `views/components/ReplayEditor.tsx`（缓冲条、选区、预览、快速选择、导出）；
  导出进度在 `stores/recording.ts`，事件 `recording-export:progress` / `complete`。
- **左侧导航的设置类页面**（游戏选项、启动器设置、游戏录制）统一用 `views/components/SectionedPage.tsx`：
  分区写成 `<PageSection id>`，导航点击即高亮并锁住滚动监听到滚动结束；底部按视口高度留白，最后一个分区也能滚到顶部。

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

- Go 侧所有网络请求（下载器、BBP release、自更新）都经 `internal/netcfg` 的 `Client()` / `ClientFor()`；
  **不要自己 `http.Get` / `&http.Client{}`**，否则那条路径不吃代理。
- 三种模式存在 pref（`downloadProxyMode` / `downloadProxy`），Go 只存内存：
  `initStores()` 里 `initDownloadProxy()`（`src/services/network.ts`）启动时推一次（`SetNetworkConfig`），之后跟随 pref 变化。
- `system` = Windows「Internet 选项」的静态代理，没有再看 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`。
  **不支持** PAC 脚本与绕过表 —— 要绕开就选「直连」；只配了 PAC 的系统请用「自定义代理」。
- 界面：启动器设置页的「网络」卡片 → `src/components/ProxyDialog.tsx`（代理 + 下载站域名）。
  「测试连接」由 Go `TestNetworkConfig` 用**草稿**配置请求 `<选中的域名>/patches`，不保存也能试。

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

- PowerShell 5.1 写仓库里的文件**不要用 `Set-Content -Encoding UTF8`** —— 它会带 UTF-8 BOM，JSON 解析会失败。
  改用 `[System.IO.File]::WriteAllText($p, $text, (New-Object System.Text.UTF8Encoding $false))`；
  中文 commit message 也照这个写法先落文件再 `git commit -F`。
- 工作区是 CRLF、仓库里是 LF（`core.autocrlf`）；`wails build` / `wails generate module` 会改写 `go.mod`、`src/wailsjs`
  的换行，内容没变时用 `git checkout -- go.mod src/wailsjs/runtime` 还原。`gofmt -l` 会把所有 CRLF 文件都列出来，看 diff 别看它。
- 不要对整个 `src` 跑 `prettier --write`：很多旧文件没格式化过，会产生大片无关改动。

- **下载站有备用域名（`.top` 会被部分运营商拦）**：`dl.bcrc.site` 是 `dl.ballance.top` 的
  别名（同一台 nginx、同一份后端）。用哪个由**用户在「设置 → 网络」里选**（pref 的
  `downloadOriginMode`：`primary` = `.top` 默认 / `mirror` = `.bcrc.site`），**不做自动切换**。
- 所有跟下载站打交道的代码一律走 `src/services/hub.ts`，**业务代码里不要写域名**：
  `hubUrl(path)` / `hubUrlFor(mode, path)` 拼给 Go 下载器与外部浏览器的地址；
  `hubFetch(path)` 是带 5s 超时 + 「响应像不像下载站」校验的 fetch；`hubOrigin()` 是当前基地址；
  `rebaseHubUrl(url)` 把深链里的旧域名换成当前选的。
- **Dev**: `pnpm wails:dev`. Vite port 1420 is strict (`strictPort: true`). Go changes need a restart of `wails dev`.
  A dev build also registers `rockoon://` and takes the single-instance lock — don't start it while the user has Rockoon open.
- **Release flow**: push a `v*` tag → `release.yml`: Windows job builds the bmodp, runs Go tests, `wails build`, NSIS,
  generates `portable.json` / `lite.json` / `latest.json`, creates the GitHub release (**binaries before manifests**) and syncs
  the download site; then the macOS job builds and attaches its app. **Every release needs `release-notes/<version>.md`**
  (see「更新日志写作规范」) — it becomes the release body and the in-app update notes.
- **File operations** go through the Go backend — no direct filesystem access from the frontend.
- **Game files**: `Database.tdb` = game options / unlocks / scores, `ModLoader/Configs/*.cfg` = mod config,
  `Bin/Player.ini` = new Player settings, `Bin/Player.exe` = game executable.

- Tooling dirs `.wolf/`, `.omo/` hold OpenWolf session logs (`memory.md`, `buglog.json`) that are auto-generated edit trails, **not** a reliable description of the current code or of real bugs.
