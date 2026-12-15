import { join } from "@/platform/path";
import { listen } from "@/platform/events";
import backend, {
  type RecordingExportComplete,
  type RecordingExportProgress
} from "@/backend";
import { useProfilesStore } from "@/stores/profiles";
import { useRecordingStore } from "@/stores/recording";

/**
 * 游戏录制的设置。
 *
 * 录制由内置的 RockoonIO 模组（BML+）在游戏里完成，设置就是它的 mod 配置
 * `<实例>/ModLoader/Configs/RockoonIO.cfg` 里的 `Recording` 分类 —— 跟实例走，不进启动器的全局配置；
 * 游戏里 BML+ 的模组设置菜单改的也是同一份。字段与默认值和 `src-bmodp/src/RecordingHooks.cpp` 一致。
 */
export type RecordingMode = 0 | 1 | 2;

export interface RecordingSettings {
  /** 0 = 关闭，1 = 按键启停，2 = 自动回放 */
  mode: RecordingMode;
  /** CKKEYBOARD 扫描码 */
  toggleKey: number;
  /** 热键要同时按住的修饰键：1 = Ctrl，2 = Shift，4 = Alt（相加） */
  toggleModifiers: number;
  showIndicator: boolean;
  /** 0 = 跟随游戏窗口 */
  width: number;
  height: number;
  fps: number;
  /** kbps */
  bitrate: number;
  gameAudio: boolean;
  microphone: boolean;
  /** 0 ~ 2 */
  micVolume: number;
  /** 录音设备 ID；空 = 系统默认 */
  micDevice: string;
  /** 空 = <游戏根目录>/.rockoon/recordings；相对路径按游戏根目录算 */
  outputDir: string;
  replayMinutes: number;
}

export const RECORDING_DEFAULTS: RecordingSettings = {
  mode: 0,
  toggleKey: 0x43, // F9
  toggleModifiers: 0,
  showIndicator: true,
  width: 0,
  height: 0,
  fps: 60,
  bitrate: 12000,
  gameAudio: true,
  microphone: false,
  micVolume: 1,
  micDevice: "",
  outputDir: "",
  replayMinutes: 120
};

const CATEGORY = "Recording";
const CATEGORY_COMMENT =
  "Game recording (also editable on the Game Recording page in Rockoon)";

type Field = {
  key: keyof RecordingSettings;
  name: string;
  type: "I" | "B" | "K" | "F" | "S";
  comment: string;
};

/** 与模组里 InitRecordingConfig 的顺序、注释一致（缺的项由启动器补进文件） */
const FIELDS: Field[] = [
  {
    key: "mode",
    name: "Mode",
    type: "I",
    comment:
      "Recording mode: 0 = off, 1 = press the hotkey to start / stop, 2 = replay buffer (keeps the latest N minutes)"
  },
  {
    key: "toggleKey",
    name: "ToggleKey",
    type: "K",
    comment: "Hotkey to start / stop recording (mode 1)"
  },
  {
    key: "toggleModifiers",
    name: "ToggleModifiers",
    type: "I",
    comment:
      "Modifiers that must be held with the hotkey: 1 = Ctrl, 2 = Shift, 4 = Alt (add them up, 0 = none)"
  },
  {
    key: "showIndicator",
    name: "ShowIndicator",
    type: "B",
    comment: "Show REC in the top-right corner while recording (mode 1)"
  },
  {
    key: "width",
    name: "Width",
    type: "I",
    comment: "Output width in pixels, 0 = follow the game window"
  },
  {
    key: "height",
    name: "Height",
    type: "I",
    comment: "Output height in pixels, 0 = follow the game window"
  },
  { key: "fps", name: "FrameRate", type: "I", comment: "Frames per second" },
  {
    key: "bitrate",
    name: "Bitrate",
    type: "I",
    comment: "Video bitrate in kbps"
  },
  {
    key: "gameAudio",
    name: "GameAudio",
    type: "B",
    comment: "Record the game's own sound"
  },
  {
    key: "microphone",
    name: "Microphone",
    type: "B",
    comment: "Record the default microphone"
  },
  {
    key: "micVolume",
    name: "MicVolume",
    type: "F",
    comment: "Microphone volume, 0 ~ 2"
  },
  {
    key: "micDevice",
    name: "MicDevice",
    type: "S",
    comment: "Microphone device id; empty = the system default"
  },
  {
    key: "outputDir",
    name: "OutputDir",
    type: "S",
    comment:
      "Output folder; empty = <game folder>/.rockoon/recordings, relative paths start at the game folder"
  },
  {
    key: "replayMinutes",
    name: "ReplayMinutes",
    type: "I",
    comment:
      "Replay buffer length in minutes (mode 2); the buffer file is allocated on disk up front"
  }
];

export const recordingConfigPath = (instancePath: string) =>
  join(instancePath, "ModLoader", "Configs", "RockoonIO.cfg");

const parseValue = (field: Field, raw: string) => {
  const def = RECORDING_DEFAULTS[field.key];
  switch (field.type) {
    case "B":
      return raw.trim() === "1" || raw.trim().toLowerCase() === "true";
    case "S":
      return raw;
    case "F": {
      const n = parseFloat(raw);
      return Number.isFinite(n) ? n : def;
    }
    default: {
      const n = parseInt(raw, 10);
      return Number.isFinite(n) ? n : def;
    }
  }
};

const formatValue = (field: Field, value: unknown) => {
  switch (field.type) {
    case "B":
      return value ? "1" : "0";
    case "S":
      return String(value ?? "");
    case "F":
      return String(Math.round(Number(value) * 1000) / 1000);
    default:
      return String(Math.round(Number(value)));
  }
};

