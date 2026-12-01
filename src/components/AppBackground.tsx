import { lazy, Suspense, type ComponentType } from "react";
import { usePrefStore } from "@/stores/pref";
import { useWindowActive } from "@/utils/activity";
import { usePrimaryRgb } from "@/utils/theme";

/** 每种背景单独按需加载：只下载选中的那一种（网格背景要带上 motion，别让所有人都付这份体积） */
const named = <K extends string>(
  load: () => Promise<Record<K, ComponentType<any>>>,
  name: K
) => lazy(() => load().then(m => ({ default: m[name] })));

const ballance = () => import("@/components/backgrounds/BallanceBackgrounds");
const Aurora = named(ballance, "AuroraBackground");
const Isometric = named(ballance, "IsometricBackground");
const Balls = named(ballance, "BallsBackground");
const Particles = named(() => import("@/components/ui/particles"), "Particles");
const Meteors = named(() => import("@/components/ui/meteors"), "Meteors");
const Hexagon = named(
  () => import("@/components/ui/hexagon-pattern"),
  "HexagonPattern"
);
const Grid = named(
  () => import("@/components/ui/animated-grid-pattern"),
  "AnimatedGridPattern"
);

/** 靠 JS（canvas 帧循环 / 定时器）驱动的背景：CSS 暂停不了，窗口不在前台时直接卸掉 */
const SCRIPTED = new Set(["particles", "hexagon", "grid"]);

/**
 * 主窗口内容区后面的背景（pref.backgroundType）。
 * 全部用主题色上色；换主题色 / 明暗时跟着变。
 *
 * 窗口不在前台时一律停下（utils/activity.ts）：CSS 动画由 `<html data-idle>` 暂停，
 * JS 驱动的整个卸掉、回到前台再淡入。
 */
export default function AppBackground() {
  const type = usePrefStore(s => s.backgroundType);
  const active = useWindowActive();
  const scripted = SCRIPTED.has(type);

  // 按类型换 key：切背景、刚启动时都慢慢淡进来，而不是一帧冒出来
  return (
    <div
      key={scripted ? `${type}:${active}` : type}
      className="absolute inset-0 animate-in duration-1000 ease-out fade-in-0"
    >
      {(active || !scripted) && (
        <Suspense fallback={null}>
          <Background type={type} />
        </Suspense>
      )}
    </div>
  );
}

function Background({ type }: { type: PreferenceStore["backgroundType"] }) {
  const particleColor = usePrimaryRgb();

  switch (type) {
    case "none":
      return null;
    case "aurora":
      return <Aurora />;
    case "isometric":
      return <Isometric />;
    case "balls":
      return <Balls />;
    case "particles":
      return (
        <Particles
          className="absolute inset-0"
          quantity={120}
          color={particleColor}
          ease={80}
          refresh={false}
        />
      );
    case "meteors":
      return <Meteors number={16} />;
    case "hexagon":
      return (
        <Hexagon
          radius={36}
          gap={6}
          flickerCols={24}
          flickerRows={16}
          flickerDensity={0.08}
          flickerInterval={1200}
          fillColor="var(--primary)"
          fillOpacity={0.07}
          className="inset-y-[-10%] h-[120%] w-full skew-y-6 stroke-primary/[0.09] [mask-image:radial-gradient(900px_circle_at_center,white,transparent)]"
        />
      );
    case "grid":
    default:
      return (
        <Grid
          numSquares={40}
          maxOpacity={0.1}
          duration={3}
          repeatDelay={1}
          className="absolute inset-y-[-30%] h-[160%] w-full skew-y-12 fill-primary/20 stroke-primary/15 text-primary [mask-image:radial-gradient(500px_circle_at_center,white,transparent)]"
        />
      );
  }
}
