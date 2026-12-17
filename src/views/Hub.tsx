import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from "react";
import { Download, RefreshCw, Search, SearchX, Star } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { HUB_PAGE_SIZE, hubApi, hubAuthorName } from "@/services/hubApi";
import { installKey, useHubStore, type HubTab } from "@/stores/hub";
import { formatBytes } from "@/utils/format";
import { resolveIcon } from "@/utils/icon";
import BundleDetail from "./components/hub/BundleDetail";
import { HubError } from "./components/hub/DetailFrame";
import PackageDetail from "./components/hub/PackageDetail";
import { HubCover, InstalledMark } from "./components/hub/shared";
import PageHeader from "./components/PageHeader";
import { EmptyState } from "./components/ResourceRow";
import { IconAction } from "./components/ResourceToolbar";
import { useResourceUpdateCheck } from "./components/ResourceUpdates";

/**
 * 内置的资源站：用资源站的接口浏览社区资源，装进当前实例。
 * 上传、发评论等要登录的操作仍在网页上。状态在 `stores/hub.ts`。
 */

const TABS: HubTab[] = [
  "all",
  "map",
  "bundle",
  "mod",
  "sky",
  "texture",
  "sound",
  "tas",
  "tool",
  "x-patch"
];
const SORTS: HubSort[] = ["newest", "oldest", "name"];
const SEARCH_DEBOUNCE_MS = 350;
/** Select 的选项值不能是空串 */
const ALL_TAGS = "*";

/** 切页会重新挂载，列表滚到哪了记在模块里 */
let listScrollTop = 0;

const GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4 p-5 pt-4";

export default function Hub() {
  // 卡片上的「已安装 / 有新版」靠它
  useResourceUpdateCheck();
  const detail = useHubStore(s => s.stack[s.stack.length - 1]);

  return (
    <div className="relative h-full">
      {/* 看详情时列表只是藏起来，返回时滚动位置还在 */}
      <div className={cn("h-full", detail && "invisible")}>
        <HubList />
      </div>
      {detail && (
        <div key={installKey(detail)} className="route-enter absolute inset-0">
          {detail.type === "package" ? (
            <PackageDetail id={detail.id} />
          ) : (
            <BundleDetail id={detail.id} />
          )}
        </div>
      )}
    </div>
  );
}

