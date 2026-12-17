import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  CircleArrowUp,
  CircleCheck,
  Clapperboard,
  Download,
  ExternalLink,
  Image as ImageIcon,
  LoaderCircle,
  Map as MapIcon,
  Music,
  Package,
  Palette,
  Puzzle,
  Wrench,
  type LucideIcon
} from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { open as openUrl } from "@/platform/shell";
import { hubUrl } from "@/services/hub";
import { hubAuthorName, hubImageUrl, hubThumbUrl } from "@/services/hubApi";
import {
  updateResources,
  useResourceUpdatesStore,
  type ResourceUpdate
} from "@/services/resourceUpdates";
import { useDownloadsStore } from "@/stores/downloads";
import { installKey, useHubStore } from "@/stores/hub";

const CATEGORY_ICONS: Record<HubCategory, LucideIcon> = {
  map: MapIcon,
  mod: Puzzle,
  sky: ImageIcon,
  texture: Palette,
  sound: Music,
  tas: Clapperboard,
  tool: Wrench,
  "x-patch": Package
};

/** 资源站以后加了新类别也别崩 */
export const categoryIcon = (category: string): LucideIcon =>
  CATEGORY_ICONS[category as HubCategory] ?? Package;

/**
 * 封面图；没有预览图时按类别给个图标。尺寸由 className 定死，图片加载完在框里淡入，
 * 加载期间（以及 `pending`：连数据都还没有）显示骨架。
 */
export function HubCover({
  path,
  category,
  width = 640,
  pending,
  className
}: {
  path?: string;
  category: string;
  width?: 400 | 640 | 1280;
  pending?: boolean;
  className?: string;
}) {
  // 缩略图生成失败（坏图）时退回原图，原图也不行就当没有
  const [failed, setFailed] = useState<{ path?: string; count: number }>({
    count: 0
  });
  const failures = failed.path === path ? failed.count : 0;
  const src =
    path && failures < 2
      ? failures === 0
        ? hubThumbUrl(path, width)
        : hubImageUrl(path)
      : undefined;
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const loaded = !!src && loadedSrc === src;
  const Icon = categoryIcon(category);
  return (
    <div
      className={cn(
        "relative flex items-center justify-center overflow-hidden bg-muted",
        className
      )}
    >
      {(pending || (src && !loaded)) && (
        <Skeleton className="absolute inset-0 rounded-none" />
      )}
      {pending ? null : src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailed({ path, count: failures + 1 })}
          className={cn(
            "absolute inset-0 size-full object-cover transition-opacity duration-300",
            !loaded && "opacity-0"
          )}
        />
      ) : (
        <Icon className="size-8 max-h-1/2 max-w-1/2 text-muted-foreground/40" />
      )}
    </div>
  );
}

export function HubAuthorChip({ author }: { author: HubAuthor }) {
  const name = hubAuthorName(author);
  const content = (
    <>
      {author.avatar_url && (
        <Avatar className="size-4">
          <AvatarImage src={hubImageUrl(author.avatar_url)} alt="" />
          <AvatarFallback className="text-[8px]">
            {name.slice(0, 1)}
          </AvatarFallback>
        </Avatar>
      )}
      <span className="truncate">{name}</span>
    </>
  );
  const className = "inline-flex min-w-0 items-center gap-1";
  return author.profile_url ? (
    <button
      type="button"
      className={cn(className, "cursor-pointer hover:text-foreground")}
      onClick={() => void openUrl(author.profile_url)}
    >
      {content}
    </button>
  ) : (
    <span className={className}>{content}</span>
  );
}

/** 这个资源在当前实例里的文件。靠文件 hash 反查，所以只认得出地图和模组 */
export function useInstalledCopies(id: number): ResourceUpdate[] {
  const resources = useResourceUpdatesStore(s => s.resources);
  return useMemo(
    () =>
      Object.values(resources).filter(
        (r): r is ResourceUpdate => r.hub?.package.id === id
      ),
    [resources, id]
  );
}

/** 封面角上的「已安装 / 有新版」 */
export function InstalledMark({ id }: { id: number }) {
  const t = useT();
  const copies = useInstalledCopies(id);
  if (!copies.length) return null;
  const outdated = copies.some(c => c.hub.has_update);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-background/90 px-1.5 py-0.5 text-[11px] font-medium shadow-sm",
        outdated ? "text-warning" : "text-success"
      )}
    >
      {outdated ? (
        <CircleArrowUp className="size-3" />
      ) : (
        <CircleCheck className="size-3" />
      )}
      {t(outdated ? "hub.hasUpdate" : "hub.installed")}
    </span>
  );
}

