import * as WailsApp from "@/wailsjs/go/app/App";
import type { ballance, netcfg } from "@/wailsjs/go/models";
import { dumpBallanceLaunchConfig, parseBallanceLaunchConfig } from "./utils";

export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";

type SkyboxFile = {
  path: string;
  direction: string;
};

export type SkyboxAnalysisResult = {
  files: SkyboxFile[];
  directions: string[];
};

export type ResourceFile = {
  path: string;
  kind: "map" | "mod";
  size: number;
  sha256: string;
};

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

export type GameComponents = {
  player: {
    newPlayer: boolean;
    renderOptions: boolean;
    version: string | null;
  };
  bml: { version: string | null; enabled: boolean } | null;
  bmlp: { version: string | null; enabled: boolean } | null;
};

export type Capabilities = {
  selfUpdate: boolean;
  portableUpdate: boolean;
};

export type PortableUpdate = {
  version: string;
  notes: string;
  size: number;
  /** 新版 exe 是否已在后台预下载并校验完成（就绪时点击更新可秒速重启） */
  ready?: boolean;
};

export type RecordingFile = {
  name: string;
  path: string;
  size: number;
  /** Unix ms */
  modTime: number;
  /** 0 = 读不出（正在录 / 录制中途游戏崩了） */
  durationMs: number;
};

export type RecordingRingInfo = {
  exists: boolean;
  path: string;
  fileSize: number;
  capacity: number;
  used: number;
  windowMs: number;
  startMs: number;
  endMs: number;
};

export type AudioDevice = {
  id: string;
  name: string;
  /** 系统默认录音设备 */
  default: boolean;
};

/** 回放缓冲的拼接时间轴：各次游戏会话首尾相接，时间都是「内容时间」（毫秒） */
export type ReplayTimeline = {
  /** 快照 id，导出时带上；空 = 没有回放缓冲 */
  token: string;
  totalMs: number;
  windowMs: number;
  sessions: {
    id: number;
    /** 属于哪一组（参数相同的相邻会话拼成一个视频） */
    group: number;
    contentStartMs: number;
    durationMs: number;
    wallStartMs: number;
    wallEndMs: number;
  }[];
  groups: { url: string; contentStartMs: number; durationMs: number }[];
};

export type RecordingStorage = {
  bufferSize: number;
  /** -1 = 读不出 */
  diskFree: number;
};

export type RecordingExportProgress = {
  id: string;
  done: number;
  total: number;
};

export type RecordingExportComplete = {
  id: string;
  success: boolean;
  files: string[] | null;
  skipped: number;
  error?: string;
};

export type PortableUpdateProgress = {
  downloaded: number;
  total: number;
  percent: number;
};

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const common = {
  log: (level: LogLevel, msg: string) => WailsApp.Log(level, msg),
  logLevel: () => WailsApp.LogLevel() as Promise<LogLevel | "off">,
  hideWindow: () => WailsApp.HideWindow(),
  showWindow: () => WailsApp.ShowWindow(),
  toggleWindow: () => WailsApp.ToggleWindow(),
  openDevtools: () => WailsApp.OpenDevtools(),
  restartApp: () => WailsApp.RestartApp(),
  readClipboardMap: (hash: string) =>
    WailsApp.ReadClipboardMap(hash) as Promise<string | null>,
  appDir: () => WailsApp.AppDir(),
  displayResolutions: () => WailsApp.DisplayResolutions(),
  capabilities: () => WailsApp.Capabilities(),
  portableUpdateCheck: (hubOrigin: string) =>
    WailsApp.PortableUpdateCheck(hubOrigin) as Promise<PortableUpdate | null>,
  portableUpdateDownload: (version: string, hubOrigin: string) =>
    WailsApp.PortableUpdateDownload(
      version,
      hubOrigin
    ) as unknown as Promise<undefined>,
  portableUpdateInstall: (version: string, hubOrigin: string) =>
    WailsApp.PortableUpdateInstall(
      version,
      hubOrigin
    ) as unknown as Promise<undefined>
};

