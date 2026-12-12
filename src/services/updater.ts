import { listen } from "@/platform/events";
import { updateDialogContent } from "@/components/UpdateNotes";
import { useDownloadsStore } from "@/stores/downloads";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { flushInstanceStateSave } from "@/stores/instanceState";
import { flushOptionsSave } from "@/stores/options";
import { flushPrefSave, usePrefStore } from "@/stores/pref";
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
    // 用户勾过「跳过此版本」：自动检查不再打扰（设置页手动检查照常提示）
    if (
      options.silent &&
      usePrefStore.getState().skippedUpdateVersion === update.version
    )
      return;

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
  let skip = false;

  dialog.info({
    title: t("updater.title"),
    content: updateDialogContent(update.version, update.notes, v => {
      skip = v;
    }),
    positiveText: t("updater.updateNow"),
    negativeText: t("updater.later"),
    onPositiveClick: () => {
      started = true;
      void confirmAndInstall(update);
    },
    onClose: () => {
      if (started) return;
      if (skip) {
        usePrefStore.setState({ skippedUpdateVersion: update.version });
        message.info(t("updater.skipped", { version: update.version }));
      } else message.info(t("updater.dismiss"));
    }
  });
}

/**
 * 安装完会立刻重启启动器：还有下载任务在跑就先问一句（重启会把它们打断），
 * 并在重启前把还没落盘的设置、游戏选项写掉。
 */
async function confirmAndInstall(update: PortableUpdate): Promise<void> {
  const busy = useDownloadsStore
    .getState()
    .tasks.filter(t => t.status === "running" && t.kind !== "update").length;
  const go = () => void downloadAndInstallPortable(update);
  if (busy === 0) return go();
  dialog.warning({
    title: t("updater.title"),
    content: t("updater.tasksRunning", { count: busy }),
    positiveText: t("updater.updateAnyway"),
    negativeText: t("common.dialog.cancel"),
    onPositiveClick: go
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
    // 安装成功会直接重启：先把防抖中的写入落盘
    await Promise.all([
      flushPrefSave(),
      flushOptionsSave(),
      flushInstanceStateSave()
    ]);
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
