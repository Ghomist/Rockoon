import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Loader2,
  Play,
  RefreshCw
} from "lucide-react";
import backend, { type RecordingRingInfo } from "@/backend";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { IconAction } from "@/views/components/ResourceToolbar";
import { Button } from "@/components/ui/button";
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

type Preview = {
  sessionId: number;
  url: string;
  startMs: number;
  durationMs: number;
};

interface Props {
  ring: RecordingRingInfo;
  outputDir: string;
  range: [number, number];
  onRangeChange: (range: [number, number]) => void;
  /** 游戏还在跑：缓冲在增长，预览是打开时的快照，给个刷新按钮 */
  running: boolean;
}

/**
 * 回放缓冲的剪辑区：上面是预览（Go 把一次游戏会话拼成虚拟 MP4，本机 HTTP 提供），
 * 下面是时间轴 + 选区。拖选区两端会把预览跳到那一帧；也可以边看边把当前画面设为起点 / 终点。
 * 预览按会话切换：跳到哪次会话的时间里就打开哪次会话。
 */
export default function ReplayEditor({
  ring,
  outputDir,
  range,
  onRangeChange,
  running
}: Props) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [playheadMs, setPlayheadMs] = useState<number | null>(null);
  /** 预览还没加载好时要跳去的时间（墙上时间） */
  const pendingSeek = useRef<number | null>(null);
  /** 「播放所选」：播到选区终点自动停 */
  const stopAt = useRef<number | null>(null);
  const span = Math.max(1, ring.endMs - ring.startMs);

  const sessionAt = (ms: number) => {
    const usable = ring.sessions.filter(s => s.hasInit);
    return (
      usable.find(s => ms >= s.startMs && ms <= s.endMs) ??
      // 落在两次会话之间：取最近的那次
      usable.reduce<(typeof usable)[number] | undefined>((best, s) => {
        const d = Math.min(Math.abs(ms - s.startMs), Math.abs(ms - s.endMs));
        const bd = best
          ? Math.min(Math.abs(ms - best.startMs), Math.abs(ms - best.endMs))
          : Infinity;
        return d < bd ? s : best;
      }, undefined)
    );
  };

  const openPreview = async (sessionId: number, seekMs: number) => {
    setLoading(true);
    setError("");
    pendingSeek.current = seekMs;
    try {
      const p = await backend.recording.preview(outputDir, sessionId);
      setPreview({ sessionId, ...p });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    }
  };

  const applySeek = (ms: number, p: Preview) => {
    const v = videoRef.current;
    if (!v) return;
    const sec = Math.min(
      Math.max(0, (ms - p.startMs) / 1000),
      Math.max(0, (v.duration || p.durationMs / 1000) - 0.05)
    );
    v.currentTime = sec;
    setPlayheadMs(p.startMs + sec * 1000);
  };

  const seekTo = (ms: number) => {
    const s = sessionAt(ms);
    if (!s) return;
    if (!preview || preview.sessionId !== s.id) {
      void openPreview(s.id, ms);
      return;
    }
    applySeek(ms, preview);
  };

  // 打开时预览选区起点
  useEffect(() => {
    seekTo(range[0]);
  }, [outputDir]); // eslint-disable-line react-hooks/exhaustive-deps

  const onLoaded = () => {
    setLoading(false);
    if (preview && pendingSeek.current != null) {
      applySeek(pendingSeek.current, preview);
      pendingSeek.current = null;
    }
  };

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v || !preview) return;
    const ms = preview.startMs + v.currentTime * 1000;
    setPlayheadMs(ms);
    if (stopAt.current != null && ms >= stopAt.current) {
      v.pause();
      stopAt.current = null;
    }
  };

  const playSelection = () => {
    stopAt.current = range[1];
    const s = sessionAt(range[0]);
    if (preview && s && preview.sessionId === s.id) {
      applySeek(range[0], preview);
      void videoRef.current?.play();
    } else {
      seekTo(range[0]);
    }
  };

  const reload = () => {
    if (preview) void openPreview(preview.sessionId, playheadMs ?? range[0]);
  };

  const onSlider = ([a, b]: number[]) => {
    const next: [number, number] = [
      ring.startMs + a * 1000,
      Math.min(ring.endMs, ring.startMs + b * 1000)
    ];
    // 动的是哪一端，预览就跳到哪一端
    if (next[0] !== range[0]) seekTo(next[0]);
    else if (next[1] !== range[1]) seekTo(next[1]);
    stopAt.current = null;
    onRangeChange(next);
  };

  const onTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    seekTo(ring.startMs + ratio * span);
  };

  const pct = (ms: number) => `${((ms - ring.startMs) / span) * 100}%`;
  const canMark = playheadMs != null;

  return (
    <div className="flex flex-col gap-3">
      {/* 预览 */}
      <div className="relative overflow-hidden rounded-md bg-black">
        <video
          ref={videoRef}
          key={preview?.url}
          src={preview?.url}
          controls
          preload="metadata"
          className="aspect-video w-full"
          onLoadedMetadata={onLoaded}
          onTimeUpdate={onTimeUpdate}
          onSeeked={onTimeUpdate}
          onError={() => {
            setLoading(false);
            if (preview) setError(t("recording.replay.previewError"));
          }}
        />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/40">
            <Loader2 className="size-6 animate-spin text-white" />
          </div>
        )}
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}

      {/* 时间轴：每段是一次游戏会话；点一下跳到那里 */}
      <div
        className="relative h-7 cursor-pointer overflow-hidden rounded-md bg-muted/60"
        onClick={onTimelineClick}
      >
        {ring.sessions.map(s => (
          <div
            key={s.id}
            title={`${formatClock(s.startMs)} – ${formatClock(s.endMs)}`}
            className={cn(
              "absolute inset-y-0 rounded-sm",
              s.hasInit ? "bg-primary/35" : "bg-muted-foreground/25"
            )}
            style={{
              left: pct(s.startMs),
              width: `${Math.max(0.3, ((s.endMs - s.startMs) / span) * 100)}%`
            }}
          />
        ))}
        <div
          className="absolute inset-y-0 border-x-2 border-primary bg-primary/20"
          style={{
            left: pct(range[0]),
            width: `${((range[1] - range[0]) / span) * 100}%`
          }}
        />
        {playheadMs != null && (
          <div
            className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground"
            style={{ left: pct(playheadMs) }}
          />
        )}
      </div>
      <Slider
        min={0}
        max={Math.ceil(span / 1000)}
        step={1}
        value={[
          Math.round((range[0] - ring.startMs) / 1000),
          Math.round((range[1] - ring.startMs) / 1000)
        ]}
        onValueChange={onSlider}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!canMark}
          onClick={() =>
            playheadMs != null &&
            onRangeChange([Math.min(playheadMs, range[1] - 1000), range[1]])
          }
        >
          <ArrowLeftToLine className="size-4" />
          {t("recording.replay.markStart")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canMark}
          onClick={() =>
            playheadMs != null &&
            onRangeChange([range[0], Math.max(playheadMs, range[0] + 1000)])
          }
        >
          <ArrowRightToLine className="size-4" />
          {t("recording.replay.markEnd")}
        </Button>
        <Button size="sm" variant="ghost" onClick={playSelection}>
          <Play className="size-4" />
          {t("recording.replay.playSelection")}
        </Button>
        {running && preview && (
          <IconAction
            label={t("recording.replay.reloadPreview")}
            onClick={reload}
          >
            <RefreshCw />
          </IconAction>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {playheadMs != null && (
            <span className="mr-3">
              {t("recording.replay.playhead")} {formatClock(playheadMs)}
            </span>
          )}
          {formatClock(range[0])} → {formatClock(range[1])}
          <span className="ml-1.5 text-foreground">
            ({formatDuration(range[1] - range[0])})
          </span>
        </span>
      </div>
    </div>
  );
}
