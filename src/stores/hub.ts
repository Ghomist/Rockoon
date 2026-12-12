import { create } from "zustand";

import { startBundleImport } from "@/services/bundleImport";
import { hubUrl } from "@/services/hub";
import { hubApi } from "@/services/hubApi";
import { installFromHubUrl } from "@/services/hubInstall";

/**
 * 内置「资源站」页面的状态。
 *
 * 放在 store 里而不是组件里：切页会重新挂载页面，筛选条件、已加载的列表和正在看的详情
 * 都要留着，装完一个资源去别的页面看一眼再回来能接着逛。只存内存。
 */

/** 列表上方的分类；`bundle` 是地图合集，走另一个接口 */
export type HubTab = "all" | HubCategory | "bundle";

/** 正在看的详情。依赖、合集里的地图可以一层层点进去，所以是个栈 */
export type HubDetail = { type: "package" | "bundle"; id: number };

interface HubState {
  tab: HubTab;
  query: string;
  /** 空串 = 不按标签筛 */
  tag: string;
  sort: HubSort;

  packages: HubPackage[];
  bundles: HubBundle[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  error: string;

  stack: HubDetail[];
  /** 正在安装的资源 / 合集，键见 `installKey` */
  installing: Record<string, true>;

  /** 改筛选条件并重新加载 */
  setFilter: (
    patch: Partial<Pick<HubState, "tab" | "query" | "tag" | "sort">>
  ) => void;
  load: () => Promise<void>;
  loadMore: () => Promise<void>;
  open: (detail: HubDetail) => void;
  back: () => void;
  installPackage: (
    pkg: { id: number; name?: string | null },
    version?: number
  ) => Promise<void>;
  installBundle: (bundle: { id: number; name: string }) => Promise<void>;
}

export const installKey = (detail: HubDetail) => `${detail.type}:${detail.id}`;

/** 请求序号：筛选切得快时，晚到的旧结果不能盖掉新的 */
let loadSeq = 0;

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 翻页期间有新上传时，后一页会和前一页重一条 */
function appendUnique<T extends { id: number }>(list: T[], next: T[]): T[] {
  const seen = new Set(list.map(item => item.id));
  return [...list, ...next.filter(item => !seen.has(item.id))];
}

export const useHubStore = create<HubState>((set, get) => {
  /** 取一页接到现有列表后面；返回 null = 等结果时条件变了，作废 */
  const fetchPage = async (seq: number): Promise<Partial<HubState> | null> => {
    const { tab, query, tag, sort, packages, bundles } = get();
    const q = query.trim();
    if (tab === "bundle") {
      const page = await hubApi.bundles({ q, skip: bundles.length });
      if (seq !== loadSeq) return null;
      const next = appendUnique(bundles, page.items);
      // 一页全是重复的：当作到底了，不然会一直要下一页
      const ended = next.length === bundles.length;
      return { bundles: next, total: ended ? next.length : page.total };
    }
    const page = await hubApi.packages({
      category: tab === "all" ? undefined : tab,
      q,
      tag,
      sort,
      skip: packages.length
    });
    if (seq !== loadSeq) return null;
    const next = appendUnique(packages, page.items);
    const ended = next.length === packages.length;
    return { packages: next, total: ended ? next.length : page.total };
  };

  const run = async (flag: "loading" | "loadingMore") => {
    const seq = ++loadSeq;
    set({ loading: false, loadingMore: false, error: "", [flag]: true });
    try {
      const patch = await fetchPage(seq);
      if (patch) set(patch);
    } catch (e) {
      if (seq === loadSeq) set({ error: reasonOf(e) });
    } finally {
      if (seq === loadSeq) set({ [flag]: false });
    }
  };

  const whileInstalling = async (key: string, job: () => Promise<void>) => {
    if (get().installing[key]) return;
    set(s => ({ installing: { ...s.installing, [key]: true } }));
    try {
      await job();
    } finally {
      set(s => {
        const { [key]: _done, ...rest } = s.installing;
        return { installing: rest };
      });
    }
  };

  return {
    tab: "all",
    query: "",
    tag: "",
    sort: "newest",
    packages: [],
    bundles: [],
    total: 0,
    loading: false,
    loadingMore: false,
    error: "",
    stack: [],
    installing: {},

    setFilter: patch => {
      // 标签按类别分，换类别就清掉
      set({ ...(patch.tab ? { tag: "" } : {}), ...patch });
      void get().load();
    },

    load: () => {
      set({ packages: [], bundles: [], total: 0 });
      return run("loading");
    },

    loadMore: async () => {
      const { loading, loadingMore, packages, bundles, tab, total } = get();
      const count = tab === "bundle" ? bundles.length : packages.length;
      if (loading || loadingMore || count >= total) return;
      await run("loadingMore");
    },

    open: detail => set(s => ({ stack: [...s.stack, detail] })),
    back: () => set(s => ({ stack: s.stack.slice(0, -1) })),

    installPackage: (pkg, version) =>
      whileInstalling(installKey({ type: "package", id: pkg.id }), () =>
        installFromHubUrl(
          hubUrl(
            version
              ? `/packages/${pkg.id}/versions/${version}/download`
              : `/packages/${pkg.id}/download`
          ),
          pkg.name ?? undefined
        )
      ),

    installBundle: bundle =>
      whileInstalling(installKey({ type: "bundle", id: bundle.id }), () =>
        startBundleImport(bundle.id, bundle.name)
      )
  };
});
