import { lazy, Suspense, useEffect, useState } from "react";
import { Download, Star } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useI18nStore, useT } from "@/i18n";
import { open as openUrl } from "@/platform/shell";
import { hubUrl } from "@/services/hub";
import { hubApi } from "@/services/hubApi";
import { installKey, useHubStore } from "@/stores/hub";
import { formatBytes, formatRelativeTime } from "@/utils/format";
import DetailFrame, { useHubDetail } from "./DetailFrame";
import PreviewGallery from "./PreviewGallery";
import {
  HubAuthorChip,
  InfoRow,
  InstalledMark,
  PackageAction,
  PackageLinkRow,
  Section
} from "./shared";

const HubMarkdown = lazy(() => import("./HubMarkdown"));

const MOD_LOADERS: Record<string, string> = { bmod: "BML", bmodp: "BML+" };

/** 版本、依赖、评论都是附加信息：读不到就不显示那一块，不影响看详情和安装 */
function useExtra<T>(load: () => Promise<T> | undefined, key: string) {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    let alive = true;
    load()?.then(
      result => alive && setValue(result),
      e => console.warn("[hub] 读取附加信息失败：", e)
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return value;
}

export default function PackageDetail({ id }: { id: number }) {
  const t = useT();
  const lang = useI18nStore(s => s.lang);
  const {
    data: pkg,
    error,
    retry
  } = useHubDetail(
    () => hubApi.package(id),
    useHubStore.getState().packages.find(p => p.id === id)
  );
  const installing = useHubStore(
    s => !!s.installing[installKey({ type: "package", id })]
  );

  const depIds = (pkg?.dependencies ?? []).filter(d => /^\d+$/.test(d));
  const versions = useExtra(() => hubApi.versions(id), String(id));
  const comments = useExtra(() => hubApi.comments(id), String(id));
  const deps = useExtra(
    () => (depIds.length ? hubApi.resolve(depIds) : undefined),
    depIds.join(",")
  );

  const sitePath = `/resource/${id}`;
  // 补丁和工具不走资源包安装，历史版本在各自的入口里选
  const canInstallVersion = pkg && !pkg.source_key && pkg.category !== "tool";

  return (
    <DetailFrame
      title={pkg ? pkg.name || t("hub.unnamed") : `#${id}`}
      subtitle={
        pkg && (
          <>
            <span className="shrink-0">
              {t(`hub.category.${pkg.category}`)}
            </span>
            {pkg.authors.map(author => (
              <HubAuthorChip key={author.name} author={author} />
            ))}
          </>
        )
      }
      sitePath={sitePath}
      action={
        pkg && (
          <>
            <InstalledMark id={id} />
            <PackageAction pkg={pkg} />
          </>
        )
      }
      error={error}
      onRetry={retry}
    >
      {pkg && (
        <>
          <div className="flex min-w-0 flex-col gap-4">
            <PreviewGallery
              images={pkg.preview_images}
              category={pkg.category}
            />
            <Section title={t("hub.description")}>
              {pkg.description?.trim() ? (
                <Suspense fallback={null}>
                  <HubMarkdown>{pkg.description}</HubMarkdown>
                </Suspense>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("hub.noDescription")}
                </p>
              )}
            </Section>
            {comments && (
              <Section
                title={t("hub.comments", { count: comments.total })}
                action={
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void openUrl(hubUrl(sitePath))}
                  >
                    {t("hub.writeComment")}
                  </Button>
                }
              >
                {comments.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t("hub.noComments")}
                  </p>
                ) : (
                  <ul className="divide-y">
                    {comments.items.map(comment => (
                      <li key={comment.id} className="py-3 first:pt-1">
                        <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
                          <HubAuthorChip author={comment.author} />
                          <span>
                            {formatRelativeTime(
                              Date.parse(comment.created_at),
                              lang
                            )}
                          </span>
                        </div>
                        <Suspense fallback={null}>
                          <HubMarkdown>{comment.content}</HubMarkdown>
                        </Suspense>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <Section title={t("hub.info")}>
              {(pkg.featured || pkg.tags.length > 0) && (
                <div className="mb-2 flex flex-wrap gap-1">
                  {pkg.featured && (
                    <Badge>
                      <Star />
                      {t("hub.featured")}
                    </Badge>
                  )}
                  {pkg.tags.map(tag => (
                    <Badge key={tag} variant="secondary">
                      {tag}
                    </Badge>
                  ))}
                </div>
              )}
              <InfoRow label={t("hub.size")}>
                {formatBytes(pkg.file_size)}
              </InfoRow>
              {pkg.mod_formats.length > 0 && (
                <InfoRow label={t("hub.loader")}>
                  {pkg.mod_formats.map(f => MOD_LOADERS[f] ?? f).join(" / ")}
                </InfoRow>
              )}
              <InfoRow label={t("hub.downloads")}>{pkg.download_count}</InfoRow>
              <InfoRow label={t("hub.createdAt")}>{pkg.created_at}</InfoRow>
              <InfoRow label={t("hub.updatedAt")}>{pkg.updated_at}</InfoRow>
            </Section>

            {deps && deps.length > 0 && (
              <Section title={t("hub.dependencies")}>
                <p className="mb-1 text-xs text-muted-foreground">
                  {t("hub.dependenciesHint")}
                </p>
                {deps.map(dep => (
                  <PackageLinkRow key={dep.id} pkg={dep} />
                ))}
              </Section>
            )}

            {canInstallVersion && versions && versions.length > 1 && (
              <Section title={t("hub.versions")}>
                <ul className="max-h-72 divide-y overflow-auto">
                  {versions.map(v => (
                    <li
                      key={v.version}
                      className="flex items-center gap-2 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-sm">
                          <span className="font-mono">v{v.version}</span>
                          {v.is_current && (
                            <Badge variant="secondary" className="text-[10px]">
                              {t("hub.latest")}
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs break-words text-muted-foreground">
                          {[v.created_at, formatBytes(v.file_size), v.note]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled={installing}
                        aria-label={t("hub.installVersion", {
                          version: v.version
                        })}
                        title={t("hub.installVersion", { version: v.version })}
                        onClick={() =>
                          void useHubStore
                            .getState()
                            .installPackage(pkg, v.version)
                        }
                      >
                        <Download />
                      </Button>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
          </div>
        </>
      )}
    </DetailFrame>
  );
}
