import { invoke } from "@tauri-apps/api/core";

import { dumpBallanceLaunchConfig, parseBallanceLaunchConfig } from "./utils";

export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";

/** `game_window_info` 的返回：当前有没有游戏窗口被嵌进来。 */
export type GameWindowInfo = {
  attached: boolean;
  pid: number;
  hwnd: number;
  focused: boolean;
  /** 可交互（鼠标键盘交给游戏）；false = 只看不碰（点击穿透、不抢前台） */
  interactive: boolean;
  rect: [number, number, number, number];
};

/** `game_frame_limit` 的返回：TAS 回放调速槽的当前状态。 */
export type GameFrameLimit = {
  /** 目标帧率（<= 0 = 不限速） */
  targetFps: number;
  /** 游戏里实测的逻辑帧率（约每 0.5 秒更新） */
  measuredFps: number;
};

type SkyboxFile = {
  path: string;
  direction: string;
};

export type SkyboxAnalysisResult = {
  files: SkyboxFile[];
  directions: string[];
};

/** 原版素材校验的一项：`reason` 为 `modified` 表示内容被换过，`missing` 表示文件不在 */
/** 实例里的一个地图 / mod 文件（`path` 是绝对路径，被禁用的带 `.disable`） */
export type ResourceFile = {
  path: string;
  kind: "map" | "mod";
  size: number;
  sha256: string;
};

/** 原版素材的分组（与下载站上的原版补丁包对应，见 src-tauri/src/commands/vanilla.rs） */
export type VanillaGroup =
  | "levels"
  | "ph"
  | "core"
  | "textures"
  | "sky"
  | "sounds";

export type VanillaFileState = {
  path: string;
  group: VanillaGroup;
  reason: "modified" | "missing";
};

/** 实例里的 Player / BML / BML+（版本读自文件自带的版本信息，见 ballance/components.rs） */
export type GameComponents = {
  player: {
    newPlayer: boolean;
    /** 新 Player 还认 [Graphics] 下的渲染选项（0.3.9 起不认） */
    renderOptions: boolean;
    version: string | null;
  };
  bml: { version: string | null; enabled: boolean } | null;
  bmlp: { version: string | null; enabled: boolean } | null;
};

/** 这份产物怎么升级：安装版走更新插件，单文件版换掉自己的 exe */
export type Capabilities = {
  selfUpdate: boolean;
  portableUpdate: boolean;
};

/** `portable_update_check` 的返回：有新版本时的信息（`null` = 已是最新） */
export type PortableUpdate = {
  version: string;
  notes: string;
  size: number;
};

/** `portable-update:progress` 事件 */
export type PortableUpdateProgress = {
  downloaded: number;
  total: number;
  percent: number;
};

const common = {
  log: (level: LogLevel, msg: string) => invoke("log", { level, msg }),
  /** Rust 实际会记录的最详细级别：`off` 或某个 LogLevel */
  logLevel: () => invoke<LogLevel | "off">("log_level"),
  hideWindow: () => invoke("hide_window"),
  showWindow: () => invoke("show_window"),
  toggleWindow: () => invoke("toggle_window"),
  openDevtools: () => invoke("open_devtools"),
  /** 重启启动器（macOS 自更新装完用；这个命令不会返回，进程直接被换掉） */
  restartApp: () => invoke("restart_app"),
  /** 读剪贴板里 BVM 交过来的地图码，SHA-256 前 16 位要等于 hash，否则返回 null */
  readClipboardMap: (hash: string) =>
    invoke<string | null>("read_clipboard_map", { hash }),
  /**
   * 启动器自己所在的文件夹（Windows 上是 exe 目录，macOS 上是 .app 所在目录）。
   * 用来自动认出「绿色版」：游戏和启动器放同一层时一进启动器就直接用它。
   */
  appDir: () => invoke<string>("app_dir"),
  /** 系统（主显示器）支持的分辨率，从大到小；macOS 上为空数组（前端用常见列表兜底） */
  displayResolutions: () =>
    invoke<{ width: number; height: number }[]>("display_resolutions"),
  /** 这份产物怎么升级（安装版 / 单文件版） */
  capabilities: () => invoke<Capabilities>("capabilities"),
  /**
   * 单文件版的自更新：没有安装器，自己下载新的 exe 并把当前这个换掉。
   * 清单是 GitHub release 的 `portable.json`（publish-windows job 上传）。
   */
  portableUpdateCheck: () =>
    invoke<PortableUpdate | null>("portable_update_check"),
  /** 下载 + 校验 + 换掉自己 + 重启（成功时这个命令不会返回：进程已经退出） */
  portableUpdateInstall: (version: string) =>
    invoke<undefined>("portable_update_install", { version })
};