const ballanceApi = {
  readOptions: (path: string) =>
    WailsApp.ReadOptions(path) as unknown as Promise<BallanceOptions>,
  saveOptions: (path: string, options: BallanceOptions) =>
    WailsApp.SaveOptions(
      path,
      options as unknown as ballance.BallanceOptions
    ) as unknown as Promise<undefined>,
  readLaunchConfig: async (path: string): Promise<BallanceLaunchConfig> => {
    const rawConfig = await WailsApp.ReadLaunchConfig(path);
    return parseBallanceLaunchConfig(rawConfig as RawLaunchConfig);
  },
  saveLaunchConfig: async (path: string, config: BallanceLaunchConfig) => {
    const rawConfig = dumpBallanceLaunchConfig(config);
    await WailsApp.SaveLaunchConfig(path, rawConfig);
  },
  readModConfig: (path: string) =>
    WailsApp.ReadModConfig(path) as unknown as Promise<ModConfig>,
  saveModConfig: (path: string, config: ModConfig) =>
    WailsApp.SaveModConfig(
      path,
      config as unknown as ballance.ModConfig
    ) as unknown as Promise<undefined>,
  gameComponents: (instancePath: string) =>
    WailsApp.GameComponents(instancePath) as unknown as Promise<GameComponents>
};

const fs = {
  openInExplorer: (path: string) =>
    WailsApp.OpenInExplorer(path) as unknown as Promise<undefined>,
  open: (path: string) =>
    WailsApp.OpenPath(path) as unknown as Promise<undefined>,
  exists: (file: string) => WailsApp.Exists(file),
  isDirEmpty: (dir: string) => WailsApp.IsDirEmpty(dir),
  size: (file: string) => WailsApp.Size(file),
  list: (dir: string, exts: string[]) =>
    WailsApp.List(dir, exts) as unknown as Promise<ManagedFile[]>,
  hashInstanceResources: (instancePath: string) =>
    WailsApp.HashInstanceResources(instancePath) as unknown as Promise<
      ResourceFile[]
    >,
  listDirs: (dir: string) => WailsApp.ListDirs(dir),
  copy: (from: string, to: string) =>
    WailsApp.Copy(from, to) as unknown as Promise<undefined>,
  rename: (from: string, to: string) =>
    WailsApp.Rename(from, to) as unknown as Promise<undefined>,
  mkdir: (dir: string) => WailsApp.Mkdir(dir) as unknown as Promise<undefined>,
  delete: (file: string) =>
    WailsApp.Delete(file) as unknown as Promise<undefined>,
  /** 移到回收站（macOS 废纸篓），用户还能找回 */
  trash: (path: string) =>
    WailsApp.Trash(path) as unknown as Promise<undefined>,
  remove_dir: (dir: string) =>
    WailsApp.RemoveDir(dir) as unknown as Promise<undefined>,
  disable: (dir: string, fileName: string) =>
    WailsApp.Disable(dir, fileName) as unknown as Promise<undefined>,
  enable: (dir: string, fileName: string) =>
    WailsApp.Enable(dir, fileName) as unknown as Promise<undefined>,
  unzip: (zipPath: string, outputDir: string) =>
    WailsApp.Unzip(zipPath, outputDir) as unknown as Promise<undefined>,
  analyzeSkyboxFiles: (dirPath: string) =>
    WailsApp.AnalyzeSkyboxFiles(
      dirPath
    ) as unknown as Promise<SkyboxAnalysisResult>,
  getCommonDirs: () => WailsApp.GetCommonDirs(),
  getTempDir: () => WailsApp.GetTempDir(),
  installRockoonMod: (path: string) =>
    WailsApp.InstallRockoonMod(path) as unknown as Promise<undefined>,
  writeFile: (path: string, data: Uint8Array | ArrayLike<number>) => {
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
    return WailsApp.WriteFile(
      path,
      bytesToBase64(bytes)
    ) as unknown as Promise<undefined>;
  },
  readTextFile: (path: string) => WailsApp.ReadTextFile(path),
  readFile: async (path: string) => {
    const b64 = await WailsApp.ReadFile(path);
    return base64ToBytes(b64);
  },
  convertTexture: (path: string) => WailsApp.ConvertTexture(path),
  writeTextFile: (path: string, content: string) =>
    WailsApp.WriteTextFile(path, content) as unknown as Promise<undefined>,
  validateBrp: (archivePath: string, instancePath: string) =>
    WailsApp.ValidateBrp(
      archivePath,
      instancePath
    ) as unknown as Promise<BrpInfo>,
  importBrp: (
    archivePath: string,
    instancePath: string,
    skyLetter?: SkyLetter
  ) =>
    WailsApp.ImportBrp(
      archivePath,
      instancePath,
      skyLetter ?? ""
    ) as unknown as Promise<BrpImportResult>,
  startBrpImport: (url: string, instancePath: string, skyLetter?: SkyLetter) =>
    WailsApp.StartBrpImport(url, instancePath, skyLetter ?? ""),
  cancelBrpImport: (id: string) =>
    WailsApp.CancelBrpImport(id) as unknown as Promise<undefined>
};

