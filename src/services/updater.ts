import { listen } from "@/platform/events";
import { updateNotesContent } from "@/components/UpdateNotes";
import { useDownloadsStore } from "@/stores/downloads";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { hubOrigin } from "@/services/hub";
import { dialog, message } from "@/utils/ui/feedback";
import { t } from "@/i18n";
import backend, { type PortableUpdate } from "@/backend";

let taskSeq = 0;
let backgroundDownloading = false;

/**
 * 检查更新（单文件便携版无感自更新）：
 * - 优先从用户当前选择的下载站镜像拉取 portable.json，失败回落 GitHub；
 * - 启动静默检查（`silent: true`）发现新版时，先在后台静默下载并校验 `<exe>.new`，
 *   就绪后再弹窗提示，用户点击「立即更新」即可秒速替换并重启；
 * - 设置页手动检查（`silent: false`）立即弹窗，若后台已预下载好同样秒速重启。
 */
export async function checkForUpdate(
  options: { silent?: boolean } = {}
): Promise<void> {
  const { selfUpdate, portableUpdate } = useCapabilitiesStore.getState();
  if (!selfUpdate && !portableUpdate) return;
  await checkPortableUpdate(options);
}

async function checkPortableUpdate(
  options: { silent?: boolean } = {}
): Promise<void> {
  const origin = hubOrigin();
  try {
    const update = await backend.portableUpdateCheck(origin);
    if (!update) {
      if (!options.silent) message.success(t("settings.noUpdate"));
      return;
    }

    // 启动静默检查：先在后台无感预下载并校验好，再通知用户一键重启
    if (options.silent && !update.ready) {
      if (backgroundDownloading) return;
      backgroundDownloading = true;
      try {
        await backend.portableUpdateDownload(update.version, origin);
        showPortableUpdateDialog({ ...update, ready: true });
      } catch (e) {
        // 后台预下载失败不打扰用户（仍可在设置页手动重试）
        console.warn("Background update pre-download failed:", e);
      } finally {
        backgroundDownloading = false;
      }
      return;
    }

    showPortableUpdateDialog(update);
  } catch (e) {
    console.warn("Portable update check failed:", e);
    if (!options.silent) message.error(t("updater.error"));
  }
}

function showPortableUpdateDialog(update: PortableUpdate): void {
  let started = false;
  const content = update.notes
    ? updateNotesContent(update.version, update.notes)
    : t("updater.available", { version: update.version });

  dialog.info({
    title: t("updater.title"),
    content,
    positiveText: t("updater.updateNow"),
    negativeText: t("updater.later"),
    onPositiveClick: () => {
      started = true;
      void downloadAndInstallPortable(update);
    },
    onClose: () => {
      if (!started) message.info(t("updater.dismiss"));
    }
  });
}

async function downloadAndInstallPortable(
  update: PortableUpdate
): Promise<void> {
  const origin = hubOrigin();
  const downloads = useDownloadsStore.getState();
  const { task, duplicate } = downloads.begin({
    id: `update-${++taskSeq}`,
    key: `update:${update.version}`,
    kind: "update",
    title: t("updater.taskTitle"),
    total: update.size,
    cancellable: false
  });
  if (duplicate) return;

  const id = task.id;
  const unlisten = await listen<{ downloaded: number; total: number }>(
    "portable-update:progress",
    event => {
      const { downloaded, total } = event.payload;
      downloads.progress(id, downloaded, total);
    }
  );

  try {
    await backend.portableUpdateInstall(update.version, origin);
    downloads.succeed(id);
  } catch (e) {
    console.error("Portable update install failed:", e);
    downloads.fail(id, t("updater.error"));
    message.error(t("updater.error"));
  } finally {
    unlisten();
  }
}
