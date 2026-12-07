import { useId, type CSSProperties } from "react";
import { cn } from "@/lib/utils";

/*
 * 和 Ballance 有关的几种背景。颜色都取 var(--primary)，跟着主题色走；
 * 透明度压得很低，只当氛围，不抢内容。动画都很慢，且尊重「减少动态效果」。
 */

/** 天空：几团很淡的主色光晕缓慢漂移（关卡里的天空盒）
 * 用纯 radial-gradient 代替超大半径 filter: blur(120px)，视觉一致且无滚动/动画卡顿。 */
export function AuroraBackground() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden contain-strict">
      <div
        className="bg-drift-a absolute -top-[30%] -left-[15%] size-[78vmax] rounded-full opacity-[0.14] will-change-transform dark:opacity-[0.16]"
        style={{
          background:
            "radial-gradient(circle, var(--primary) 0%, transparent 68%)"
        }}
      />
      <div
        className="bg-drift-b absolute -right-[20%] -bottom-[35%] size-[72vmax] rounded-full opacity-[0.12] will-change-transform dark:opacity-[0.13]"
        style={{
          background:
            "radial-gradient(circle, oklch(from var(--primary) l c calc(h + 55)) 0%, transparent 68%)"
        }}
      />
      <div
        className="bg-drift-c absolute top-[28%] left-[38%] size-[42vmax] rounded-full opacity-[0.09] will-change-transform dark:opacity-[0.10]"
        style={{
          background:
            "radial-gradient(circle, oklch(from var(--primary) l c calc(h - 40)) 0%, transparent 68%)"
        }}
      />
    </div>
  );
}

/** 路块：等距视角的方块阵列（启动器 logo 里那个箱子），静止不动 */
export function IsometricBackground() {
  const id = useId().replace(/:/g, "");
  const a = 34; // 菱形边长（放大一点避免太密显花）
  const W = a * Math.sqrt(3);
  const H = 3 * a;

  const cube = (cx: number, cy: number) => {
    const top = `${cx},${cy - a}`;
    const ur = `${cx + W / 2},${cy - a / 2}`;
    const lr = `${cx + W / 2},${cy + a / 2}`;
    const bottom = `${cx},${cy + a}`;
    const ll = `${cx - W / 2},${cy + a / 2}`;
    const ul = `${cx - W / 2},${cy - a / 2}`;
    const c = `${cx},${cy}`;
    return (
      <g key={`${cx}-${cy}`}>
        {/* 顶面最亮，左侧面次之，右侧面留空 —— 有一点立体感 */}
        <polygon
          points={`${top} ${ur} ${c} ${ul}`}
          className="fill-primary/[0.025] dark:fill-primary/[0.03]"
        />
        <polygon
          points={`${ul} ${c} ${bottom} ${ll}`}
          className="fill-primary/[0.01] dark:fill-primary/[0.015]"
        />
        <polygon
          points={`${top} ${ur} ${lr} ${bottom} ${ll} ${ul}`}
          fill="none"
        />
        <polyline points={`${ul} ${c} ${ur}`} fill="none" />
        <line x1={cx} y1={cy} x2={cx} y2={cy + a} />
      </g>
    );
  };

  return (
    <svg
      className="absolute inset-0 size-full stroke-primary/[0.055] will-change-transform [mask-image:radial-gradient(ellipse_75%_70%_at_50%_45%,black,transparent)] [transform:translateZ(0)] dark:stroke-primary/[0.06]"
      strokeWidth={1}
    >
      <defs>
        <pattern id={id} width={W} height={H} patternUnits="userSpaceOnUse">
          {cube(W / 2, a)}
          {cube(0, 2.5 * a)}
          {cube(W, 2.5 * a)}
          {cube(0, -0.5 * a)}
          {cube(W, -0.5 * a)}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} stroke="none" />
    </svg>
  );
}

/** 三球：纸球、木球、石球三颗大球的线稿，各自极慢地浮动、自转 */
export function BallsBackground() {
  return (
    <div className="absolute inset-0 overflow-hidden">
      <BallSketch
        kind="wood"
        className="bg-float left-[6%] bottom-[8%] size-60"
        style={{ animationDuration: "46s" }}
      />
      <BallSketch
        kind="stone"
        className="bg-float -top-[6%] right-[4%] size-80"
        style={{ animationDuration: "58s", animationDelay: "-20s" }}
      />
      <BallSketch
        kind="paper"
        className="bg-float right-[22%] -bottom-[6%] size-44"
        style={{ animationDuration: "40s", animationDelay: "-8s" }}
      />
    </div>
  );
}

function BallSketch({
  kind,
  className,
  style
}: {
  kind: "wood" | "stone" | "paper";
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="-100 -100 200 200"
      className={cn(
        "absolute fill-none stroke-primary/[0.14] dark:stroke-primary/[0.16]",
        className
      )}
      style={style}
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle r={96} className="fill-primary/[0.03]" />
      {kind === "wood" && (
        <>
          <path d="M -40 -87 Q 30 0 -40 87" />
          <path d="M 5 -96 Q 75 0 5 96" />
          <path d="M -78 -56 Q -22 0 -78 56" />
          <path d="M 48 -84 Q 98 0 48 84" opacity={0.6} />
        </>
      )}
      {kind === "stone" && (
        <>
          {/* 石球：斑驳的坑点 + 两道浅浅的裂纹 */}
          <circle cx={-34} cy={-42} r={7} />
          <circle cx={30} cy={-18} r={4} />
          <circle cx={-10} cy={22} r={5.5} />
          <circle cx={46} cy={44} r={8} />
          <circle cx={-52} cy={36} r={3.5} />
          <circle cx={12} cy={-66} r={3} />
          <path d="M -78 -10 Q -52 -22 -38 2 T -6 -6" />
          <path d="M 8 56 Q 22 70 44 72" />
          <path d="M -88 30 Q -70 70 -30 88" opacity={0.6} />
        </>
      )}
      {kind === "paper" && (
        <>
          {/* 纸球：揉皱的折痕 */}
          <path d="M -86 -32 L -38 -20 L -12 -62 L 30 -38 L 68 -62" />
          <path d="M -38 -20 L -22 24 L -74 48" />
          <path d="M -22 24 L 26 14 L 30 -38" />
          <path d="M 26 14 L 62 42 L 90 18" />
          <path d="M 26 14 L 8 58 L -14 92" />
          <path d="M 62 42 L 44 82" opacity={0.7} />
          <path d="M -12 -62 L -30 -94" opacity={0.7} />
        </>
      )}
    </svg>
  );
}