const ballance = {
  readOptions: (path: string) =>
    invoke<BallanceOptions>("read_options", { path }),
  saveOptions: (path: string, options: BallanceOptions) =>
    invoke<undefined>("save_options", { options, path }),
  readLaunchConfig: async (path: string): Promise<BallanceLaunchConfig> => {
    const rawConfig = await invoke<RawLaunchConfig>("read_launch_config", {
      path
    });
    return parseBallanceLaunchConfig(rawConfig);
  },
  saveLaunchConfig: async (path: string, config: BallanceLaunchConfig) => {
    const rawConfig = dumpBallanceLaunchConfig(config);
    await invoke<undefined>("save_launch_config", { config: rawConfig, path });
  },
  readModConfig: (path: string) =>
    invoke<ModConfig>("read_mod_config", { path }),
  saveModConfig: (path: string, config: ModConfig) =>
    invoke<undefined>("save_mod_config", { config, path }),
  /** 实例里的 Player / BML / BML+ 及其版本（看文件内容，不看大小，也不依赖安装记录） */
  gameComponents: (instancePath: string) =>
    invoke<GameComponents>("game_components", { instancePath })
};

const fs = {
  openInExplorer: (path: string) =>
    invoke<undefined>("open_in_explorer", { path }),
  open: (path: string) => invoke<undefined>("open", { path }),
  exists: (file: string) => invoke<boolean>("exists", { path: file }),
  /** 目录是否为空（不存在也算空） */
  isDirEmpty: (dir: string) => invoke<boolean>("is_dir_empty", { path: dir }),
  size: (file: string) => invoke<number>("size", { path: file }),
  list: (dir: string, exts: string[]) =>
    invoke<ManagedFile[]>("list", { path: dir, exts }),
  /** 实例里所有地图 / mod 的 sha256（含被禁用的），查下载站更新用 */
  hashInstanceResources: (instancePath: string) =>
    invoke<ResourceFile[]>("hash_instance_resources", { instancePath }),
  listDirs: (dir: string) => invoke<string[]>("list_dirs", { path: dir }),
  copy: (from: string, to: string) => invoke<undefined>("copy", { from, to }),
  rename: (from: string, to: string) =>
    invoke<undefined>("rename", { from, to }),
  mkdir: (dir: string) => invoke<undefined>("mkdir", { path: dir }),
  delete: (file: string) => invoke<undefined>("delete", { path: file }),
  remove_dir: (dir: string) => invoke<undefined>("remove_dir", { path: dir }),
  disable: (dir: string, fileName: string) =>
    invoke<undefined>("disable", { path: dir, fileName }),
  enable: (dir: string, fileName: string) =>
    invoke<undefined>("enable", { path: dir, fileName }),
  unzip: (zipPath: string, outputDir: string) =>
    invoke<undefined>("unzip", { zipPath, outputDir }),
  analyzeSkyboxFiles: (dirPath: string) =>
    invoke<SkyboxAnalysisResult>("analyze_skybox_files", { dirPath }),
  getCommonDirs: () => invoke<string[]>("get_common_dirs"),
  getTempDir: () => invoke<string>("get_temp_dir"),
  installRockoonMod: (path: string) =>
    invoke<undefined>("install_rockoon_mod", { path }),
  /** 写二进制文件：字节作为原始请求体发送（不转 JSON 数组），路径走 `x-path` 头 */
  writeFile: (path: string, data: Uint8Array | ArrayLike<number>) =>
    // 只有 ArrayBuffer / Uint8Array 才会被当成原始请求体（制图器 postMessage 过来的贴图保险起见再包一层）
    invoke<undefined>(
      "write_file",
      data instanceof Uint8Array ? data : Uint8Array.from(data),
      {
        headers: { "x-path": encodeURIComponent(path) }
      }
    ),
  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),
  /** 读二进制文件：后端直接回原始字节（ArrayBuffer） */
  readFile: async (path: string) =>
    new Uint8Array(await invoke<ArrayBuffer | number[]>("read_file", { path })),
  /** TGA 等浏览器显示不了的贴图 → PNG 缓存文件路径，配 `convertFileSrc()` 使用 */
  convertTexture: (path: string) => invoke<string>("convert_texture", { path }),
  writeTextFile: (path: string, content: string) =>
    invoke<undefined>("write_text_file", { path, content }),
  // BRP (Ballance Resource Package)
  validateBrp: (archivePath: string, instancePath: string) =>
    invoke<BrpInfo>("validate_brp", { archivePath, instancePath }),
  importBrp: (
    archivePath: string,
    instancePath: string,
    skyLetter?: SkyLetter
  ) =>
    invoke<BrpImportResult>("import_brp", {
      archivePath,
      instancePath,
      skyLetter
    }),
  /** Start async BRP download + install. Returns a download ID immediately. */
  startBrpImport: (url: string, instancePath: string, skyLetter?: SkyLetter) =>
    invoke<string>("start_brp_import", { url, instancePath, skyLetter }),
  /** Cancel an in-progress BRP import by ID. */
  cancelBrpImport: (id: string) =>
    invoke<undefined>("cancel_brp_import", { id })
};

