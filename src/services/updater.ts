import { listen } from "@/platform/events";
import { updateNotesContent } from "@/components/UpdateNotes";
import { useDownloadsStore } from "@/stores/downloads";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { dialog, message } from "@/utils/ui/feedback";
import { t } from "@/i18n";
import backend, { type PortableUpdate } from "@/backend";

let taskSeq = 0;

/**
 * 检查更新。Wails 构建统一走单文件自更新机制（portable.json + 替换 exe 重启）。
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
  try {
    const update = await backend.portableUpdateCheck();
    if (update) {
      showPortableUpdateDialog(update);
    } else if (!options.silent) {
      message.success(t("settings.noUpdate"));
    }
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
    await backend.portableUpdateInstall(update.version);
    downloads.succeed(id);
  } catch (e) {
    console.error("Portable update install failed:", e);
    downloads.fail(id, t("updater.error"));
    message.error(t("updater.error"));
  } finally {
    unlisten();
  }
}
