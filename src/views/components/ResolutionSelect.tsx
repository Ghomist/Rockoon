import { useEffect, useMemo, useState } from "react";

import backend from "@/backend";
import { useT } from "@/i18n";
import {
  COMMON_RESOLUTIONS,
  aspectLabel,
  isClassicRatio,
  isHighResolution,
  resolutionKey,
  type Resolution
} from "@/utils/resolution";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";

/** 系统分辨率只枚举一次（换页回来不用再问后端） */
let systemModes: Promise<Resolution[]> | null = null;
const loadSystemModes = () =>
  (systemModes ??= backend
    .displayResolutions()
    .then(list => (list.length ? list : COMMON_RESOLUTIONS))
    .catch(e => {
      console.warn("Enumerating display modes failed:", e);
      return COMMON_RESOLUTIONS;
    }));

/**
 * 游戏分辨率下拉：列出系统支持的分辨率，每项标出比例。
 * 原版只支持 4:3、最高 1600×1200，所以默认只列这些；Player.ini 里开了「去除高宽限制」
 * （UnlockWidescreen）才列其它比例，开了「允许高分辨率」（UnlockHighResolution）才列更大的。
 * 当前值不在列表里（被过滤掉、或手改过 Player.ini）时也照样显示，标「当前」。
 */
export default function ResolutionSelect({
  value,
  unlockWidescreen,
  unlockHighResolution,
  onChange
}: {
  value: Resolution;
  unlockWidescreen: boolean;
  unlockHighResolution: boolean;
  onChange: (value: Resolution) => void;
}) {
  const t = useT();
  const [modes, setModes] = useState<Resolution[]>([]);

  useEffect(() => {
    let cancelled = false;
    void loadSystemModes().then(list => !cancelled && setModes(list));
    return () => {
      cancelled = true;
    };
  }, []);

  const hasValue =
    Number.isFinite(value.width) && Number.isFinite(value.height);
  const options = useMemo((): (Resolution & { current: boolean })[] => {
    const shown = modes.filter(
      r =>
        (unlockWidescreen || isClassicRatio(r)) &&
        (unlockHighResolution || !isHighResolution(r))
    );
    // 当前值不在列表里也要能看到（否则下拉框显示成空的）
    if (hasValue && !shown.some(r => resolutionKey(r) === resolutionKey(value)))
      return [
        { ...value, current: true },
        ...shown.map(r => ({ ...r, current: false }))
      ];
    return shown.map(r => ({ ...r, current: false }));
  }, [modes, unlockWidescreen, unlockHighResolution, hasValue, value]);

  const hint = [
    !unlockWidescreen && t("gameConfig.graphics.resolution.onlyClassic"),
    !unlockHighResolution && t("gameConfig.graphics.resolution.onlyLow")
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-1.5">
      <Select
        value={hasValue ? resolutionKey(value) : undefined}
        onValueChange={key => {
          const picked = options.find(r => resolutionKey(r) === key);
          if (picked) onChange({ width: picked.width, height: picked.height });
        }}
      >
        <SelectTrigger className="w-full md:w-[240px]">
          <SelectValue placeholder={t("gameConfig.graphics.resolution.pick")} />
        </SelectTrigger>
        <SelectContent>
          {options.map(r => (
            <SelectItem key={resolutionKey(r)} value={resolutionKey(r)}>
              <span className="tabular-nums">
                {r.width} × {r.height}
              </span>
              <span className="text-xs text-muted-foreground">
                {aspectLabel(r)}
                {r.current &&
                  ` · ${t("gameConfig.graphics.resolution.current")}`}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("gameConfig.graphics.resolution.hint", {
            limits: hint.join(t("gameConfig.graphics.resolution.separator"))
          })}
        </p>
      )}
    </div>
  );
}