function HubList() {
  const t = useT();
  const {
    tab,
    tag,
    sort,
    packages,
    bundles,
    total,
    loading,
    loadingMore,
    error,
    setFilter,
    load,
    loadMore
  } = useHubStore();
  const [keyword, setKeyword] = useState(() => useHubStore.getState().query);
  const [tags, setTags] = useState<HubTag[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const isBundle = tab === "bundle";
  const count = isBundle ? bundles.length : packages.length;
  // 还没到的条目先占好格子（首屏一整页，翻页时按剩余数量）
  const cells = loading
    ? HUB_PAGE_SIZE
    : loadingMore
      ? Math.min(count + HUB_PAGE_SIZE, total)
      : count;
  const tagOptions = tags.filter(item => item.category === tab);

  // 首次绘制之前就进入加载态，不然会先闪一下「没有资源」
  useLayoutEffect(() => {
    const s = useHubStore.getState();
    if (!s.loading && !s.packages.length && !s.bundles.length) void s.load();
  }, []);

  useEffect(() => {
    // 简介的 Markdown 渲染器提前取好，进详情时不会晚一步才撑开
    void import("./components/hub/HubMarkdown");
    hubApi.tags().then(setTags, e => console.warn("[hub] 读取标签失败：", e));
  }, []);

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = listScrollTop;
  }, []);

  // 换条件 / 刷新：从头开始看
  useEffect(() => {
    if (loading && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [loading]);

  // 输入停下来再搜
  useEffect(() => {
    if (keyword === useHubStore.getState().query) return;
    const timer = setTimeout(
      () => setFilter({ query: keyword }),
      SEARCH_DEBOUNCE_MS
    );
    return () => clearTimeout(timer);
  }, [keyword, setFilter]);

  // 滚到底附近就接着加载。依赖 count：一页不够铺满窗口时，加载完要再判断一次
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || error) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries[0].isIntersecting) void loadMore();
      },
      { root: scrollRef.current, rootMargin: "600px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [count, loading, error, loadMore]);

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={resolveIcon("store")}
        title={t("menu.hub")}
        subtitle={
          loading
            ? t("common.loading")
            : !error && t("hub.total", { count: total })
        }
        actions={
          <>
            <div className="relative mr-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                placeholder={t("hub.searchPlaceholder")}
                aria-label={t("hub.searchPlaceholder")}
                className="h-8 w-48 bg-background pl-8 text-sm lg:w-64"
              />
            </div>
            <IconAction
              label={t("common.action.refresh")}
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw />
            </IconAction>
          </>
        }
      />

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background/95 px-5 py-2">
        <Tabs
          value={tab}
          onValueChange={value => setFilter({ tab: value as HubTab })}
        >
          <TabsList>
            {TABS.map(value => (
              <TabsTrigger key={value} value={value}>
                {t(`hub.category.${value}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {!isBundle && (
          <div className="ml-auto flex items-center gap-2">
            {tagOptions.length > 0 && (
              <Select
                value={tag || ALL_TAGS}
                onValueChange={value =>
                  setFilter({ tag: value === ALL_TAGS ? "" : value })
                }
              >
                <SelectTrigger size="sm" aria-label={t("hub.tag")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_TAGS}>{t("hub.allTags")}</SelectItem>
                  {tagOptions.map(item => (
                    <SelectItem key={item.id} value={item.name}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select
              value={sort}
              onValueChange={value => setFilter({ sort: value as HubSort })}
            >
              <SelectTrigger size="sm" aria-label={t("hub.sortLabel")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SORTS.map(value => (
                  <SelectItem key={value} value={value}>
                    {t(`hub.sort.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className="flex-1 overflow-auto bg-background/70"
        onScroll={e => {
          listScrollTop = e.currentTarget.scrollTop;
        }}
      >
        {cells > 0 ? (
          <>
            {/* key：换类别时整块重建，骨架重新浮现一遍；搜索、排序、刷新则原地更新 */}
            <div key={tab} className={cn(GRID, "stagger")}>
              {Array.from({ length: cells }, (_, i) => (
                <HubCard
                  key={i}
                  pkg={isBundle ? undefined : packages[i]}
                  bundle={isBundle ? bundles[i] : undefined}
                />
              ))}
            </div>
            <div
              ref={sentinelRef}
              className="flex h-12 items-center justify-center pb-4 text-xs text-muted-foreground"
            >
              {error && (
                <Button
                  size="sm"
                  variant="outline"
                  title={error}
                  onClick={() => void loadMore()}
                >
                  {t("hub.loadMoreFailed")}
                </Button>
              )}
            </div>
          </>
        ) : error ? (
          <HubError error={error} onRetry={() => void load()} />
        ) : (
          <EmptyState icon={<SearchX />} title={t("hub.empty")} />
        )}
      </div>
    </div>
  );
}

/**
 * 一格卡片，骨架和真内容是**同一个 DOM 节点**：没数据时各行用等高的灰条占位，数据到了原地
 * 填进去。这样布局不动，`.stagger` 的入场动效也只在骨架出现时播一次。
 * 因此列表按序号做 key（不要换成资源 id），各行高度也都写死。
 */
function HubCard({ pkg, bundle }: { pkg?: HubPackage; bundle?: HubBundle }) {
  const t = useT();
  const showCategory = useHubStore(s => s.tab === "all");
  const item = pkg ?? bundle;
  const name = item && (item.name || t("hub.unnamed"));
  const author = pkg
    ? pkg.authors.map(hubAuthorName).join("、") || t("hub.unknownAuthor")
    : bundle && hubAuthorName(bundle.owner);
  // 看单个类别时不重复写类别名，只留标签
  const note = pkg
    ? [
        ...(showCategory ? [t(`hub.category.${pkg.category}`)] : []),
        ...pkg.tags
      ].join(" · ")
    : bundle && t("hub.mapCount", { count: bundle.item_count });
  const covers = bundle && bundle.covers.length >= 4 ? bundle.covers : null;

  return (
    <button
      type="button"
      disabled={!item}
      className="flex flex-col overflow-hidden rounded-lg border bg-card/95 text-left transition-[border-color,box-shadow] outline-none enabled:cursor-pointer enabled:hover:border-primary/40 enabled:hover:shadow-md focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onClick={() =>
        item &&
        useHubStore
          .getState()
          .open({ type: pkg ? "package" : "bundle", id: item.id })
      }
    >
      <div className="relative aspect-video w-full">
        {covers ? (
          <div className="grid size-full grid-cols-2 grid-rows-2 gap-px">
            {covers.slice(0, 4).map(path => (
              <HubCover key={path} path={path} category="map" width={400} />
            ))}
          </div>
        ) : (
          <HubCover
            pending={!item}
            path={pkg ? pkg.preview_images[0] : bundle?.covers[0]}
            category={pkg?.category ?? "map"}
            className="size-full"
          />
        )}
        {pkg && (
          <div className="absolute top-2 right-2 left-2 flex items-center gap-1">
            {pkg.featured && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-medium text-primary-foreground shadow-sm">
                <Star className="size-3" />
                {t("hub.featured")}
              </span>
            )}
            <InstalledMark id={pkg.id} />
          </div>
        )}
      </div>
      <div className="flex w-full flex-col gap-1 p-3">
        <CardLine className="h-5 text-sm font-medium" bar="h-3.5 w-3/5">
          {name}
        </CardLine>
        <CardLine className="h-4 text-xs text-muted-foreground" bar="h-3 w-2/5">
          {author}
        </CardLine>
        <CardLine className="h-4 text-xs text-muted-foreground" bar="h-3 w-1/2">
          {note}
        </CardLine>
        <CardLine
          className="mt-1 h-4 text-[11px] text-muted-foreground tabular-nums"
          bar="h-3 w-4/5"
        >
          {item && (
            <span className="flex items-center gap-2">
              <span>
                {formatBytes(pkg ? pkg.file_size : (bundle?.total_size ?? 0))}
              </span>
              <span>{pkg ? pkg.created_at : bundle?.updated_at}</span>
              <span className="ml-auto inline-flex items-center gap-0.5">
                <Download className="size-3" />
                {item.download_count}
              </span>
            </span>
          )}
        </CardLine>
      </div>
    </button>
  );
}

/** 卡片里固定高度的一行；内容还没有（undefined）时显示灰条 */
function CardLine({
  className,
  bar,
  children
}: {
  className: string;
  bar: string;
  children?: ReactNode;
}) {
  return (
    <span className={cn("flex w-full items-center", className)}>
      {children === undefined ? (
        <Skeleton className={cn("rounded", bar)} />
      ) : (
        <span className="min-w-0 flex-1 truncate">{children}</span>
      )}
    </span>
  );
}
