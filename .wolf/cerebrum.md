# Cerebrum

> OpenWolf's learning memory. Updated automatically as the AI learns from interactions.
> Do not edit manually unless correcting an error.
> Last updated: 2026-07-12

## User Preferences

- 更新日志（release-notes）用书面语，不口语化；规则写在 AGENTS.md，不写进 README。
- 不想维护多份 tauri 配置；只保留安装版 + 单文件版（同一次构建）。
- BML 0.3.30 / 0.3.31 的 DLL 相同时不必区分，按较新的 0.3.31 报。
- 启动器不内置任何游戏文件（Player、nmo），游戏与原版素材都走资源站。

<!-- How the user likes things done. Code style, tools, patterns, communication. -->

## Key Learnings

- **App.tsx 拆分（2026-11-27）**：深链 / 拖放导入在 `hooks/useIncomingLinks.ts`，标题栏配置下拉在 `components/ProfileSwitcher.tsx`；暗色模式统一用 `utils/theme.ts` 的 `useDarkMode()`。启动时的更新检查 `checkForUpdate({ silent: true })`。

- **Project:** rockoon
- **Description:** Rockoon 是一款集成了 **下载、管理、启动** 于一体的 Ballance 启动器。

- **TAS 竖版**：时间轴竖版靠 canvas 转置变换复用横版逻辑坐标（render.ts 的 uprightText 单独写字）；横竖切换给 TasTimeline 换 key 重挂载。
- **无侵入验证 TAS 界面**：用户常开着自己的 `pnpm tauri dev`（占 1420）。可用无头 Edge 打开 `http://127.0.0.1:1420/?window=tas`，注入假的 `__TAURI_INTERNALS__.invoke`（list / read_file）+ localStorage `rockoon-tas-editor.tasDirOverride` 来截图、派发 CDP 鼠标事件。

- **UI 结构（2026-10-26 改版后）**：主题色是天空蓝（styles.css 里 `--primary` 带色相 262，另有 `--success` / `--warning` token）。侧栏分组用 menu.ts 里的 `{ section }` 项（路由树忽略它），外链收进侧栏底部「社区与帮助」下拉。列表页统一走 `ListViewPage`（自动按路由取页面名 + 图标，`title` 只是副标题）+ `ResourceRow`/`RowAction`/`EmptyState`；带表单的页面用 `PageHeader` + `FormSection` 卡片。新页面照这套来，别再手写 header。
- **截图验证主窗口**：用 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223 pnpm tauri dev` 启动，再用 CDP（`http://127.0.0.1:9223/json` → `Runtime.evaluate` 点 `a[href="/maps"]` 切页、`Page.captureScreenshot` 截图）。Git Bash 里传 `/game` 这类参数要加 `MSYS_NO_PATHCONV=1`。别用屏幕坐标截图（CopyFromScreen 会截到挡在前面的别的窗口）。

- **主题色 / 背景**：styles.css 里所有颜色 token 都由 `--h`（色相）`--c`（主色彩度）`--nc`（中性色倾向）推出来，`[data-accent=x]` 预设只改这三个；`utils/theme.ts` 的 `ACCENTS` 是色板展示用的副本，两边要同步。`useAccent()` 主窗口和 TAS 窗口都要调。背景在 `components/AppBackground.tsx` + `components/backgrounds/`，一律用 `primary` 上色；canvas（粒子）拿不到 oklch，用 `usePrimaryRgb()` 转。

- **界面动效约定**（styles.css「界面动效」段）：切页 `.route-enter`（key=pathname 重挂载）；卡片 / 区块容器加 `.stagger`（直接子元素依次缩放淡入）；列表容器加 `.stagger-rows`（ListViewPage 已默认带上，行从左滑入）。transform 只能缩小 / 向左 / 向上——main 是 overflow-auto，往下或往外推会让滚动条闪；fill-mode 用 `backwards` 不用 `both`，否则动画结束后会压住子元素的 hover transform。侧栏选中底色是 `ActiveIndicator` 量 `[data-active="true"]` 的位置画一块滑过去，新加的侧栏项要带 `data-active`。明暗 / 主题色切换走 `useThemeEffect`（View Transition 整页交叉淡化，同一帧的多个改动并进一个过渡）。

