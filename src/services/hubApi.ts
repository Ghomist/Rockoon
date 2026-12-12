import { hubFetch, hubUrl } from "@/services/hub";

/**
 * 资源站的只读接口（浏览用）。安装走 `services/hubInstall.ts`。
 *
 * 都是匿名请求：上传、评论、审核需要论坛登录，那些仍在网页上完成。
 */

export const HUB_PAGE_SIZE = 24;

async function getJson<T>(path: string): Promise<T> {
  return (await (await hubFetch(path)).json()) as T;
}

function query(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") sp.set(key, String(value));
  }
  return sp.toString();
}

export const hubApi = {
  packages: (params: {
    category?: HubCategory;
    q?: string;
    tag?: string;
    sort?: HubSort;
    skip?: number;
  }) =>
    getJson<HubPage<HubPackage>>(
      `/packages?${query({ ...params, limit: HUB_PAGE_SIZE })}`
    ),
  package: (id: number) => getJson<HubPackage>(`/packages/${id}`),
  versions: async (id: number) =>
    (await getJson<HubPage<HubVersion>>(`/packages/${id}/versions`)).items,
  /** 依赖 id → 名称；看不到的资源不会出现在结果里 */
  resolve: async (ids: string[]) =>
    (
      await getJson<{ items: HubDependency[] }>(
        `/packages/resolve?${query({ ids: ids.join(",") })}`
      )
    ).items,
  comments: (id: number) =>
    getJson<HubPage<HubComment>>(`/packages/${id}/comments`),
  tags: () => getJson<HubTag[]>("/tags"),
  bundles: (params: { q?: string; skip?: number }) =>
    getJson<HubPage<HubBundle>>(
      `/bundles?${query({ ...params, limit: HUB_PAGE_SIZE })}`
    ),
  bundle: (id: number) => getJson<HubBundleDetail>(`/bundles/${id}`)
};

/** 资源站图片的完整地址（接口给的是 `/files/…` 相对路径） */
export const hubImageUrl = (path: string) =>
  path.startsWith("/") ? hubUrl(path) : path;

/** 预览图缩略图。原图常有 1~2 MB，列表里不能直接用；资源站支持 400 / 640 / 1280 / 1920 */
export function hubThumbUrl(path: string, width: 400 | 640 | 1280): string {
  const name = /^\/files\/([^/?#]+)$/.exec(path)?.[1];
  return name ? hubUrl(`/thumbs/${name}?w=${width}`) : hubImageUrl(path);
}

export const hubAuthorName = (author: HubAuthor) =>
  author.nickname || author.display.replace(/^@/, "");
