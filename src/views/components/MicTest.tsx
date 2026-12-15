import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import backend from "@/backend";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** 峰值（0..1）→ 电平条长度：按 dB 算，-60 dB 以下为空 */
const meterPercent = (peak: number) => {
  if (peak <= 0) return 0;
  const db = 20 * Math.log10(peak);
  return Math.min(100, Math.max(0, ((db + 60) / 60) * 100));
};

/** 低于这个峰值（约 -40 dB）算没声音 */
const SILENT_PEAK = 0.01;

/**
 * 麦克风检测：打开选中的设备读电平（Go 侧 WASAPI 电平表），按麦克风音量缩放后显示。
 * 测几秒都没声音就提示检查设备，免得录完才发现没录上。
 */
export default function MicTest({
  deviceId,
  volume,
  disabled
}: {
  deviceId: string;
  volume: number;
  disabled?: boolean;
}) {
  const t = useT();
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState("");
  const [heard, setHeard] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(0);

  const stop = () => {
    setTesting(false);
    setLevel(0);
    void backend.recording.micTestStop();
  };

  // 换设备 / 离开页面时停掉
  useEffect(() => stop, [deviceId]);

  useEffect(() => {
    if (!testing) return;
    const timer = setInterval(() => {
      backend.recording
        .micLevel()
        .then(peak => {
          const scaled = peak * volume;
          setLevel(scaled);
          if (scaled >= SILENT_PEAK) setHeard(true);
          setElapsed(Date.now() - started.current);
        })
        .catch(e => {
          setError(e instanceof Error ? e.message : String(e));
          stop();
        });
    }, 80);
    return () => clearInterval(timer);
  }, [testing, volume]);

  const start = async () => {
    setError("");
    setHeard(false);
    setElapsed(0);
    try {
      await backend.recording.micTestStart(deviceId);
      started.current = Date.now();
      setTesting(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const status = !testing
    ? ""
    : heard
      ? t("recording.audio.micHeard")
      : elapsed > 3000
        ? t("recording.audio.micSilent")
        : t("recording.audio.micListening");

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant={testing ? "secondary" : "outline"}
          disabled={disabled}
          onClick={() => (testing ? stop() : void start())}
        >
          {testing ? (
            <Square className="size-3.5" />
          ) : (
            <Mic className="size-4" />
          )}
          {testing
            ? t("recording.audio.micTestStop")
            : t("recording.audio.micTest")}
        </Button>
        <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "absolute inset-y-0 left-0 rounded-full transition-[width] duration-75",
              level >= 0.9 ? "bg-destructive" : "bg-primary"
            )}
            style={{ width: `${meterPercent(level)}%` }}
          />
        </div>
      </div>
      {(status || error) && (
        <p
          className={cn(
            "text-xs",
            error || (testing && !heard && elapsed > 3000)
              ? "text-destructive"
              : "text-muted-foreground"
          )}
        >
          {error || status}
        </p>
      )}
    </div>
  );
}
