import { lazy, Suspense } from "react";

import { useT } from "@/i18n";
import { hubApi, hubAuthorName } from "@/services/hubApi";
import { formatBytes } from "@/utils/format";
import DetailFrame, { useHubDetail } from "./DetailFrame";
import {
  BundleAction,
  HubAuthorChip,
  InfoRow,
  PackageAction,
  PackageLinkRow,
  Section
} from "./shared";

const HubMarkdown = lazy(() => import("./HubMarkdown"));

export default function BundleDetail({ id }: { id: number }) {
  const t = useT();
  const { data: bundle, error, retry } = useHubDetail(() => hubApi.bundle(id));

  return (
    <DetailFrame
      title={bundle?.name ?? `#${id}`}
      subtitle={
        bundle && (
          <>
            <span className="shrink-0">{t("hub.category.bundle")}</span>
            <HubAuthorChip author={bundle.owner} />
          </>
        )
      }
      sitePath={`/bundle/${id}`}
      action={bundle && <BundleAction bundle={bundle} />}
      error={error}
      onRetry={retry}
    >
      {bundle && (
        <>
          <div className="flex min-w-0 flex-col gap-4">
            {bundle.description.trim() && (
              <Section title={t("hub.description")}>
                <Suspense fallback={null}>
                  <HubMarkdown>{bundle.description}</HubMarkdown>
                </Suspense>
              </Section>
            )}
            <Section title={t("hub.bundleMaps", { count: bundle.item_count })}>
              {bundle.items.map(pkg => (
                <PackageLinkRow
                  key={pkg.id}
                  pkg={pkg}
                  cover={pkg.preview_images[0]}
                  meta={[
                    pkg.authors.map(hubAuthorName).join("、"),
                    formatBytes(pkg.file_size)
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  action={<PackageAction pkg={pkg} compact />}
                />
              ))}
              {bundle.hidden_count > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("hub.bundleHidden", { count: bundle.hidden_count })}
                </p>
              )}
            </Section>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <Section title={t("hub.info")}>
              <InfoRow label={t("hub.size")}>
                {formatBytes(bundle.total_size)}
              </InfoRow>
              <InfoRow label={t("hub.downloads")}>
                {bundle.download_count}
              </InfoRow>
              <InfoRow label={t("hub.updatedAt")}>{bundle.updated_at}</InfoRow>
              <InfoRow label={t("hub.installTo")}>
                <span className="font-mono text-xs">
                  ModLoader/Maps/{bundle.folder}
                </span>
              </InfoRow>
            </Section>
            {bundle.dependencies.length > 0 && (
              <Section title={t("hub.dependencies")}>
                <p className="mb-1 text-xs text-muted-foreground">
                  {t("hub.dependenciesHint")}
                </p>
                {bundle.dependencies.map(dep => (
                  <PackageLinkRow key={dep.id} pkg={dep} />
                ))}
              </Section>
            )}
          </div>
        </>
      )}
    </DetailFrame>
  );
}