const processApi = {
  execute: (
    cwd: string,
    bin: string,
    env?: Record<string, string>,
    args?: string[],
    highPriority?: boolean
  ) => WailsApp.Execute(cwd, bin, env ?? {}, args ?? [], highPriority ?? false),
  kill: (pid: number) => WailsApp.Kill(pid) as unknown as Promise<undefined>,
  check: (pid: number) => WailsApp.Check(pid),
  findProcesses: (image: string) => WailsApp.FindProcesses(image)
};

const game = {
  startInstall: (url: string, sha256: string | null, targetDir: string) =>
    WailsApp.StartGameInstall(url, sha256 ?? "", targetDir),
  cancelInstall: (id: string) =>
    WailsApp.CancelGameInstall(id) as unknown as Promise<undefined>
};

const wine = {
  status: () => WailsApp.WineStatus() as unknown as Promise<WineStatus>,
  install: (reinstall?: boolean) =>
    WailsApp.InstallWine(reinstall ?? false) as unknown as Promise<WineStatus>,
  installRosetta: () =>
    WailsApp.InstallRosetta() as unknown as Promise<undefined>,
  preparePrefix: () =>
    WailsApp.PrepareWinePrefix() as unknown as Promise<WineStatus>,
  resetPrefix: () =>
    WailsApp.ResetWinePrefix() as unknown as Promise<WineStatus>,
  setCustom: (path: string | null) =>
    WailsApp.SetCustomWine(path) as unknown as Promise<WineStatus>,
  openConfig: () => WailsApp.OpenWineConfig() as unknown as Promise<undefined>
};

const patches = {
  install: (url: string, targetDir: string, stripTopLevel: boolean) =>
    WailsApp.StartPatchInstall(url, targetDir, stripTopLevel)
};

const blender = {
  find: () => WailsApp.BlenderFind(),
  probe: (exe: string) =>
    WailsApp.BlenderProbe(exe) as unknown as Promise<BlenderProbe>,
  configureBbp: (exe: string, textures: string) =>
    WailsApp.BlenderConfigureBbp(
      exe,
      textures
    ) as unknown as Promise<undefined>,
  openMap: (exe: string, map: string, textures: string) =>
    WailsApp.BlenderOpenMap(
      exe,
      map,
      textures
    ) as unknown as Promise<undefined>,
  bbpLatestRelease: () =>
    WailsApp.BbpLatestRelease() as unknown as Promise<BbpRelease>
};

const vanilla = {
  verify: (instancePath: string, groups: VanillaGroup[] = []) =>
    WailsApp.VerifyVanilla(instancePath, groups) as unknown as Promise<
      VanillaFileState[]
    >
};

