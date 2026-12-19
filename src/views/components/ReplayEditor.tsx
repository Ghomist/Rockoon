import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Download,
  Gamepad2,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
  X
} from "lucide-react";
import backend, { type ReplayTimeline } from "@/backend";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { cancelExport, exportReplay } from "@/services/recording";
import { useRecordingStore } from "@/stores/recording";
import { formatBytes } from "@/utils/format";
import { dialog, message } from "@/utils/ui/feedback";
import { IconAction } from "@/views/components/ResourceToolbar";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Slider } from "@/components/ui/slider";

const pad2 = (n: number) => String(n).padStart(2, "0");

export const formatDuration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0
    ? `${h}:${pad2(m)}:${pad2(s % 60)}`
    : `${pad2(m)}:${pad2(s % 60)}`;
};

/** 时间点：今天只显示时分秒，否则带上日期 */
export const formatClock = (ms: number) => {
  const d = new Date(ms);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

const QUICK_MINUTES = [1, 5, 10, 30];

/** 选区：虚线边框 + 斜线遮罩 */
const SELECTION_STYLE = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, color-mix(in oklab, var(--primary) 38%, transparent) 0 2px, transparent 2px 7px)"
};

interface Props {
  outputDir: string;
  /** 游戏在跑：缓冲还在长，「上一局」指当前这局之前的那局 */
  running: boolean;
  /** 导出 / 清空后让页面刷新录像列表和占用 */
  onChanged: () => void;
}

/**
 * 回放缓冲的剪辑区。时间轴是「拼接时间轴」：各次游戏会话从左往右首尾相接（去掉中间没录的空档），
 * 整条的宽度是设定的保留时长，右边空着的部分还没录满。预览把参数相同的相邻会话当成一个视频连续播放，
 * 播到头自动接下一组；导出按同一套拼接规则，所见即所得。时间都是「内容时间」（毫秒）。
 */