const process = {
  /** `args` 是额外的命令行参数（TAS 编辑器用它给游戏定分辨率）；
   * `highPriority` 把游戏提到「高」优先级（TAS 回放防被编辑器抢 CPU） */
  execute: (
    cwd: string,
    bin: string,
    env?: Record<string, string>,
    args?: string[],
    highPriority?: boolean
  ) => invoke<number>("execute", { cwd, bin, env, args, highPriority }),
  kill: (pid: number) => invoke<undefined>("kill", { pid }),
  check: (pid: number) => invoke<boolean>("check", { pid }),
  /** 按映像名列出在跑的进程 pid（如 `Player.exe`；Ballance 不支持多开，启动前要确认没有残留） */
  findProcesses: (image: string) =>
    invoke<number[]>("find_processes", { image })
};

/**
 * 把 Ballance 的主窗口以「顶层窗口 + owner」摆到当前窗口里的一块区域（见 embed.rs）。
 * 坐标都是**宿主窗口客户区的物理像素**（前端 CSS px × devicePixelRatio）。
 */
const embed = {
  attachGameWindow: (
    pid: number,
    x: number,
    y: number,
    width: number,
    height: number
  ) => invoke<number>("attach_game_window", { pid, x, y, width, height }),
  moveGameWindow: (x: number, y: number, width: number, height: number) =>
    invoke<undefined>("move_game_window", { x, y, width, height }),
  detachGameWindow: () => invoke<undefined>("detach_game_window"),
  gameWindowInfo: () => invoke<GameWindowInfo>("game_window_info"),
  /** true = 鼠标键盘交给游戏；false = 只看不碰（默认，鼠标不会被游戏吃掉） */
  setGameWindowInteractive: (interactive: boolean) =>
    invoke<undefined>("set_game_window_interactive", { interactive }),
  /** TAS 回放调速：写目标帧率（<= 0 = 不限速）。游戏还没建好槽时会报错，过会儿重试 */
  setGameFrameLimit: (pid: number, fps: number) =>
    invoke<undefined>("set_game_frame_limit", { pid, fps }),
  gameFrameLimit: (pid: number) =>
    invoke<GameFrameLimit>("game_frame_limit", { pid })
};