export interface GameLogSource {
  id: string;
  name: string;
  category: "bml" | "player" | "wine" | "other";
  path: string;
  relPath: string;
  exists: boolean;
  size: number;
  modTime: number;
}

export interface GameLogContent {
  path: string;
  exists: boolean;
  content: string;
  totalSize: number;
  modTime: number;
  truncated: boolean;
}

const logs = {
  list: (instancePath: string) =>
    WailsApp.ListGameLogs(instancePath) as unknown as Promise<GameLogSource[]>,
  read: (path: string, maxBytes = 0) =>
    WailsApp.ReadGameLog(path, maxBytes) as unknown as Promise<GameLogContent>,
  clear: (path: string) =>
    WailsApp.ClearGameLog(path) as unknown as Promise<undefined>
};

const config = {
  getDir: () => WailsApp.GetConfigDir(),
  getPath: () => WailsApp.GetConfigPath(),
  read: () => WailsApp.ReadLauncherConfig(),
  write: (content: string) =>
    WailsApp.WriteLauncherConfig(content) as unknown as Promise<undefined>,
  reset: () => WailsApp.ResetLauncherConfig() as unknown as Promise<undefined>,
  readLegacyTauriPref: () => WailsApp.ReadLegacyTauriPref()
};

const network = {
  apply: (config: DownloadProxyConfig) =>
    WailsApp.SetNetworkConfig(
      config as unknown as netcfg.NetworkConfig
    ) as unknown as Promise<undefined>,
  test: (config: DownloadProxyConfig, url: string) =>
    WailsApp.TestNetworkConfig(
      config as unknown as netcfg.NetworkConfig,
      url
    ) as unknown as Promise<NetworkTestResult>
};

/** 游戏录制页：录制在游戏里由 RockoonIO 完成，这里只读它写下的文件 */
const recording = {
  list: (outputDir: string) =>
    WailsApp.RecordingList(outputDir) as unknown as Promise<RecordingFile[]>,
  ringInfo: (outputDir: string) =>
    WailsApp.RecordingRingInfo(
      outputDir
    ) as unknown as Promise<RecordingRingInfo>,
  storage: (
    outputDir: string,
    videoKbps: number,
    audio: boolean,
    minutes: number
  ) =>
    WailsApp.RecordingStorageInfo(
      outputDir,
      videoKbps,
      audio,
      minutes
    ) as unknown as Promise<RecordingStorage>,
  clearRing: (outputDir: string) =>
    WailsApp.ClearRecordingRing(outputDir) as unknown as Promise<undefined>,
  /** 拿一份回放缓冲的拼接时间轴快照（附每组的预览地址） */
  timeline: (outputDir: string) =>
    WailsApp.RecordingTimeline(outputDir) as unknown as Promise<ReplayTimeline>,
  startExport: (
    outputDir: string,
    token: string,
    fromMs: number,
    toMs: number
  ) => WailsApp.StartRecordingExport(outputDir, token, fromMs, toMs),
  cancelExport: (id: string) =>
    WailsApp.CancelRecordingExport(id) as unknown as Promise<undefined>,
  micDevices: () =>
    WailsApp.RecordingMicDevices() as unknown as Promise<AudioDevice[]>,
  /** 打开麦克风并开始测电平（id 为空 = 系统默认）；5 秒没人读电平会自己关掉 */
  micTestStart: (id: string) =>
    WailsApp.RecordingMicTestStart(id) as unknown as Promise<undefined>,
  micLevel: () => WailsApp.RecordingMicLevel(),
  micTestStop: () =>
    WailsApp.RecordingMicTestStop() as unknown as Promise<undefined>
};

export default {
  ...common,
  ...ballanceApi,
  ...fs,
  ...processApi,
  ...game,
  config,
  patches,
  blender,
  vanilla,
  network,
  wine,
  logs,
  recording
};