export default function ReplayEditor({ outputDir, running, onChanged }: Props) {
  const t = useT();
  const exporting = useRecordingStore(s => s.exporting);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [tl, setTl] = useState<ReplayTimeline | null>(null);
  const [loadingTl, setLoadingTl] = useState(false);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [group, setGroup] = useState(0);
  const [loadingVideo, setLoadingVideo] = useState(false);
  const [videoError, setVideoError] = useState("");
  const [playhead, setPlayhead] = useState<number | null>(null);
  /** 视频还没加载好时要跳去的内容时间 */
  const pendingSeek = useRef<number | null>(null);
  /** 「播放所选」播到这里停；接下一组时是否继续播放 */
  const stopAt = useRef<number | null>(null);
  const autoplay = useRef(false);

  const load = useCallback(async () => {
    if (!outputDir) return;
    setLoadingTl(true);
    try {
      const next = await backend.recording.timeline(outputDir);
      setTl(next);
      // 默认选最近 5 分钟
      setRange([Math.max(0, next.totalMs - 5 * 60_000), next.totalMs]);
      setGroup(Math.max(0, next.groups.length - 1));
      pendingSeek.current = Math.max(0, next.totalMs - 5 * 60_000);
      setPlayhead(null);
      setVideoError("");
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingTl(false);
    }
  }, [outputDir]);

  // 打开时、游戏退出后（缓冲有了新内容）重新拿快照
  useEffect(() => {
    void load();
  }, [load, running]);

  if (!tl || !tl.token || tl.totalMs <= 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {loadingTl ? t("common.loading") : t("recording.replay.empty")}
      </p>
    );
  }

  const total = tl.totalMs;
  // 整条的刻度 = 保留时长（还没录满时右边留空）；录的比设定长（刚改短了时长）就按实际
  const scale = Math.max(tl.windowMs, total, 1);
  const pct = (ms: number) => `${(Math.min(ms, scale) / scale) * 100}%`;
  const groupAt = (ms: number) => {
    const i = tl.groups.findIndex(
      g => ms >= g.contentStartMs && ms < g.contentStartMs + g.durationMs
    );
    return i >= 0 ? i : tl.groups.length - 1;
  };
  const sessionAt = (ms: number) =>
    tl.sessions.find(
      s => ms >= s.contentStartMs && ms < s.contentStartMs + s.durationMs
    ) ?? tl.sessions[tl.sessions.length - 1];

  // 选区里真正有录像的部分（超出录像末尾的忽略）
  const effFrom = Math.min(range[0], total);
  const effTo = Math.min(range[1], total);
  const effMs = Math.max(0, effTo - effFrom);

  const seekTo = (ms: number) => {
    ms = Math.max(0, Math.min(ms, total - 50));
    const g = groupAt(ms);
    if (g !== group) {
      pendingSeek.current = ms;
      setLoadingVideo(true);
      setGroup(g);
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = (ms - tl.groups[g].contentStartMs) / 1000;
    setPlayhead(ms);
  };

  const onLoaded = () => {
    setLoadingVideo(false);
    setVideoError("");
    const v = videoRef.current;
    if (!v) return;
    if (pendingSeek.current != null) {
      v.currentTime = Math.max(
        0,
        (pendingSeek.current - tl.groups[group].contentStartMs) / 1000
      );
      setPlayhead(pendingSeek.current);
      pendingSeek.current = null;
    }
    if (autoplay.current) {
      autoplay.current = false;
      void v.play();
    }
  };

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const ms = tl.groups[group].contentStartMs + v.currentTime * 1000;
    setPlayhead(ms);
    if (stopAt.current != null && ms >= stopAt.current) {
      v.pause();
      stopAt.current = null;
    }
  };

  // 一组播完：接着放下一组，看起来就是一个视频
  const onEnded = () => {
    if (group + 1 < tl.groups.length) {
      autoplay.current = true;
      pendingSeek.current = tl.groups[group + 1].contentStartMs;
      setLoadingVideo(true);
      setGroup(group + 1);
    }
  };

  const playSelection = () => {
    if (effMs <= 0) return;
    stopAt.current = effTo;
    autoplay.current = true;
    if (groupAt(effFrom) === group) {
      seekTo(effFrom);
      autoplay.current = false;
      void videoRef.current?.play();
    } else {
      seekTo(effFrom);
    }
  };

  const onSlider = ([a, b]: number[]) => {
    const next: [number, number] = [a * 1000, b * 1000];
    // 动的是哪一端，预览就跳到哪一端（落在没录的地方就停在录像末尾）
    if (next[0] !== range[0]) seekTo(next[0]);
    else if (next[1] !== range[1]) seekTo(next[1]);
    stopAt.current = null;
    setRange(next);
  };

  const onBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    seekTo(((e.clientX - rect.left) / rect.width) * scale);
  };

  // 「上一局」：游戏在跑时最后一局还在录，取它前面那局
  const prevSession = running
    ? tl.sessions[tl.sessions.length - 2]
    : tl.sessions[tl.sessions.length - 1];

  const selectAndPreview = (from: number, to: number) => {
    setRange([from, to]);
    stopAt.current = null;
    seekTo(from);
  };

  const onExport = async () => {
    try {
      const res = await exportReplay(outputDir, tl.token, effFrom, effTo);
      if (res.success) {
        message.success(
          t("recording.replay.exported", { count: res.files?.length ?? 0 }),
          {
            description:
              res.skipped > 0
                ? t("recording.replay.exportSkipped", { count: res.skipped })
                : undefined
          }
        );
        onChanged();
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

  const onClear = () => {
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
        setTl(null);
        onChanged();
      }
    });
  };

  const cur = tl.groups[group];
  const playSession = playhead != null ? sessionAt(playhead) : undefined;

  return (
    <div className="flex flex-col gap-3">
      {/* 预览 */}
      <div className="relative overflow-hidden rounded-md bg-black">
        <video
          ref={videoRef}
          key={cur?.url}
          src={cur?.url}
          controls
          preload="metadata"
          className="aspect-video w-full"
          onLoadedMetadata={onLoaded}
          onTimeUpdate={onTimeUpdate}
          onSeeked={onTimeUpdate}
          onEnded={onEnded}
          onError={() => {
            setLoadingVideo(false);
            setVideoError(t("recording.replay.previewError"));
          }}
        />
        {loadingVideo && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/40">
            <Loader2 className="size-6 animate-spin text-white" />
          </div>
        )}
      </div>
      {videoError && <p className="text-xs text-destructive">{videoError}</p>}

      {/* 缓冲条：各局从左往右首尾相接；点一下跳到那里 */}
      <div
        className="relative h-9 cursor-pointer overflow-hidden rounded-md border bg-muted/40"
        onClick={onBarClick}
      >
        {tl.sessions.map((s, i) => (
          <div
            key={s.id}
            title={t("recording.replay.sessionTip", {
              n: i + 1,
              time: formatClock(s.wallStartMs),
              duration: formatDuration(s.durationMs)
            })}
            className={cn(
              "absolute inset-y-0 border-r border-background/70",
              i % 2 ? "bg-primary/30" : "bg-primary/45"
            )}
            style={{
              left: pct(s.contentStartMs),
              width: pct(s.durationMs)
            }}
          />
        ))}
        {/* 选区：虚线框 + 斜线；超出录像末尾的部分只画虚线（会被忽略） */}
        <div
          className="pointer-events-none absolute inset-y-0 rounded-sm border-2 border-dashed border-primary"
          style={{
            left: pct(range[0]),
            width: pct(range[1] - range[0]),
            ...SELECTION_STYLE
          }}
        />
        {range[1] > total && (
          <div
            className="pointer-events-none absolute inset-y-0 bg-background/60"
            style={{ left: pct(Math.max(range[0], total)), right: 0 }}
          />
        )}
        {playhead != null && (
          <div
            className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground"
            style={{ left: pct(playhead) }}
          />
        )}
      </div>
      <Slider
        min={0}
        max={Math.ceil(scale / 1000)}
        step={1}
        value={[Math.round(range[0] / 1000), Math.round(range[1] / 1000)]}
        onValueChange={onSlider}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span>
          {formatDuration(range[0])} → {formatDuration(range[1])}
          <span className="ml-1.5 text-foreground">
            {t("recording.replay.selected", {
              duration: formatDuration(effMs)
            })}
          </span>
          {range[1] > total && (
            <span className="ml-1.5">{t("recording.replay.ignoredTail")}</span>
          )}
        </span>
        <span>
          {playhead != null && playSession && (
            <span className="mr-3">
              {t("recording.replay.playhead", {
                time: formatDuration(playhead),
                clock: formatClock(
                  playSession.wallStartMs +
                    (playhead - playSession.contentStartMs)
                )
              })}
            </span>
          )}
          {t("recording.replay.recordedOf", {
            recorded: formatDuration(total),
            window: formatDuration(scale)
          })}
        </span>
      </div>

      {/* 定位 */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={playhead == null}
          onClick={() =>
            playhead != null &&
            setRange([Math.min(playhead, range[1] - 1000), range[1]])
          }
        >
          <ArrowLeftToLine className="size-4" />
          {t("recording.replay.markStart")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={playhead == null}
          onClick={() =>
            playhead != null &&
            setRange([range[0], Math.max(playhead, range[0] + 1000)])
          }
        >
          <ArrowRightToLine className="size-4" />
          {t("recording.replay.markEnd")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={effMs <= 0}
          onClick={playSelection}
        >
          <Play className="size-4" />
          {t("recording.replay.playSelection")}
        </Button>
        <div className="flex-1" />
        <IconAction
          label={t("recording.replay.reloadPreview")}
          disabled={loadingTl}
          onClick={() => void load()}
        >
          <RefreshCw />
        </IconAction>
      </div>

      {/* 快速选择 + 导出 */}
      <div className="flex flex-wrap items-center gap-2">
        {QUICK_MINUTES.map(m => (
          <Button
            key={m}
            size="sm"
            variant="ghost"
            disabled={!!exporting}
            onClick={() =>
              selectAndPreview(Math.max(0, total - m * 60_000), total)
            }
          >
            {t("recording.replay.lastMinutes", { n: m })}
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          disabled={!!exporting || !prevSession}
          title={
            prevSession
              ? `${formatClock(prevSession.wallStartMs)} · ${formatDuration(prevSession.durationMs)}`
              : undefined
          }
          onClick={() =>
            prevSession &&
            selectAndPreview(
              prevSession.contentStartMs,
              prevSession.contentStartMs + prevSession.durationMs
            )
          }
        >
          <Gamepad2 className="size-4" />
          {t("recording.replay.lastSession")}
        </Button>
        <div className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          disabled={running || !!exporting}
          onClick={onClear}
        >
          <Trash2 className="size-4" />
          {t("recording.replay.clear")}
        </Button>
        <Button
          size="sm"
          disabled={!!exporting || effMs <= 0}
          onClick={() => void onExport()}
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
              exporting.total > 0 ? (exporting.done / exporting.total) * 100 : 0
            }
          />
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatBytes(exporting.done)} / {formatBytes(exporting.total)}
          </span>
          <IconAction
            label={t("common.dialog.cancel")}
            onClick={() => void cancelExport()}
          >
            <X />
          </IconAction>
        </div>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("recording.replay.exportHint")}
      </p>
    </div>
  );
}
