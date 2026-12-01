import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, RotateCcw } from "lucide-react";

import type { VanillaFileState, VanillaGroup } from "@/backend";
import { useT } from "@/i18n";
import {
  VANILLA_GROUPS,
  restoreVanillaGroup,
  vanillaGroupLabel,
  verifyVanilla
} from "@/services/vanilla";
import { useAppStore } from "@/stores/app";
import { message } from "@/utils/ui/feedback";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * 补丁页顶部的「原版素材」卡片：按组（关卡 / 机关 / 核心组件 / 材质 / 天空盒 / 音效）校验，
 * 不一致的组可以单独或一起从下载站恢复（services/vanilla.ts）。
 * `recheckKey` 变了就重新校验（页面右上角的刷新按钮）。
 */
export default function VanillaAssets({
  instancePath,
  recheckKey
}: {
  instancePath: string;
  recheckKey: number;
}) {
  const t = useT();
  const running = useAppStore(s => !!s.runningInstancePid);
  /** 不一致的文件；null = 还没校验出来（或校验本身失败） */
  const [files, setFiles] = useState<VanillaFileState[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [restoring, setRestoring] = useState(false);
  /** 待确认要恢复的组 */
  const [confirm, setConfirm] = useState<VanillaGroup[] | null>(null);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      setFiles(await verifyVanilla(instancePath));
    } catch (e) {
      console.warn("Vanilla check failed:", e);
      setFiles(null);
    } finally {
      setChecking(false);
    }
  }, [instancePath]);

  useEffect(() => {
    void check();
  }, [check, recheckKey]);

  const filesOf = (group: VanillaGroup) =>
    files?.filter(f => f.group === group) ?? [];
  const dirtyGroups = VANILLA_GROUPS.filter(g => filesOf(g).length > 0);

  const restore = async (groups: VanillaGroup[]) => {
    setConfirm(null);
    setRestoring(true);
    try {
      let ok = true;
      for (const group of groups) {
        ok = (await restoreVanillaGroup(group, filesOf(group))) && ok;
      }
      if (ok) message.success(t("vanilla.restored"));
      else message.error(t("vanilla.restoreFailed"));
    } finally {
      setRestoring(false);
      await check();
    }
  };

  const busy = checking || restoring;
  const total = files?.length ?? 0;

  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{t("vanilla.title")}</span>
        {files && (
          <Badge
            variant={total ? "outline" : "secondary"}
            className={
              total
                ? "border-amber-500/50 text-amber-600 dark:text-amber-400"
                : ""
            }
          >
            {total
              ? t("vanilla.modified", { count: total })
              : t("vanilla.intact")}
          </Badge>
        )}
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
      </div>

      <p className="text-xs text-muted-foreground">{t("vanilla.subtitle")}</p>

      {files && (
        <ul className="divide-y rounded-md border text-sm">
          {VANILLA_GROUPS.map(group => {
            const dirty = filesOf(group);
            return (
              <li
                key={group}
                className="flex items-center gap-3 px-3 py-1.5"
                title={dirty.map(f => f.path).join("\n") || undefined}
              >
                <span className="flex-1">{vanillaGroupLabel(group)}</span>
                <span
                  className={cn(
                    "text-xs",
                    dirty.length
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-muted-foreground"
                  )}
                >
                  {dirty.length
                    ? t("vanilla.groupModified", { count: dirty.length })
                    : t("vanilla.groupIntact")}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!dirty.length || busy || running}
                  onClick={() => setConfirm([group])}
                >
                  <RotateCcw />
                  {t("vanilla.restore")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void check()}
        >
          <RefreshCw className="mr-1 h-4 w-4" />
          {t("vanilla.recheck")}
        </Button>
        <Button
          size="sm"
          disabled={busy || running || dirtyGroups.length === 0}
          onClick={() => setConfirm(dirtyGroups)}
        >
          <RotateCcw className="mr-1 h-4 w-4" />
          {t("vanilla.restoreAll")}
        </Button>
        {running && (
          <span className="text-xs text-muted-foreground">
            {t("vanilla.gameRunning")}
          </span>
        )}
      </div>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={open => !open && setConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("vanilla.restoreTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("vanilla.restoreBody", {
                groups: (confirm ?? []).map(vanillaGroupLabel).join("、")
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.dialog.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirm && void restore(confirm)}>
              {t("vanilla.restore")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
