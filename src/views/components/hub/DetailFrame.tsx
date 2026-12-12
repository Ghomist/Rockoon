import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/i18n";
import { open as openUrl } from "@/platform/shell";
import { hubUrl } from "@/services/hub";
import { useHubStore } from "@/stores/hub";
import { EmptyState } from "../ResourceRow";
import { IconAction } from "../ResourceToolbar";

const GRID =
  "mx-auto grid max-w-6xl items-start gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_280px]";

/** 读一份详情；`initial` 是列表里已有的数据，先显示着 */
export function useHubDetail<T>(load: () => Promise<T>, initial?: T) {
  const [data, setData] = useState<T | undefined>(initial);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setError("");
    load().then(
      result => alive && setData(result),
      e => alive && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      alive = false;
    };
    // 每个详情按 id 单独挂载（见 Hub.tsx 的 key），load 不会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return { data, error, retry };
}

/** 详情页的外框：返回、标题、右上角主操作；没有数据时显示加载 / 出错 */
export default function DetailFrame({
  title,
  subtitle,
  sitePath,
  action,
  error,
  onRetry,
  children
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  /** 资源站上对应页面的路径 */
  sitePath: string;
  action?: ReactNode;
  error: string;
  onRetry: () => void;
  /** 没有数据时传 undefined */
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b bg-background/95 px-5 py-3">
        <IconAction
          label={t("hub.back")}
          onClick={() => useHubStore.getState().back()}
        >
          <ArrowLeft />
        </IconAction>
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="truncate text-[15px] leading-tight font-semibold">
            {title}
          </h1>
          {subtitle && (
            <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              {subtitle}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <IconAction
            label={t("hub.openInBrowser")}
            onClick={() => void openUrl(hubUrl(sitePath))}
          >
            <ExternalLink />
          </IconAction>
          {action}
        </div>
      </header>
      <div className="flex-1 overflow-auto bg-background/70">
        {children ? (
          <div className={GRID}>{children}</div>
        ) : error ? (
          <HubError error={error} onRetry={onRetry} />
        ) : (
          <div className={GRID}>
            <Skeleton className="h-80 rounded-lg" />
            <Skeleton className="h-48 rounded-lg" />
          </div>
        )}
      </div>
    </div>
  );
}

/** 连不上资源站：给出原因、重试，并提示可以换域名 */
export function HubError({
  error,
  onRetry
}: {
  error: string;
  onRetry: () => void;
}) {
  const t = useT();
  return (
    <EmptyState
      icon={<WifiOff />}
      title={t("hub.loadFailed")}
      hint={
        <>
          {t("hub.loadFailedHint")}
          <span className="mt-1 block break-all opacity-70 select-text">
            {error}
          </span>
        </>
      }
      action={
        <Button size="sm" variant="outline" onClick={onRetry}>
          {t("downloads.retry")}
        </Button>
      }
    />
  );
}