- **无头验证主窗口（用户开着 rockoon.exe 时）**：单实例插件会把 `tauri dev` 转发给已开的进程，别关用户的。用 vite + 无头 Edge，`Page.addScriptToEvaluateOnNewDocument` 注入假 `__TAURI_INTERNALS__`（要带 `plugins.path.sep`、`transformCallback`，`plugin:path|join` 要规整分隔符，`read_options` 不能返回 null，否则 Start 页崩），下载站接口走线上（`--proxy-server=http://127.0.0.1:4754`）。

- **BLinguist / 首页快速设置（2026-12-01）**：BLinguist 在下载站是资源 id 24（`/packages?q=名字` 能搜 id）。配置 `ModLoader/Configs/BLinguist.cfg` 的 `Core { B Enable / S Language }`；装了但没进过游戏时 cfg 不存在，要自己按 BML 格式写一份最小的。后端 `read_mod_config` 会跳过文件第一行（BML 的头注释），`save_mod_config` 不写头。`backend.enable(dir, name)` 要传带 `.disable` 的文件名。仓库文件是 CRLF（autocrlf），PowerShell 里拼替换锚点要按 `\r\n` 来。

- **新 Player（doyaGu/BallancePlayer）特征（2026-12-01 核过 GitHub v0.3.0~v0.3.9 全部 release）**：版本信息公司名都是 UTF-16 `Kakuty`；`Player.ini` 字符串 v0.3.3 起才有（v0.3.0 没有）。内置原版游戏包（ballance-original.zip）的 `Bin/Player.exe` 其实就是新 Player 0.3.9 vc6（155648 字节，带 ConfigTool.exe + Player.ini）。0.3.9 去掉了 Graphics 下 17 个高级键（DisableDithering、Antialias、*VideoFormat 等），只剩 Driver/BitsPerPixel/Width/Height/FullScreen；0.3.3~0.3.8 还认。

- **日志转发**：Rust 用 env_logger，默认只记 error（release 还是 windows_subsystem，没控制台）。前端 `utils/logger.ts` 启动时问 `log_level`，只转发会被记录的级别。背景组件在 `AppBackground.tsx` 里逐个 lazy，新增背景照这个写法加。

- **资源站原版补丁包（2026-12-01 上传）**：898 原版关卡 / 899 原版机关 / 900 原版核心组件（x-patch），材质 799、音效 798、天空盒 785~796（A~L）。表在 `src/services/vanilla.ts`。上传方式：下载站仓库 `.env.prod` 的 JWT_SECRET 签短期管理员 token（ghomist 论坛 user_id=3），POST `/packages/upload`；先用 `app.brp_validator.validate_brp` 本地校验。
- **版本识别**：PE `VS_FIXEDFILEINFO`（签名 0xFEEF04BD + 结构版本 0x00010000）；BML 补丁号在第四段（0.3.0.40）。`cargo test --lib real_binaries -- --ignored` 可拿真实二进制核对。
- **target 目录是共享的**（D:/cargo-target）：cargo check 很快结束不代表没编译；改 tauri.conf 的 resources 后 glob 匹配不到文件会让 tauri-build 失败。

## Do-Not-Repeat

- [2026-12-01] `git add` 的路径列表里只要有一个不存在的路径（比如已经 git rm 掉的文件），整条命令失败、什么都不加——2.8.14 因此先推了一个只有删除的半截提交（CI 已取消，补提交 750e038）。提交前一律 `git status` / `git show --stat` 核对，再推 release。

- [2026-12-01] PowerShell 写文件的辅助函数里别让 scriptblock 返回「匹配片段」当整份内容——曾把 fs.rs 整个覆盖成一个函数（git checkout 救回）。用 scratchpad/scripts/edit.ps1 的 Set-FileText（找不到锚点就报错）。

