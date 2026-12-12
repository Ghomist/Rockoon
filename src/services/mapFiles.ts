import backend from "@/backend";
import { join } from "@/platform/path";

/** 地图文件扩展名（含 .disable 的由 backend.list 一并列出） */
export const MAP_EXTS = ["cmo", "nmo"];

export interface MapEntry {
  name: string;
  /** 所在文件夹的绝对路径 */
  dir: string;
  /** 相对起点文件夹的子路径（"/" 分隔，起点本身为 ""） */
  rel: string;
  isDir: boolean;
  size?: number;
}

/**
 * 递归列出 `root` 之下的文件夹，以及各子文件夹里的地图（root 这一层的文件不在内，
 * 调用方本来就有）。
 * 读不了的子文件夹跳过；`limit` 防止误把整盘当地图目录时卡死。
 */
export async function walkMaps(
  root: string,
  limit = 20000
): Promise<MapEntry[]> {
  const out: MapEntry[] = [];
  const visit = async (dir: string, rel: string) => {
    if (out.length >= limit) return;
    let dirs: string[] = [];
    try {
      dirs = await backend.listDirs(dir);
    } catch {
      return;
    }
    for (const abs of dirs) {
      const name = abs.split(/[\\/]/).pop()!;
      const childRel = rel ? `${rel}/${name}` : name;
      out.push({ name, dir, rel, isDir: true });
      try {
        for (const f of await backend.list(abs, MAP_EXTS))
          out.push({
            name: f.name,
            dir: abs,
            rel: childRel,
            isDir: false,
            size: f.size
          });
      } catch {
        // 读不了就跳过这个文件夹
      }
      await visit(abs, childRel);
    }
  };
  await visit(root, "");
  return out;
}

/** 地图总数：根目录 + 所有子文件夹（首页统计用） */
export async function countMaps(mapsRoot: string): Promise<number> {
  let n = 0;
  try {
    n += (await backend.list(mapsRoot, MAP_EXTS)).length;
  } catch {
    return 0;
  }
  n += (await walkMaps(mapsRoot)).filter(e => !e.isDir).length;
  return n;
}

export const mapsRootOf = (instancePath: string) =>
  join(instancePath, "ModLoader", "Maps");
