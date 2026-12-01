import { check, type Update } from "@tauri-apps/plugin-updater";
import { listen } from "@tauri-apps/api/event";

import { updateNotesContent } from "@/components/UpdateNotes";
import { useDownloadsStore } from "@/stores/downloads";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { dialog, message } from "@/utils/ui/feedback";
import { t } from "@/i18n";
import { isMac } from "@/utils/platform";
import backend, { type PortableUpdate } from "@/backend";
/**
 * 启动器自更新（下载 + 安装新版本）。
 *
 * 下载是「下载任务」页里的一个后台任务（见 stores/downloads），所以从设置页检查、
 * 还是启动 3 秒后的自动检查（main.tsx）触发都一样，界面上不需要常驻的进度组件。
 *
 * 注意：tauri 的更新插件**没有取消接口**，这段下载中断不了 —— 所以任务登记成
 * cancellable: false（界面上不出现「取消」按钮），只能等它下完（或关掉启动器）。
 *
 * 更新日志（`update.body`）＝ release 里 latest.json 的 `notes` ＝ release 正文
 * ＝ 仓库里的 `release-notes/<版本>.md`（发版流程强制要写，见 .github/workflows/release.yml）。
 * 展示交给 components/UpdateNotes。
 */

/**
 * 检查更新。`silent`：启动时的后台检查 —— 只有真有新版本才打扰用户，
 * 「已是最新」和网络失败都不弹提示（否则每次打开启动器都会冒一条 toast）。
 * 设置页里手动点「检查更新」时不传，照常给反馈。
 */
export async function checkForUpdate(
  options: { silent?: boolean } = {}
): Promise<void> {
  // 两种产物两种升级路径，界面表现一样（starts/downloads 都在「下载任务」页）：
  // - 安装版：带安装器 → 更新插件（npm 包 @tauri-apps/plugin-updater）
  // - 单文件版：没有安装器 → 自己下载新 exe、改名顶掉自己、重启（Rust portable_update）
  const { selfUpdate, portableUpdate } = useCapabilitiesStore.getState();
  if (!selfUpdate) {
    if (portableUpdate) await checkPortableUpdate(options);
    return;
  }

  try {
    const update = await check({ timeout: 15 * 1000 });
    if (update) {
      showUpdateDialog(update);
    } else if (!options.silent) {
      message.success(t("settings.noUpdate"));
    }
  } catch (e) {
    console.warn("Update check failed:", e);
    if (!options.silent) message.error(t("updater.error"));
  }
}

function showUpdateDialog(update: Update): void {
  const version = update.version;
  const notes = update.body ?? "";
  // 点了「立即更新」就让确认框退场，改由「下载任务」页显示进度；只有用户放弃时才提示
  let started = false;

  // 有更新日志就排版出来（components/UpdateNotes），没有就只问一句要不要更新
  const content = notes
    ? updateNotesContent(version, notes)
    : t("updater.available", { version });

  dialog.info({
    title: t("updater.title"),
    content,
    positiveText: t("updater.updateNow"),
    negativeText: t("updater.later"),
    onPositiveClick: () => {
      started = true;
      void downloadAndInstall(update);
    },
    onClose: () => {
      if (!started) message.info(t("updater.dismiss"));
    }
  });
}

/** 自更新没有后端任务 id，任务 id 就用这个（同一次运行内不重复） */
let taskSeq = 0;

async function downloadAndInstall(update: Update): Promise<void> {
  const downloads = useDownloadsStore.getState();
  const { task, duplicate } = downloads.begin({
    id: `update-${++taskSeq}`,
    key: `update:${update.version}`,
    kind: "update",
    title: t("updater.taskTitle"),
    cancellable: false
  });
  // 同一个版本已经在下载了：不重复下载
  if (duplicate) return;

  const id = task.id;
  let total = 0;
  let downloaded = 0;
  try {
    await update.downloadAndInstall(event => {
      switch (event.event) {
        case "Started":
          total = event.data.contentLength ?? 0;
          downloads.update(id, { total, phase: "downloading" });
          break;
        case "Progress":
          downloaded += event.data.chunkLength;
          downloads.progress(id, downloaded, total);
          break;
        case "Finished":
          // 下载完了，接下来是跑安装包（启动器会被替换掉）
          downloads.update(id, {
            phase: "importing",
            percent: 100,
            downloaded: total || downloaded
          });
          break;
      }
    });
    downloads.succeed(id);
    if (isMac) {
      // macOS 的更新插件只负责把 .app 换掉，不会重启进程 —— 不重启就还在跑旧的可执行文件
      message.success(t("updater.restarting"));
      await backend.restartApp();
      return;
    }
    message.success(t("updater.installed"));
  } catch (e) {
    console.error("Update failed:", e);
    downloads.fail(id, t("updater.error"));
    message.error(t("updater.error"));
  }
}

// ---------------------------------------------------------------------------
// 单文件版：没有安装器，用不了更新插件
// ---------------------------------------------------------------------------

/**
 * 清单在 release 的 `portable.json`（publish-windows job 生成）：版本、地址、sha256、
 * 更新日志。下载 + 校验 + 改名顶掉自己全部在 Rust 里做（新进程由它拉起来），
 * 前端只负责：检查 → 问一句 → 登记一个下载任务 → 听进度。
 */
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
  // 进度事件在 invoke 之前就开始听了：下载可能很短，别让首批事件漏掉
  const unlisten = await listen<{ downloaded: number; total: number }>(
    "portable-update:progress",
    event => {
      const { downloaded, total } = event.payload;
      downloads.progress(id, downloaded, total);
    }
  );

  try {
    // 成功时不会返回：Rust 会把进程自己退掉，然后拉起改名后的新 exe
    await backend.portableUpdateInstall(update.version);
    // 能走到这里的只有「下完但没换成功」之前主动返回的情况
    downloads.succeed(id);
  } catch (e) {
    console.error("Portable update install failed:", e);
    downloads.fail(id, t("updater.error"));
    message.error(t("updater.error"));
  } finally {
    unlisten();
  }
}
