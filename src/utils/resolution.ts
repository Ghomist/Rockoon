/** 游戏分辨率相关的纯函数（游戏选项页的分辨率下拉用） */

export type Resolution = { width: number; height: number };

/**
 * 常见比例。显示器的「16:9」往往不是精确值（1366×768 ≈ 1.779），所以按相对误差匹配；
 * 21:9 一族（2560×1080、3440×1440）离 7:3 本身就有 2% 左右，给宽一点的容差。
 */
const KNOWN_RATIOS: { label: string; value: number; tolerance: number }[] = [
  { label: "4:3", value: 4 / 3, tolerance: 0.005 },
  { label: "5:4", value: 5 / 4, tolerance: 0.005 },
  { label: "3:2", value: 3 / 2, tolerance: 0.005 },
  { label: "16:10", value: 16 / 10, tolerance: 0.005 },
  { label: "5:3", value: 5 / 3, tolerance: 0.005 },
  { label: "16:9", value: 16 / 9, tolerance: 0.006 },
  { label: "21:9", value: 21 / 9, tolerance: 0.03 },
  { label: "32:9", value: 32 / 9, tolerance: 0.01 }
];

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** 比例标签：常见比例用通行写法，其余约分 */
export function aspectLabel({ width, height }: Resolution): string {
  const value = width / height;
  const known = KNOWN_RATIOS.find(
    r => Math.abs(value - r.value) / r.value <= r.tolerance
  );
  if (known) return known.label;
  const d = gcd(width, height) || 1;
  return `${width / d}:${height / d}`;
}

/** 原版只支持 4:3（不开「去除高宽限制」时） */
export const isClassicRatio = (r: Resolution) => aspectLabel(r) === "4:3";

/** 原版最高 1600×1200（不开「允许高分辨率」时） */
export const isHighResolution = (r: Resolution) =>
  r.width > 1600 || r.height > 1200;

export const resolutionKey = (r: Resolution) => `${r.width}x${r.height}`;

/** 读不到系统列表时（macOS / 枚举失败）用的常见分辨率 */
export const COMMON_RESOLUTIONS: Resolution[] = [
  [2560, 1440],
  [1920, 1200],
  [1920, 1080],
  [1680, 1050],
  [1600, 1200],
  [1600, 900],
  [1440, 1080],
  [1440, 900],
  [1366, 768],
  [1280, 1024],
  [1280, 960],
  [1280, 800],
  [1280, 720],
  [1152, 864],
  [1024, 768],
  [800, 600],
  [640, 480]
].map(([width, height]) => ({ width, height }));
