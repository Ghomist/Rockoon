import { hubFetch, hubUrl, rebaseHubUrl } from "@/services/hub";

/**
 * 深链「一键安装」的安装队列。
 *
 * 下载站的资源可以带「依赖」（站内其它资源的 id，常见是地图依赖某个模组）。
 * 之前只装了深链里那一个资源，依赖要用户自己再去装一遍 —— 这里把主资源与依赖
 * 展开成一条队列：依赖在前、主资源在后，安装时按顺序走同一条 BRP 导入流水线。
 */

export type ImportTask = {
  url: string;
  /** 资源名，用于进度提示 */
  name: string;
  /** true = 这是被依赖的资源，不是用户点的那一个 */
  isDependency: boolean;
  /** 资源类别（取自下载站）；sky 包的文件名里有占位符，装前要先问装到哪一关 */
  category?: string;
};

/** 依赖链最多跟这么深，防止脏数据成环 */
const MAX_DEPTH = 5;

type PackageInfo = { name: string; dependencies: string[]; category?: string };

/** 从下载站地址里取资源 id：/packages/137/download */
export function packageIdFromUrl(url: string): number | null {
  const match = /\/packages\/(\d+)(?:\/|$)/.exec(url);
  return match ? Number(match[1]) : null;
}

async function fetchPackageInfo(id: number): Promise<PackageInfo | null> {
  try {
    const res = await hubFetch(`/packages/${id}`);
    const data = (await res.json()) as {
      name?: unknown;
      dependencies?: unknown;
      category?: unknown;
    };
    const dependencies = Array.isArray(data.dependencies)
      ? data.dependencies.map(String).filter(d => /^\d+$/.test(d))
      : [];
    return {
      name: String(data.name ?? ""),
      dependencies,
      category: typeof data.category === "string" ? data.category : undefined
    };
  } catch (err) {
    // 站点打不开、被 CSP 挡、资源已下架等：当作没有依赖，不要挡住安装。
    // （注意：CSP 拦 fetch 只在 webview 控制台报错，这里必须自己出声）
    console.warn(`[import] 读取资源 ${id} 的依赖失败，只装主资源：`, err);
    return null;
  }
}

/**
 * 展开成安装队列（深度优先，依赖先装）。
 * 拿不到资源信息时退化成「只装深链里那一个」，行为与以前一致。
 */
export async function buildImportQueue(mainUrl: string): Promise<ImportTask[]> {
  const mainId = packageIdFromUrl(mainUrl);
  if (mainId === null) {
    return [{ url: rebaseHubUrl(mainUrl), name: "", isDependency: false }];
  }

  // 地址可能指定了历史版本（/packages/{id}/versions/{n}/download），主资源要装那一版
  const version = /\/versions\/(\d+)\/download/.exec(mainUrl)?.[1];
  const tasks = await buildQueueForPackages([mainId]);
  if (version) {
    const main = tasks.find(task => !task.isDependency);
    if (main)
      main.url = hubUrl(`/packages/${mainId}/versions/${version}/download`);
  }
  return tasks.length
    ? tasks
    : [{ url: rebaseHubUrl(mainUrl), name: "", isDependency: false }];
}

/**
 * 把一组资源（合集里的地图）展开成一条安装队列：每个资源的依赖排在它前面，
 * 多个资源共用的依赖只装一次。`mainIds` 里的资源本身 `isDependency = false`
 * （即使它恰好也是别的资源的依赖）。拿不到信息的资源直接跳过。
 */
export async function buildQueueForPackages(
  mainIds: number[]
): Promise<(ImportTask & { packageId: number })[]> {
  const tasks: (ImportTask & { packageId: number })[] = [];
  const seen = new Set<number>();
  const mains = new Set(mainIds);

  const visit = async (id: number, depth: number): Promise<void> => {
    if (seen.has(id) || depth > MAX_DEPTH) return;
    seen.add(id);
    const info = await fetchPackageInfo(id);
    if (!info) return;
    for (const dep of info.dependencies) {
      await visit(Number(dep), depth + 1);
    }
    tasks.push({
      url: hubUrl(`/packages/${id}/download`),
      name: info.name,
      isDependency: !mains.has(id),
      category: info.category,
      packageId: id
    });
  };

  for (const id of mainIds) await visit(id, 0);
  return tasks;
}