/** 读不到文件（模组还没跑过）就用默认值 */
export async function readRecordingSettings(
  instancePath: string
): Promise<RecordingSettings> {
  const settings = { ...RECORDING_DEFAULTS };
  const path = await recordingConfigPath(instancePath);
  if (!(await backend.exists(path))) return settings;
  const cfg = await backend.readModConfig(path);
  const entries = cfg.entries?.[CATEGORY] ?? [];
  for (const field of FIELDS) {
    const entry = entries.find(e => e.name === field.name);
    if (entry)
      (settings as Record<string, unknown>)[field.key] = parseValue(
        field,
        entry.value
      );
  }
  if (![0, 1, 2].includes(settings.mode)) settings.mode = 0;
  return settings;
}

/**
 * 写回 RockoonIO.cfg：只改 Recording 分类，别的分类原样保留；文件里缺的项按 BML 的格式补上。
 * 游戏运行时不要调（BML+ 退出时会用内存里的值覆盖整个文件）。
 */
export async function saveRecordingSettings(
  instancePath: string,
  settings: RecordingSettings
) {
  const path = await recordingConfigPath(instancePath);
  const cfg: ModConfig = (await backend.exists(path))
    ? await backend.readModConfig(path)
    : { categories: {}, entries: {}, order: [] };
  cfg.categories = { ...cfg.categories };
  cfg.entries = { ...cfg.entries };
  if (!cfg.categories[CATEGORY]) cfg.categories[CATEGORY] = CATEGORY_COMMENT;
  if (!cfg.order?.includes(CATEGORY))
    cfg.order = [...(cfg.order ?? []), CATEGORY];
  cfg.entries[CATEGORY] = FIELDS.map(f => ({
    name: f.name,
    description: f.comment,
    datatype: f.type,
    value: formatValue(f, settings[f.key])
  }));
  await backend.saveModConfig(path, cfg);
  // 让当前配置档重新捕获一遍，切换配置档时不会把旧值套回来
  await useProfilesStore.getState().save();
}

/** 默认保存位置（相对游戏根目录） */
export const DEFAULT_OUTPUT_DIR = ".rockoon/recordings";

/** 与模组里的规则一致：空 = <游戏根目录>/.rockoon/recordings，相对路径按游戏根目录算 */
export async function resolveOutputDir(instancePath: string, raw: string) {
  const dir = raw.trim().replace(/[\\/]+$/, "");
  if (!dir) return join(instancePath, DEFAULT_OUTPUT_DIR);
  if (/^[a-zA-Z]:/.test(dir) || /^[\\/]{2}/.test(dir) || dir.startsWith("/"))
    return dir;
  return join(instancePath, dir);
}

/** 常用分辨率预设（0×0 = 跟随游戏窗口） */
export const RESOLUTION_PRESETS: [number, number][] = [
  [0, 0],
  [1280, 720],
  [1600, 900],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160]
];

export const FPS_PRESETS = [30, 60, 120, 144];

/** 码率下拉的选项（kbps） */
export const BITRATE_PRESETS = [
  4000, 6000, 8000, 12000, 16000, 20000, 30000, 40000, 50000
];

/**
 * 回放缓冲文件的大小（字节），与模组的 RingSink::CapacityFor、Go 的 recording.FileSizeFor 是同一公式：
 * (视频码率 + 音频 192 kbps) × 时长 × 1.2，最少 64 MB，按 64 KB 对齐，再加 4 KB 文件头。
 */
export function replayBufferSize(
  videoKbps: number,
  audio: boolean,
  minutes: number
) {
  const kbps = videoKbps + (audio ? 192 : 0);
  let bytes = ((kbps * 1000) / 8) * minutes * 60 * 1.2;
  bytes = Math.max(bytes, 64 * 1024 * 1024);
  const aligned = Math.floor((Math.floor(bytes) + 0xffff) / 0x10000) * 0x10000;
  return 4096 + aligned;
}

/** 把选中的绝对路径写成相对游戏根目录的形式（在游戏目录里面时） */
export function toRelativeOutputDir(instancePath: string, picked: string) {
  const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "");
  const root = norm(instancePath);
  const dir = norm(picked);
  if (dir.toLowerCase() === root.toLowerCase()) return ".";
  if (dir.toLowerCase().startsWith(root.toLowerCase() + "/"))
    return dir.slice(root.length + 1);
  return picked;
}

/** 回放缓冲按时间段导出；进度放在 store 里，换页回来还在 */
export async function exportReplay(
  outputDir: string,
  startMs: number,
  endMs: number
): Promise<RecordingExportComplete> {
  const store = useRecordingStore.getState();
  if (store.exporting) throw new Error("busy");
  ensureExportListeners();
  const id = await backend.recording.startExport(outputDir, startMs, endMs);
  store.setExporting({ id, done: 0, total: 0 });
  return new Promise(resolve => {
    pending.set(id, resolve);
  });
}

export async function cancelExport() {
  const cur = useRecordingStore.getState().exporting;
  if (cur) await backend.recording.cancelExport(cur.id);
}

const pending = new Map<string, (res: RecordingExportComplete) => void>();
let listening = false;

function ensureExportListeners() {
  if (listening) return;
  listening = true;
  void listen<RecordingExportProgress>("recording-export:progress", e => {
    const cur = useRecordingStore.getState().exporting;
    if (cur && cur.id === e.payload.id)
      useRecordingStore.getState().setExporting({ ...e.payload });
  });
  void listen<RecordingExportComplete>("recording-export:complete", e => {
    const cur = useRecordingStore.getState().exporting;
    if (cur && cur.id === e.payload.id)
      useRecordingStore.getState().setExporting(null);
    pending.get(e.payload.id)?.(e.payload);
    pending.delete(e.payload.id);
  });
}