/** 安装中的按钮内容：下载时带百分比 */
function InstallProgress({ id }: { id: number }) {
  const t = useT();
  const percent = useDownloadsStore(s => {
    const task = s.tasks.find(
      x =>
        x.status === "running" &&
        x.phase === "downloading" &&
        x.key.includes(`/packages/${id}/`)
    );
    return task?.percent ?? 0;
  });
  return (
    <>
      <LoaderCircle className="animate-spin" />
      {t("hub.installing")}
      {percent > 0 && <span className="tabular-nums">{percent}%</span>}
    </>
  );
}

/**
 * 资源的主操作。大多数资源直接装进当前实例；两类例外：
 * - 工具是原始文件，不是资源包：交给浏览器下载
 * - `source_key` 非空的是上游补丁，安装位置与互斥规则由补丁页 / 制图工具页处理
 */
export function PackageAction({
  pkg,
  compact
}: {
  pkg: HubPackage;
  /** 列表里用：小一号的按钮 */
  compact?: boolean;
}) {
  const t = useT();
  const navigate = useNavigate();
  const copies = useInstalledCopies(pkg.id);
  const busy = useHubStore(
    s => !!s.installing[installKey({ type: "package", id: pkg.id })]
  );
  const updating = useResourceUpdatesStore(s => s.updating);
  const size = compact ? "sm" : "default";

  if (pkg.category === "tool") {
    return (
      <Button
        size={size}
        variant={compact ? "outline" : "default"}
        onClick={() => void openUrl(hubUrl(`/packages/${pkg.id}/download`))}
      >
        <ExternalLink />
        {t("hub.browserDownload")}
      </Button>
    );
  }

  if (pkg.source_key) {
    const isBbp = pkg.source_key.startsWith("bbp-");
    return (
      <Button
        size={size}
        variant={compact ? "outline" : "default"}
        onClick={() => navigate(isBbp ? "/mapping" : "/patches")}
      >
        <Wrench />
        {t(isBbp ? "hub.goMapping" : "hub.goPatches")}
      </Button>
    );
  }

  const outdated = copies.filter(c => c.hub.has_update);
  if (outdated.length && !busy) {
    return (
      <Button
        size={size}
        disabled={updating}
        onClick={() => void updateResources(outdated)}
      >
        {updating ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          <CircleArrowUp />
        )}
        {t("resources.update.button")}
      </Button>
    );
  }

  return (
    <Button
      size={size}
      variant={compact || copies.length ? "outline" : "default"}
      disabled={busy}
      onClick={() => void useHubStore.getState().installPackage(pkg)}
    >
      {busy ? (
        <InstallProgress id={pkg.id} />
      ) : (
        <>
          <Download />
          {t(copies.length ? "hub.reinstall" : "hub.install")}
        </>
      )}
    </Button>
  );
}

export function BundleAction({ bundle }: { bundle: HubBundle }) {
  const t = useT();
  const busy = useHubStore(
    s => !!s.installing[installKey({ type: "bundle", id: bundle.id })]
  );
  return (
    <Button
      disabled={busy}
      onClick={() => void useHubStore.getState().installBundle(bundle)}
    >
      {busy ? <LoaderCircle className="animate-spin" /> : <Download />}
      {t(busy ? "hub.installing" : "hub.installBundle", {
        count: bundle.item_count
      })}
    </Button>
  );
}

/** 详情页里的一块 */
export function Section({
  title,
  action,
  children
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border bg-card/90 p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function InfoRow({
  label,
  children
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right break-words">{children}</span>
    </div>
  );
}

/** 点一下打开另一个资源的一行（依赖、合集里的地图） */
export function PackageLinkRow({
  pkg,
  cover,
  meta,
  action
}: {
  pkg: { id: number; name?: string | null; category: string };
  cover?: string;
  meta?: ReactNode;
  action?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-3 rounded-md p-1.5 transition-colors hover:bg-accent/60">
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
        onClick={() =>
          useHubStore.getState().open({ type: "package", id: pkg.id })
        }
      >
        <HubCover
          path={cover}
          category={pkg.category}
          width={400}
          className="h-9 w-16 shrink-0 rounded"
        />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">
            {pkg.name || t("hub.unnamed")}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {meta ?? t(`hub.category.${pkg.category}`)}
          </span>
        </span>
      </button>
      <InstalledMark id={pkg.id} />
      {action}
    </div>
  );
}
