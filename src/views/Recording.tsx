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
  Film,
  FolderOpen,
  HardDrive,
  History,
  Mic,
  Monitor,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
  TriangleAlert,
  Video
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
  readRecordingSettings,
  replayBufferSize,
  resolveOutputDir,
  saveRecordingSettings,
  toRelativeOutputDir,
  type RecordingSettings
} from "@/services/recording";
import { useAppStore } from "@/stores/app";
import { formatBytes } from "@/utils/format";
import { dialog, message } from "@/utils/ui/feedback";
import { useWaitForSelectedInstance } from "@/utils/ui/waitForInstance";
import FormSection from "@/views/components/FormSection";
import PageHeader from "@/views/components/PageHeader";
import { IconAction } from "@/views/components/ResourceToolbar";
import MicTest from "@/views/components/MicTest";
import ReplayEditor, { formatDuration } from "@/views/components/ReplayEditor";
import SectionedPage, { PageSection } from "@/views/components/SectionedPage";
import type { NavItem } from "@/views/components/SettingsNav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

/** 一格「数值 + 说明」，存储概览用 */
function Stat({
  label,
  value,
  tone
}: {
  label: string;
  value: string;
  tone?: "warn" | "muted";
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md border bg-muted/30 px-3 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={cn(
          "text-sm font-medium tabular-nums",
          tone === "warn" && "text-destructive",
          tone === "muted" && "text-muted-foreground"
        )}
      >
        {value}
      </span>
    </div>
  );
}

export default function Recording() {
  const t = useT();
  const navigate = useNavigate();
  const instance = useWaitForSelectedInstance();
  const instancePath = instance?.path;
  const running = useAppStore(s => s.runningInstancePid != null);

  const [settings, setSettings] = useState<RecordingSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [storage, setStorage] = useState<RecordingStorage | null>(null);
  const [ring, setRing] = useState<RecordingRingInfo | null>(null);
  const [files, setFiles] = useState<RecordingFile[]>([]);
  const [micDevices, setMicDevices] = useState<AudioDevice[]>([]);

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

  // ── 磁盘剩余 / 缓冲文件 / 录像列表 ─────────────────────────
  const hasAudio = !!settings && (settings.gameAudio || settings.microphone);
  useEffect(() => {
    if (!outputDir) return;
    let alive = true;
    backend.recording
      .storage(outputDir, 0, false, 1)
      .then(s => alive && setStorage(s))
      .catch(() => alive && setStorage(null));
    return () => {
      alive = false;
    };
  }, [outputDir, running]);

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

  // 游戏运行时缓冲一直在写，占用量定时刷新
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [running, refresh]);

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

  const lengthLabel = (m: number) =>
    m >= 60 && m % 60 === 0
      ? t("recording.hours", { n: m / 60 })
      : t("recording.minutes", { n: m });

  const nav: NavItem[] = [
    { id: "replay", label: t("recording.nav.replay"), icon: History },
    { id: "clips", label: t("recording.nav.clips"), icon: Scissors },
    { id: "video", label: t("recording.video.title"), icon: Monitor },
    { id: "audio", label: t("recording.audio.title"), icon: Mic },
    { id: "output", label: t("recording.output.title"), icon: FolderOpen },
    { id: "files", label: t("recording.files.title"), icon: Film }
  ];

  const header = (
    <PageHeader
      icon={Video}
      title={t("menu.recording")}
      subtitle={
        settings ? t(`recording.mode.status${settings.mode}`) : undefined
      }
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
  );

  if (!settings) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader icon={Video} title={t("menu.recording")} />
      </div>
    );
  }

  const disabled = running;
  const enabled = settings.mode === 2;
  // 预计占用：按当前设置实时算（与模组分配缓冲文件用的是同一公式）
  const bufferSize = replayBufferSize(
    settings.bitrate,
    hasAudio,
    settings.replayMinutes
  );
  const currentFile = ring?.exists ? ring.fileSize : 0;
  const willRealloc = currentFile > 0 && currentFile !== bufferSize;
  const lowSpace =
    enabled &&
    !!storage &&
    storage.diskFree >= 0 &&
    bufferSize - currentFile > storage.diskFree;

  return (
    <SectionedPage nav={nav} header={header}>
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

      {/* 自动回放：开关、保留时长、存储占用 */}
      <PageSection id="replay">
        <FormSection
          title={t("recording.nav.replay")}
          icon={History}
          description={t("recording.mode.description")}
        >
          <div className="divide-y">
            <Row
              label={t("recording.mode.enable")}
              hint={t("recording.mode.desc2")}
            >
              <Switch
                checked={enabled}
                disabled={disabled}
                onCheckedChange={v => update({ mode: v ? 2 : 0 })}
              />
            </Row>
            <Row label={t("recording.replay.length")}>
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
                        <span>{lengthLabel(m)}</span>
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
          </div>

          {/* 存储：随码率 / 时长 / 音频实时更新 */}
          <div className="mt-3 flex flex-col gap-2">
            <div className="flex items-center gap-2 text-sm font-medium">
              <HardDrive className="size-4 text-muted-foreground" />
              {t("recording.storage.title")}
            </div>
            <div className="flex flex-wrap gap-2">
              <Stat
                label={t("recording.storage.estimate")}
                value={formatBytes(bufferSize)}
              />
              <Stat
                label={t("recording.storage.current")}
                value={
                  currentFile > 0
                    ? formatBytes(currentFile)
                    : t("recording.storage.none")
                }
                tone={currentFile > 0 ? undefined : "muted"}
              />
              <Stat
                label={t("recording.storage.free")}
                value={
                  storage && storage.diskFree >= 0
                    ? formatBytes(storage.diskFree)
                    : "?"
                }
                tone={lowSpace ? "warn" : undefined}
              />
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("recording.storage.formula", {
                bitrate: settings.bitrate / 1000,
                minutes: lengthLabel(settings.replayMinutes)
              })}
              {willRealloc && " " + t("recording.storage.realloc")}
            </p>
            {lowSpace && (
              <p className="text-xs text-destructive">
                {t("recording.replay.lowSpace")}
              </p>
            )}
          </div>
        </FormSection>
      </PageSection>

      {/* 回放剪辑：预览 + 选区 + 导出 */}
      <PageSection id="clips">
        <FormSection
          title={t("recording.nav.clips")}
          icon={Scissors}
          description={
            ring?.exists
              ? t("recording.replay.summary", {
                  used: formatBytes(ring.used),
                  size: formatBytes(ring.fileSize)
                })
              : undefined
          }
        >
          {outputDir && (
            <ReplayEditor
              outputDir={outputDir}
              running={running}
              onChanged={() => void refresh()}
            />
          )}
        </FormSection>
      </PageSection>

      <PageSection id="video">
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
              hint={t("recording.video.bitrateSize", {
                minutes: lengthLabel(settings.replayMinutes),
                size: formatBytes(bufferSize)
              })}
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
      </PageSection>

      <PageSection id="audio">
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
      </PageSection>

      <PageSection id="output">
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
      </PageSection>

      <PageSection id="files">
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
      </PageSection>
    </SectionedPage>
  );
}