const game = {
  /** 从下载站下载原版游戏包（sha256 取自 /game/info）并解压到目标文件夹；进度与结果走 game-install:* 事件 */
  startInstall: (url: string, sha256: string | null, targetDir: string) =>
    invoke<string>("start_game_install", { url, sha256, targetDir }),
  cancelInstall: (id: string) =>
    invoke<undefined>("cancel_game_install", { id })
};

/** Wine 运行时（macOS 上跑游戏用，见 src-tauri/src/commands/wine.rs；Windows 上 required 为 false） */
const wine = {
  status: () => invoke<WineStatus>("wine_status"),
  /**
   * 把启动器自带的 Wine 解到数据目录并初始化前缀（已是这个版本就只检查前缀；reinstall 强制重新解）。
   * 阶段变化走 wine-install:phase 事件
   */
  install: (reinstall?: boolean) =>
    invoke<WineStatus>("install_wine", { reinstall }),
  /** 安装 Rosetta 2（弹系统的管理员密码框） */
  installRosetta: () => invoke<undefined>("install_rosetta"),
  /** 确保前缀已初始化（第一次约 20 秒） */
  preparePrefix: () => invoke<WineStatus>("prepare_wine_prefix"),
  resetPrefix: () => invoke<WineStatus>("reset_wine_prefix"),
  /** 指定已有的 Wine（.app / Wine 根目录 / bin/wine），传 null 恢复默认 */
  setCustom: (path: string | null) =>
    invoke<WineStatus>("set_custom_wine", { path }),
  openConfig: () => invoke<undefined>("open_wine_config")
};

const patches = {
  /**
   * 从下载站下载补丁包（BML / BML+ / 新 Player）并解压到目标文件夹。
   * 与原版安装共用 game-install:* 事件，取消也走 cancelInstall。
   */
  install: (url: string, targetDir: string, stripTopLevel: boolean) =>
    invoke<string>("start_patch_install", { url, targetDir, stripTopLevel })
};

/** 制图工具：Blender + BBP（src-tauri/src/commands/blender.rs） */
const blender = {
  /** 本机能找到的 Blender 可执行文件（不启动它） */
  find: () => invoke<string[]>("blender_find"),
  /** 后台启动一次 Blender（约 1 秒），读版本与 BBP 状态 */
  probe: (exe: string) => invoke<BlenderProbe>("blender_probe", { exe }),
  /** 启用 BBP 并把材质目录设成 textures（空串 = 不改） */
  configureBbp: (exe: string, textures: string) =>
    invoke<undefined>("blender_configure_bbp", { exe, textures }),
  /** 打开 Blender 并用 BBP 导入地图 */
  openMap: (exe: string, map: string, textures: string) =>
    invoke<undefined>("blender_open_map", { exe, map, textures }),
  /** GitHub 上 BBP 最新版里当前系统对应的安装包 */
  bbpLatestRelease: () => invoke<BbpRelease>("bbp_latest_release")
};

/** 原版素材校验：比对内置 hash 清单，恢复由前端从下载站装原版补丁包（services/vanilla.ts） */
const vanilla = {
  /** 校验指定分组（空数组 = 全部），返回不一致的文件（空数组 = 都是原版） */
  verify: (instancePath: string, groups: VanillaGroup[] = []) =>
    invoke<VanillaFileState[]>("verify_vanilla", { instancePath, groups })
};

/** 下载代理（src-tauri/src/commands/network.rs，配置逻辑在 common/net.rs） */
const network = {
  /** 把当前的下载代理配置推给 Rust（启动时 + 设置变更时） */
  apply: (config: DownloadProxyConfig) =>
    invoke<undefined>("set_network_config", { config }),
  /** 用这份（还没保存的）配置请求一次 url，看看代理通不通 */
  test: (config: DownloadProxyConfig, url: string) =>
    invoke<NetworkTestResult>("test_network_config", { config, url })
};

export default {
  ...common,
  ...ballance,
  ...fs,
  ...process,
  ...embed,
  ...game,
  patches,
  blender,
  vanilla,
  network,
  wine
};
