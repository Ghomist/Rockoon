import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useNavigate } from "react-router-dom";
import {
  Clapperboard,
  Download,
  Film,
  FolderOpen,
  History,
  Mic,
  Monitor,
  Play,
  RefreshCw,
  Trash2,
  TriangleAlert,
  Video,
  X
} from "lucide-react";

import backend, {
  type AudioDevice,
  type RecordingFile,
  type RecordingRingInfo,
  type RecordingStorage
} from "@/backend";
import { open as browse } from "@/platform/dialog";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  BITRATE_PRESETS,
  DEFAULT_OUTPUT_DIR,
  FPS_PRESETS,
  RECORDING_DEFAULTS,
  RESOLUTION_PRESETS,
  cancelExport,
  exportReplay,
  readRecordingSettings,
  replayBufferSize,
  resolveOutputDir,
  saveRecordingSettings,
  toRelativeOutputDir,
  type RecordingMode,
  type RecordingSettings
} from "@/services/recording";
import { useAppStore } from "@/stores/app";
import { useRecordingStore } from "@/stores/recording";
import { formatBytes } from "@/utils/format";
import { dialog, message } from "@/utils/ui/feedback";
import { useWaitForSelectedInstance } from "@/utils/ui/waitForInstance";
import FormSection from "@/views/components/FormSection";
import PageHeader from "@/views/components/PageHeader";
import { IconAction } from "@/views/components/ResourceToolbar";
import MicTest from "@/views/components/MicTest";
import VirtualKeyboard, {
  comboParts
} from "@/views/components/VirtualKeyboard";
import {
  ckKeySchema,
  getCkKeyByPhysicCode,
  getCkKeyName
} from "@/views/components/ckKey";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";

const REPLAY_PRESETS = [15, 30, 60, 120, 180, 240];
const QUICK_EXPORT_MINUTES = [1, 5, 10, 30];

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 时长 → 1:02:03 / 02:03 */
const formatDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0
    ? `${h}:${pad2(m)}:${pad2(s % 60)}`
    : `${pad2(m)}:${pad2(s % 60)}`;
};

/** 时间点：今天只显示时分秒，否则带上日期 */
const formatClock = (ms: number) => {
  const d = new Date(ms);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? time
    : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

function Row({
  label,
  hint,
  children,
  className
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2.5",
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm">{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function ModeCard({
  active,
  title,
  description,
  disabled,
  onClick
}: {
  active: boolean;
  title: string;
  description: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex flex-1 flex-col gap-1 rounded-lg border px-4 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
        active
          ? "border-primary bg-primary/8 ring-1 ring-primary/30"
          : "hover:bg-accent/50"
      )}
    >
      <span className="text-sm font-medium">{title}</span>
      <span className="text-xs leading-relaxed text-muted-foreground">
        {description}
      </span>
    </button>
  );
}

