/** 资源站接口的返回（字段名保持后端原样的 snake_case，见资源站 web/src/types.ts）。 */

type HubCategory =
  | "map"
  | "mod"
  | "sky"
  | "texture"
  | "sound"
  | "tas"
  | "tool"
  | "x-patch";

type HubSort = "newest" | "oldest" | "name";

type HubAuthor = {
  name: string;
  display: string;
  profile_url: string;
  nickname?: string;
  avatar_url?: string;
};

type HubPackage = {
  id: number;
  name?: string | null;
  category: HubCategory;
  authors: HubAuthor[];
  description?: string | null;
  /** 站内资源 id（字符串） */
  dependencies: string[];
  tags: string[];
  /** 相对路径（`/files/…`），第一张是封面 */
  preview_images: string[];
  file_size: number;
  download_count: number;
  featured: boolean;
  /** mod 包里带了哪种产物：bmod / bmodp */
  mod_formats: string[];
  /** 非空 = 资源站从上游同步的补丁，不是 BRP 包，走补丁页 / 制图工具页安装 */
  source_key: string;
  /** 东八区的日期（YYYY-MM-DD），按字面显示，不要做时区换算 */
  created_at: string;
  updated_at: string;
};

/** `version` 是文件序号，下载用它 */
type HubVersion = {
  version: number;
  file_size: number;
  note: string | null;
  created_at: string | null;
  is_current: boolean;
};

type HubDependency = { id: number; name: string | null; category: HubCategory };

type HubTag = { id: number; name: string; category: string };

type HubComment = {
  id: number;
  author: HubAuthor;
  /** Markdown 原文 */
  content: string;
  /** 时刻（带时区的 ISO） */
  created_at: string;
};

type HubBundle = {
  id: number;
  name: string;
  description: string;
  owner: HubAuthor;
  item_count: number;
  total_size: number;
  /** 前几张地图的封面，最多 4 张 */
  covers: string[];
  download_count: number;
  created_at: string;
  updated_at: string;
};

type HubBundleDetail = HubBundle & {
  /** 安装时在 ModLoader/Maps 下建的文件夹名 */
  folder: string;
  items: HubPackage[];
  hidden_count: number;
  /** 地图依赖的、不在合集里的资源 */
  dependencies: HubDependency[];
};

type HubPage<T> = { total: number; items: T[] };