- [2026-12-01] 别对目录整体跑 prettier / 对 lib.rs 跑 rustfmt（会顺着 mod 格式化全部 Rust 文件、并把 CRLF 改成 LF，git status 冒出几十个只改了换行的文件）；只格式化自己改过的文件，事后用 git status（不是 git diff）核对。PowerShell 里别把函数命名为 `R`（是 Invoke-History 的别名）。

- [2026-12-01] 别再用文件大小判断新 Player（vc6 构建 = 原版 155648 字节）；用后端 `is_new_player`（看 exe 内容）。在 src-tauri 跑 `cargo fmt` 会改一堆无关文件，只格式化自己改的或事后 checkout 回去。新加背景动效别用 SMIL 动整层 pattern，用 CSS transform；JS 驱动的要接 `useWindowActive()`。

- [2026-11-27] HMR 改过 store 之后整页刷新也可能出现两份 `stores/app.ts`（一份带 `?t=`），表现为卡在开屏（booted 设到了另一份上）。验证前先查 `performance.getEntriesByType("resource")` 有没有重复的 store URL，有就重启 dev server（TaskStop 不会杀掉子进程：按 1420 端口找 node 进程 + rockoon.exe 再 taskkill）。Git Bash 里给 node 脚本传 `/game` 这类参数记得 `MSYS_NO_PATHCONV=1`。

- [2026-10-26] CDP 里 `import('/src/stores/pref.ts')` 拿到的可能不是 App 用的那份 store：HMR 改过的模块被 Vite 加了 `?t=` 时间戳，两份实例互不相通，结果「改了 pref 没反应」。要么重启 dev server，要么从 `performance.getEntriesByType('resource')` 里找 App 实际加载的 URL 再 import。

- [2026-10-26] 别在同一帧里起两个 `document.startViewTransition`：后一个会打断前一个，中间帧新旧颜色混在一起。用 `utils/theme.ts` 的 `runInTransition` 合并。读 `--primary` 之类主题变量时别假设 effect 里已经生效（View Transition 的回调是异步的），盯 `<html>` 的 MutationObserver。

<!-- Mistakes made and corrected. Each entry prevents the same mistake recurring. -->
<!-- Format: [YYYY-MM-DD] Description of what went wrong and what to do instead. -->

## Decision Log

- (2026-11-27) 安装包里的原版游戏 zip（65.5 MB）照旧整包打进去，自更新也下完整安装包：用户评估过「完整安装包 + 精简更新包」方案（CI 多打一个不含游戏的 NSIS 包、改写 latest.json，下载站 app/rockoon.py 镜像也要配合），嫌维护麻烦放弃了。别再主动提拆分。

- (2026-11-27) 二进制 IPC：`read_file` 返回 `tauri::ipc::Response`（前端拿 ArrayBuffer），`write_file` 收 `tauri::ipc::Request` 原始字节、路径放 `x-path` 头（encodeURIComponent）。不再用 `number[]`。
- (2026-11-27) 做 IO 的 command 一律 `#[command(async)]`（同步 command 跑在主线程会卡界面）；embed.rs / frame_limit.rs 的 Win32 窗口操作仍保持同步。
- (2026-11-27) 两个窗口按需加载：main.tsx `lazy()` App / TasEditorWindow，路由页面在 menu.ts 里 `page(() => import(...))` 并空闲预取。TAS 窗口用 `initTasWindowStores()`，不写 pref / Database.tdb。选项写回走 stores/index.ts 的防抖串行队列，启动游戏前 `flushOptionsSave()`。

<!-- Significant technical decisions with rationale. Why X was chosen over Y. -->

- (2026-10-13) MapLoader 是照 BML+ `BMLMod::LoadMap`（D:\Codes\BallanceModLoaderPlus\src\BMLMod.cpp）抄的；改它时要对照原版，原版还会写 DataShare `CustomMapName` 给 ObjectLoadHook 用。`pnpm build:bmodp` 在 cmake 不在 PATH 时会误报 success —— 用 VS 自带 cmake（Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin）。