export default function Recording() {
  const t = useT();
  const navigate = useNavigate();
  const instance = useWaitForSelectedInstance();
  const instancePath = instance?.path;
  const running = useAppStore(s => s.runningInstancePid != null);
  const exporting = useRecordingStore(s => s.exporting);

  const [settings, setSettings] = useState<RecordingSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [storage, setStorage] = useState<RecordingStorage | null>(null);
  const [ring, setRing] = useState<RecordingRingInfo | null>(null);
  const [files, setFiles] = useState<RecordingFile[]>([]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [micDevices, setMicDevices] = useState<AudioDevice[]>([]);
  const rangeTouched = useRef(false);

  const hasBmlp =
    instance?.modLoaderType === "bmlp" && instance.modLoaderEnabled;

  // ── 读设置 ───────────────────────────────────────────────
  useEffect(() => {
    if (!instancePath) return;
    let alive = true;
    readRecordingSettings(instancePath)
      .then(s => alive && setSettings(s))
      .catch(e => {
        if (!alive) return;
        setLoadError(e instanceof Error ? e.message : String(e));
        setSettings({ ...RECORDING_DEFAULTS });
      });
    return () => {
      alive = false;
    };
    // 游戏退出后重新读一次（游戏里的模组设置菜单可能改过）
  }, [instancePath, running]);

  useEffect(() => {
    if (!instancePath || !settings) return;
    void resolveOutputDir(instancePath, settings.outputDir).then(setOutputDir);
  }, [instancePath, settings?.outputDir]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 自动保存（游戏运行时不写：BML+ 退出时会覆盖整个文件） ─────────
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSave = useRef<RecordingSettings | null>(null);
  const flush = useCallback(async () => {
    const next = pendingSave.current;
    pendingSave.current = null;
    if (!next || !instancePath) return;
    try {
      await saveRecordingSettings(instancePath, next);
    } catch (e) {
      message.error(
        t("recording.saveFailed", {
          reason: e instanceof Error ? e.message : String(e)
        })
      );
    }
  }, [instancePath, t]);
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      void flush();
    },
    [flush]
  );

  const update = (patch: Partial<RecordingSettings>) => {
    if (!settings || running) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    pendingSave.current = next;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush(), 400);
  };

  // ── 录音设备 ───────────────────────────────────────────────
  const loadMicDevices = useCallback(() => {
    backend.recording
      .micDevices()
      .then(setMicDevices)
      .catch(e => console.warn("Listing microphones failed:", e));
  }, []);
  useEffect(() => {
    if (settings?.microphone) loadMicDevices();
  }, [settings?.microphone, loadMicDevices]);

  // ── 磁盘占用 / 回放缓冲 / 录像列表 ─────────────────────────
  const hasAudio = !!settings && (settings.gameAudio || settings.microphone);
  useEffect(() => {
    if (!outputDir || !settings) return;
    let alive = true;
    backend.recording
      .storage(outputDir, settings.bitrate, hasAudio, settings.replayMinutes)
      .then(s => alive && setStorage(s))
      .catch(() => alive && setStorage(null));
    return () => {
      alive = false;
    };
  }, [outputDir, settings?.bitrate, settings?.replayMinutes, hasAudio]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(async () => {
    if (!outputDir) return;
    try {
      const [r, list] = await Promise.all([
        backend.recording.ringInfo(outputDir),
        backend.recording.list(outputDir)
      ]);
      setRing(r);
      setFiles(list);
    } catch (e) {
      console.warn("Reading recordings failed:", e);
    }
  }, [outputDir]);

  useEffect(() => {
    void refresh();
  }, [refresh, running]);

  // 游戏运行时回放缓冲一直在长，定时刷新时间轴
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  // 时间段默认选最近 5 分钟，用户拖过之后就不再跟随
  const span = ring?.exists ? Math.max(0, ring.endMs - ring.startMs) : 0;
  useEffect(() => {
    if (!ring?.exists || span <= 0) {
      setRange(null);
      return;
    }
    if (rangeTouched.current && range) {
      setRange([
        Math.max(ring.startMs, range[0]),
        Math.min(ring.endMs, range[1])
      ]);
      return;
    }
    setRange([Math.max(ring.startMs, ring.endMs - 5 * 60_000), ring.endMs]);
  }, [ring?.startMs, ring?.endMs]); // eslint-disable-line react-hooks/exhaustive-deps

  const onExport = async (startMs: number, endMs: number) => {
    if (!outputDir) return;
    try {
      const res = await exportReplay(outputDir, startMs, endMs);
      if (res.success) {
        const n = res.files?.length ?? 0;
        message.success(t("recording.replay.exported", { count: n }), {
          description:
            res.skipped > 0
              ? t("recording.replay.exportSkipped", { count: res.skipped })
              : undefined
        });
        void refresh();
      } else if (res.error) {
        message.error(
          t("recording.replay.exportFailed", { reason: res.error })
        );
      }
    } catch (e) {
      message.error(
        t("recording.replay.exportFailed", {
          reason: e instanceof Error ? e.message : String(e)
        })
      );
    }
  };

  const onClearRing = () => {
    dialog.warning({
      title: t("recording.replay.clearTitle"),
      content: t("recording.replay.clearMessage"),
      positiveText: t("common.dialog.confirm"),
      negativeText: t("common.dialog.cancel"),
      onPositiveClick: async () => {
        try {
          await backend.recording.clearRing(outputDir);
          message.success(t("recording.replay.cleared"));
        } catch (e) {
          message.error(String(e instanceof Error ? e.message : e));
        }
        void refresh();
      }
    });
  };

  const onDeleteFile = (file: RecordingFile) => {
    dialog.warning({
      title: t("common.message.warning"),
      content: t("recording.files.deleteMessage", { name: file.name }),
      positiveText: t("common.dialog.confirm"),
      negativeText: t("common.dialog.cancel"),
      onPositiveClick: async () => {
        try {
          await backend.trash(file.path);
        } catch (e) {
          message.error(String(e instanceof Error ? e.message : e));
        }
        void refresh();
      }
    });
  };

  const pickKey = () => {
    if (!settings) return;
    let modifiers = settings.toggleModifiers;
    dialog.create({
      title: t("recording.manual.key"),
      className: "sm:max-w-3xl",
      content: () => (
        <VirtualKeyboard
          t={t}
          value={settings.toggleKey}
          layout={ckKeySchema}
          keyFromCode={getCkKeyByPhysicCode}
          modifiers={settings.toggleModifiers}
          onModifiersChange={m => (modifiers = m)}
          onChange={v => {
            update({ toggleKey: v, toggleModifiers: modifiers });
            dialog.destroyAll();
          }}
        />
      )
    });
  };

  const pickFolder = async () => {
    if (!instancePath) return;
    const picked = await browse({
      directory: true,
      defaultPath: outputDir || undefined
    });
    // 选在游戏目录里面时存成相对路径，游戏目录整个搬走也不失效
    if (typeof picked === "string" && picked)
      update({ outputDir: toRelativeOutputDir(instancePath, picked) });
  };

  const resolutionKey = useMemo(() => {
    if (!settings) return "0x0";
    const key = `${settings.width}x${settings.height}`;
    return RESOLUTION_PRESETS.some(([w, h]) => `${w}x${h}` === key)
      ? key
      : "custom";
  }, [settings]);

  if (!settings) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader icon={Video} title={t("menu.recording")} />
      </div>
    );
  }

  const disabled = running;
  const needSpace =
    storage && ring
      ? Math.max(0, storage.bufferSize - (ring.exists ? ring.fileSize : 0))
      : 0;
  const lowSpace =
    settings.mode === 2 &&
    !!storage &&
    storage.diskFree >= 0 &&
    needSpace > storage.diskFree;
  const selectedMs = range ? range[1] - range[0] : 0;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PageHeader
        icon={Video}
        title={t("menu.recording")}
        subtitle={t(`recording.mode.status${settings.mode}`)}
        actions={
          <>
            <IconAction
              label={t("recording.refresh")}
              onClick={() => void refresh()}
            >
              <RefreshCw />
            </IconAction>
            <Button
              variant="outline"
              size="sm"
              disabled={!outputDir}
              onClick={() => {
                void backend
                  .mkdir(outputDir)
                  .then(() => backend.openInExplorer(outputDir));
              }}
            >
              <FolderOpen className="size-4" />
              {t("recording.openFolder")}
            </Button>
          </>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="stagger mx-auto flex w-full max-w-4xl flex-col gap-4 p-5 lg:p-6">
          {!hasBmlp && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
              <TriangleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="min-w-0 flex-1 text-muted-foreground">
                {t("recording.needBmlp")}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate("/patches")}
              >
                {t("recording.gotoPatches")}
              </Button>
            </div>
          )}
          {running && (
            <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
              <TriangleAlert className="size-4 shrink-0" />
              {t("recording.runningLocked")}
            </div>
          )}
          {loadError && <p className="text-xs text-destructive">{loadError}</p>}

          {/* 录制方式 */}
          <FormSection
            title={t("recording.mode.title")}
            icon={Clapperboard}
            description={t("recording.mode.description")}
          >
            <div className="flex flex-col gap-2 sm:flex-row">
              {([0, 1, 2] as RecordingMode[]).map(m => (
                <ModeCard
                  key={m}
                  active={settings.mode === m}
                  disabled={disabled}
                  title={t(`recording.mode.name${m}`)}
                  description={t(`recording.mode.desc${m}`)}
                  onClick={() => update({ mode: m })}
                />
              ))}
            </div>

            {settings.mode === 1 && (
              <div className="mt-3 divide-y">
                <Row
                  label={t("recording.manual.key")}
                  hint={t("recording.manual.keyHint")}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={pickKey}
                  >
                    {comboParts(
                      settings.toggleModifiers,
                      getCkKeyName(settings.toggleKey) ??
                        `#${settings.toggleKey}`
                    ).map((part, i) => (
                      <span key={i} className="flex items-center gap-1">
                        {i > 0 && (
                          <span className="text-muted-foreground">+</span>
                        )}
                        <Kbd>{part}</Kbd>
                      </span>
                    ))}
                  </Button>
                </Row>
                <Row
                  label={t("recording.manual.indicator")}
                  hint={t("recording.manual.indicatorHint")}
                >
                  <Switch
                    checked={settings.showIndicator}
                    disabled={disabled}
                    onCheckedChange={v => update({ showIndicator: v })}
                  />
                </Row>
              </div>
            )}

            {settings.mode === 2 && (
              <div className="mt-3 divide-y">
                <Row
                  label={t("recording.replay.length")}
                  hint={t("recording.replay.lengthHint", {
                    size: formatBytes(
                      replayBufferSize(
                        settings.bitrate,
                        hasAudio,
                        settings.replayMinutes
                      )
                    ),
                    free:
                      storage && storage.diskFree >= 0
                        ? formatBytes(storage.diskFree)
                        : "?"
                  })}
                >
                  <Select
                    value={String(settings.replayMinutes)}
                    disabled={disabled}
                    onValueChange={v => update({ replayMinutes: Number(v) })}
                  >
                    <SelectTrigger className="w-52">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[...new Set([...REPLAY_PRESETS, settings.replayMinutes])]
                        .sort((a, b) => a - b)
                        .map(m => (
                          <SelectItem key={m} value={String(m)}>
                            <span>
                              {m >= 60 && m % 60 === 0
                                ? t("recording.hours", { n: m / 60 })
                                : t("recording.minutes", { n: m })}
                            </span>
                            {/* 每档要预先占多大，按当前码率 / 音频设置算 */}
                            <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                              {formatBytes(
                                replayBufferSize(settings.bitrate, hasAudio, m)
                              )}
                            </span>
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </Row>
                {lowSpace && (
                  <p className="py-2 text-xs text-destructive">
                    {t("recording.replay.lowSpace")}
                  </p>
                )}
                <p className="pt-2.5 text-xs leading-relaxed text-muted-foreground">
                  {t("recording.replay.explain")}
                </p>
              </div>
            )}
          </FormSection>

          {/* 画面 */}
          <FormSection title={t("recording.video.title")} icon={Monitor}>
            <div className="divide-y">
              <Row
                label={t("recording.video.resolution")}
                hint={t("recording.video.resolutionHint")}
              >
                <Select
                  value={resolutionKey}
                  disabled={disabled}
                  onValueChange={v => {
                    if (v === "custom") {
                      update({ width: 1920, height: 1080 });
                      return;
                    }
                    const [w, h] = v.split("x").map(Number);
                    update({ width: w, height: h });
                  }}
                >
                  <SelectTrigger className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RESOLUTION_PRESETS.map(([w, h]) => (
                      <SelectItem key={`${w}x${h}`} value={`${w}x${h}`}>
                        {w === 0
                          ? t("recording.video.followWindow")
                          : `${w} × ${h}`}
                      </SelectItem>
                    ))}
                    <SelectItem value="custom">
                      {t("recording.video.custom")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              {resolutionKey === "custom" && (
                <Row label={t("recording.video.customSize")}>
                  <Input
                    type="number"
                    className="w-24"
                    min={64}
                    max={4096}
                    disabled={disabled}
                    value={settings.width}
                    onChange={e =>
                      update({
                        width: Math.max(0, Number(e.target.value) || 0)
                      })
                    }
                  />
                  <span className="text-muted-foreground">×</span>
                  <Input
                    type="number"
                    className="w-24"
                    min={64}
                    max={4096}
                    disabled={disabled}
                    value={settings.height}
                    onChange={e =>
                      update({
                        height: Math.max(0, Number(e.target.value) || 0)
                      })
                    }
                  />
                </Row>
              )}
              <Row label={t("recording.video.fps")}>
                <Select
                  value={String(settings.fps)}
                  disabled={disabled}
                  onValueChange={v => update({ fps: Number(v) })}
                >
                  <SelectTrigger className="w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...new Set([...FPS_PRESETS, settings.fps])]
                      .sort((a, b) => a - b)
                      .map(f => (
                        <SelectItem key={f} value={String(f)}>
                          {f} FPS
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </Row>
              <Row
                label={t("recording.video.bitrate")}
                hint={t("recording.video.bitrateHint")}
              >
                <Select
                  value={String(settings.bitrate)}
                  disabled={disabled}
                  onValueChange={v => update({ bitrate: Number(v) })}
                >
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...new Set([...BITRATE_PRESETS, settings.bitrate])]
                      .sort((a, b) => a - b)
                      .map(b => (
                        <SelectItem key={b} value={String(b)}>
                          {b / 1000} Mbps
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </Row>
            </div>
          </FormSection>

          {/* 声音 */}
          <FormSection title={t("recording.audio.title")} icon={Mic}>
            <div className="divide-y">
              <Row
                label={t("recording.audio.game")}
                hint={t("recording.audio.gameHint")}
              >
                <Switch
                  checked={settings.gameAudio}
                  disabled={disabled}
                  onCheckedChange={v => update({ gameAudio: v })}
                />
              </Row>
              <Row label={t("recording.audio.mic")}>
                <Switch
                  checked={settings.microphone}
                  disabled={disabled}
                  onCheckedChange={v => update({ microphone: v })}
                />
              </Row>
              {settings.microphone && (
                <Row label={t("recording.audio.micDevice")}>
                  <Select
                    value={settings.micDevice || "__default"}
                    disabled={disabled}
                    onOpenChange={open => open && loadMicDevices()}
                    onValueChange={v =>
                      update({ micDevice: v === "__default" ? "" : v })
                    }
                  >
                    <SelectTrigger className="w-72">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__default">
                        {t("recording.audio.micDefault", {
                          name:
                            micDevices.find(d => d.default)?.name ??
                            t("common.unknown")
                        })}
                      </SelectItem>
                      {micDevices.map(d => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.name || d.id}
                        </SelectItem>
                      ))}
                      {settings.micDevice &&
                        !micDevices.some(d => d.id === settings.micDevice) && (
                          <SelectItem value={settings.micDevice}>
                            {t("recording.audio.micMissing")}
                          </SelectItem>
                        )}
                    </SelectContent>
                  </Select>
                </Row>
              )}
              {settings.microphone && (
                <Row label={t("recording.audio.micVolume")}>
                  <div className="flex w-64 items-center gap-3">
                    <Slider
                      min={0}
                      max={200}
                      step={5}
                      disabled={disabled}
                      value={[Math.round(settings.micVolume * 100)]}
                      onValueChange={([v]) => update({ micVolume: v / 100 })}
                    />
                    <span className="w-12 shrink-0 text-right text-sm tabular-nums">
                      {Math.round(settings.micVolume * 100)}%
                    </span>
                  </div>
                </Row>
              )}
              {settings.microphone && (
                <div className="py-2.5">
                  <MicTest
                    deviceId={settings.micDevice}
                    volume={settings.micVolume}
                  />
                </div>
              )}
            </div>
          </FormSection>

          {/* 保存位置 */}
          <FormSection
            title={t("recording.output.title")}
            icon={FolderOpen}
            description={t("recording.output.hint", {
              default: DEFAULT_OUTPUT_DIR
            })}
          >
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
                <Input
                  className="flex-1 font-mono text-xs"
                  placeholder={DEFAULT_OUTPUT_DIR}
                  disabled={disabled}
                  value={settings.outputDir}
                  onChange={e => update({ outputDir: e.target.value })}
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  disabled={disabled}
                  onClick={() => void pickFolder()}
                >
                  {t("recording.output.change")}
                </Button>
                {settings.outputDir && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-9"
                    disabled={disabled}
                    onClick={() => update({ outputDir: "" })}
                  >
                    {t("recording.output.reset")}
                  </Button>
                )}
              </div>
              <p className="text-xs break-all text-muted-foreground">
                {t("recording.output.resolved")}
                <span className="font-mono">{outputDir}</span>
              </p>
            </div>
          </FormSection>

          {/* 回放缓冲 */}
          {(settings.mode === 2 || ring?.exists) && (
            <FormSection
              title={t("recording.replay.title")}
              icon={History}
              description={
                ring?.exists
                  ? t("recording.replay.summary", {
                      duration: formatDuration(span),
                      used: formatBytes(ring.used),
                      size: formatBytes(ring.fileSize)
                    })
                  : t("recording.replay.empty")
              }
            >
              {ring?.exists && span > 0 && range ? (
                <div className="flex flex-col gap-3">
                  {/* 时间轴：每段是一次游戏会话 */}
                  <div className="relative h-7 overflow-hidden rounded-md bg-muted/60">
                    {ring.sessions.map(s => (
                      <div
                        key={s.id}
                        title={`${formatClock(s.startMs)} – ${formatClock(s.endMs)}`}
                        className={cn(
                          "absolute inset-y-0 rounded-sm",
                          s.hasInit ? "bg-primary/35" : "bg-muted-foreground/25"
                        )}
                        style={{
                          left: `${((s.startMs - ring.startMs) / span) * 100}%`,
                          width: `${Math.max(0.3, ((s.endMs - s.startMs) / span) * 100)}%`
                        }}
                      />
                    ))}
                    <div
                      className="absolute inset-y-0 border-x-2 border-primary bg-primary/20"
                      style={{
                        left: `${((range[0] - ring.startMs) / span) * 100}%`,
                        width: `${((range[1] - range[0]) / span) * 100}%`
                      }}
                    />
                  </div>
                  <Slider
                    min={0}
                    max={Math.ceil(span / 1000)}
                    step={1}
                    value={[
                      Math.round((range[0] - ring.startMs) / 1000),
                      Math.round((range[1] - ring.startMs) / 1000)
                    ]}
                    onValueChange={([a, b]) => {
                      rangeTouched.current = true;
                      setRange([
                        ring.startMs + a * 1000,
                        Math.min(ring.endMs, ring.startMs + b * 1000)
                      ]);
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {formatClock(range[0])} → {formatClock(range[1])}
                      <span className="ml-2 text-foreground">
                        ({formatDuration(selectedMs)})
                      </span>
                    </span>
                    <span>
                      {formatClock(ring.startMs)} – {formatClock(ring.endMs)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {QUICK_EXPORT_MINUTES.map(m => (
                      <Button
                        key={m}
                        size="sm"
                        variant="ghost"
                        disabled={!!exporting}
                        onClick={() => {
                          rangeTouched.current = true;
                          setRange([
                            Math.max(ring.startMs, ring.endMs - m * 60_000),
                            ring.endMs
                          ]);
                        }}
                      >
                        {t("recording.replay.lastMinutes", { n: m })}
                      </Button>
                    ))}
                    <div className="flex-1" />
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={running || !!exporting}
                      onClick={onClearRing}
                    >
                      <Trash2 className="size-4" />
                      {t("recording.replay.clear")}
                    </Button>
                    <Button
                      size="sm"
                      disabled={!!exporting || selectedMs <= 0}
                      onClick={() => void onExport(range[0], range[1])}
                    >
                      <Download className="size-4" />
                      {t("recording.replay.export")}
                    </Button>
                  </div>

                  {exporting && (
                    <div className="flex items-center gap-3">
                      <Progress
                        className="flex-1"
                        value={
                          exporting.total > 0
                            ? (exporting.done / exporting.total) * 100
                            : 0
                        }
                      />
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatBytes(exporting.done)} /{" "}
                        {formatBytes(exporting.total)}
                      </span>
                      <IconAction
                        label={t("common.dialog.cancel")}
                        onClick={() => void cancelExport()}
                      >
                        <X />
                      </IconAction>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {t("recording.replay.exportHint")}
                  </p>
                </div>
              ) : (
                ring?.exists && (
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={running}
                      onClick={onClearRing}
                    >
                      <Trash2 className="size-4" />
                      {t("recording.replay.clear")}
                    </Button>
                  </div>
                )
              )}
            </FormSection>
          )}

          {/* 录像文件 */}
          <FormSection
            title={t("recording.files.title")}
            icon={Film}
            badge={files.length ? String(files.length) : undefined}
          >
            {files.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("recording.files.empty")}
              </p>
            ) : (
              <div className="flex flex-col divide-y">
                {files.map(f => (
                  <div
                    key={f.path}
                    className="flex items-center gap-3 py-2 text-sm"
                  >
                    <Film className="size-4 shrink-0 text-muted-foreground" />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{f.name}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {new Date(f.modTime).toLocaleString()} ·{" "}
                        {f.durationMs > 0
                          ? formatDuration(f.durationMs)
                          : t("recording.files.unknownDuration")}{" "}
                        · {formatBytes(f.size)}
                      </span>
                    </div>
                    <IconAction
                      label={t("recording.files.play")}
                      onClick={() => void backend.open(f.path)}
                    >
                      <Play />
                    </IconAction>
                    <IconAction
                      label={t("recording.files.reveal")}
                      onClick={() => void backend.openInExplorer(f.path)}
                    >
                      <FolderOpen />
                    </IconAction>
                    <IconAction
                      label={t("recording.files.delete")}
                      onClick={() => onDeleteFile(f)}
                    >
                      <Trash2 />
                    </IconAction>
                  </div>
                ))}
              </div>
            )}
          </FormSection>
        </div>
      </div>
    </div>
  );
}
