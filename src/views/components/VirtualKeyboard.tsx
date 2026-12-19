import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { message } from "@/utils/ui/feedback";
import { getKeyByPhysicCode, keySchema } from "./key";

interface Props {
  t: (key: string) => string;
  value: number;
  onChange: (v: number) => void;
  /** 键盘布局；默认是游戏选项（Database.tdb）的按键表 */
  layout?: KeySchema[][];
  /** `KeyboardEvent.code` → 按键值，和 layout 配套 */
  keyFromCode?: (code: string) => number | undefined;
}

/** 键帽尺寸：1 个单位宽 34px，键与键之间 3px */
const UNIT = 34;
const GAP = 3;
const keyWidth = (w: number) => w * UNIT + (w - 1) * GAP;

export default function VirtualKeyboard({
  t,
  value,
  onChange,
  layout = keySchema,
  keyFromCode = getKeyByPhysicCode
}: Props) {
  const focusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    focusRef.current?.focus();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const key = keyFromCode(e.code);
    if (key !== undefined) onChange(key);
    else message.warning(t("common.key.unavailableKey"));
  };

  return (
    <>
      <div
        ref={focusRef}
        tabIndex={0}
        className="outline-none"
        onBlur={() => focusRef.current?.focus()}
        onKeyDown={onKeyDown}
      />
      <p className="text-sm text-muted-foreground">
        {t("common.key.changeKeyTip")}
      </p>
      {/* 横向滚动只作兜底，滚动条藏起来（弹窗里不出现横向滚动条） */}
      <div
        className="flex w-full flex-col items-start overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ gap: GAP }}
      >
        {layout.map((line, i) => (
          <div key={i} className="flex items-center" style={{ gap: GAP }}>
            {line.map((k, j) =>
              k.spacer ? (
                <div
                  key={`s${j}`}
                  className="shrink-0"
                  // spacer 本身两侧各有一个 gap，宽度扣掉一个，保证各行键位对齐
                  style={{ width: (k.width ?? 1) * (UNIT + GAP) - GAP }}
                />
              ) : (
                <button
                  key={k.id + k.name}
                  type="button"
                  title={k.name}
                  className={cn(
                    "inline-flex h-9 shrink-0 items-center justify-center overflow-hidden rounded-md border px-1 whitespace-nowrap shadow-xs transition-colors",
                    (k.display ?? k.name).length > 3 ? "text-xs" : "text-sm",
                    value === k.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-background hover:bg-accent hover:text-accent-foreground",
                    k.disabled && "pointer-events-none opacity-50"
                  )}
                  style={{ width: keyWidth(k.width ?? 1) }}
                  disabled={k.disabled}
                  onClick={() => onChange(k.id)}
                >
                  {k.display ?? k.name}
                </button>
              )
            )}
          </div>
        ))}
      </div>
    </>
  );
}
