import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { message } from "@/utils/ui/feedback";
import { getKeyByPhysicCode, keySchema } from "./key";

/** 组合键位：1 = Ctrl，2 = Shift，4 = Alt（与 RockoonIO 的 ToggleModifiers 一致） */
export const MOD_CTRL = 1;
export const MOD_SHIFT = 2;
export const MOD_ALT = 4;

/** CKKEYBOARD 扫描码 → 修饰键位（左右两个键算同一个） */
const CK_MODIFIER_BITS: Record<number, number> = {
  0x1d: MOD_CTRL,
  0x9d: MOD_CTRL,
  0x2a: MOD_SHIFT,
  0x36: MOD_SHIFT,
  0x38: MOD_ALT,
  0xb8: MOD_ALT
};

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight"
]);

/** 组合键显示用：["Ctrl", "Shift", "F9"] */
export const comboParts = (modifiers: number, keyName: string) => [
  ...(modifiers & MOD_CTRL ? ["Ctrl"] : []),
  ...(modifiers & MOD_SHIFT ? ["Shift"] : []),
  ...(modifiers & MOD_ALT ? ["Alt"] : []),
  keyName
];

interface Props {
  t: (key: string) => string;
  value: number;
  onChange: (v: number) => void;
  /** 键盘布局；默认是游戏选项（Database.tdb）的按键表 */
  layout?: KeySchema[][];
  /** `KeyboardEvent.code` → 按键值，和 layout 配套 */
  keyFromCode?: (code: string) => number | undefined;
  /**
   * 组合键模式（只用于 CKKEYBOARD 布局）：点 Ctrl / Shift / Alt 是切换修饰键，点别的键才确定；
   * 实体键盘直接按组合键也行。确定时调 onChange(主键) 和 onModifiersChange(修饰键)。
   */
  modifiers?: number;
  onModifiersChange?: (modifiers: number) => void;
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
  keyFromCode = getKeyByPhysicCode,
  modifiers,
  onModifiersChange
}: Props) {
  const focusRef = useRef<HTMLDivElement>(null);
  const combo = onModifiersChange !== undefined;
  const [mods, setMods] = useState(modifiers ?? 0);

  useEffect(() => {
    focusRef.current?.focus();
  }, []);

  const confirm = (key: number, nextMods: number) => {
    if (combo) onModifiersChange(nextMods);
    onChange(key);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (combo) {
      e.preventDefault();
      // 只按了修饰键：等主键
      if (MODIFIER_CODES.has(e.code)) return;
    }
    const key = keyFromCode(e.code);
    if (key === undefined) {
      message.warning(t("common.key.unavailableKey"));
      return;
    }
    const pressed =
      (e.ctrlKey ? MOD_CTRL : 0) |
      (e.shiftKey ? MOD_SHIFT : 0) |
      (e.altKey ? MOD_ALT : 0);
    confirm(key, pressed);
  };

  const onClickKey = (id: number) => {
    const bit = combo ? CK_MODIFIER_BITS[id] : undefined;
    if (bit) {
      setMods(m => m ^ bit);
      return;
    }
    confirm(id, mods);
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
        {t(combo ? "common.key.comboTip" : "common.key.changeKeyTip")}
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
                      : combo && mods & (CK_MODIFIER_BITS[k.id] ?? 0)
                        ? "border-primary/60 bg-primary/15 text-primary"
                        : "bg-background hover:bg-accent hover:text-accent-foreground",
                    k.disabled && "pointer-events-none opacity-50"
                  )}
                  style={{ width: keyWidth(k.width ?? 1) }}
                  disabled={k.disabled}
                  onClick={() => onClickKey(k.id)}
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
