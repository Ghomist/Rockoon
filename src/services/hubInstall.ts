import backend from "@/backend";
import { t } from "@/i18n";
import { importFromUrl } from "@/services/brp";
import { buildImportQueue, packageIdFromUrl } from "@/services/deepLinkImport";
import {
  dependencySatisfied,
  installedCopiesOf,
  resourceKey
} from "@/services/resourceUpdates";
import { askSkyTarget } from "@/services/sky";
import { useAppStore } from "@/stores/app";
import { dialog, message } from "@/utils/ui/feedback";

/** 路径最后一段（Windows / POSIX 都要能分） */
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * 下载站上的地图本地已经有了：问一句要不要覆盖重下。
 * 本地文件可能是被改过名的（反查靠 hash，不靠名字），对不上时把两个名字都摆出来，
 * 并在确认后把旧名字那份删掉 —— 不然同一个地图会在列表里出现两次。
 */
function askRedownload(opts: {
  localName: string;
  hubName: string;
  version: number;
}): Promise<boolean> {
  const renamed = opts.localName !== opts.hubName;
  return new Promise<boolean>(resolve => {
    dialog.create({
      title: t("brp.existing.title"),
      content: renamed
        ? t("brp.existing.bodyRenamed", {
            local: opts.localName,
            hub: opts.hubName,
            version: opts.version
          })
        : t("brp.existing.body", {
            name: opts.localName,
            version: opts.version
          }),
      positiveText: renamed
        ? t("brp.existing.confirmRename")
        : t("brp.existing.confirm"),
      negativeText: t("common.dialog.cancel"),
      onPositiveClick: () => resolve(true),
      onNegativeClick: () => resolve(false),
      onClose: () => resolve(false)
    });
  });
}

/**
 * 安装资源站的一个资源（内置的资源站页面与 `rockoon://import` 深链共用）：先把依赖展开成
 * 安装队列（依赖在前、主资源在后，见 services/deepLinkImport），再按顺序逐个导入 —— 每个
 * 资源都在「下载任务」里登记成后台任务，进度与结果全写进任务，没有进度弹窗。
 * `url` 可以是某个历史版本的下载地址；`name` 没给就用资源站返回的资源名。
 */
export async function installFromHubUrl(
  url: string,
  name?: string
): Promise<void> {
  try {
    const queue = await buildImportQueue(url);
    if (queue.length === 0) return;

    // 这个地图本地已经装过（文件 hash 反查到同一个资源）：先问一句，别白下一遍
    const mainTask = queue.find(task => !task.isDependency);
    const instancePath = useAppStore.getState().selectedInstanceData?.path;
    // 本地那份的名字和下载站不一致时，记下来（装完把旧名字那份删掉）
    let stalePath: string | undefined;
    if (mainTask && instancePath) {
      const packageId = packageIdFromUrl(mainTask.url);
      const existing = packageId
        ? (await installedCopiesOf(instancePath, packageId)).find(
            r => r.kind === "map"
          )
        : undefined;
      if (existing) {
        const localName = baseName(existing.path).replace(/\.disable$/i, "");
        const hubName = existing.hub.asset.name;
        const go = await askRedownload({
          localName,
          hubName,
          version: existing.hub.version
        });
        if (!go) return;
        if (localName !== hubName) stalePath = existing.path;
      }
    }

    // 天空盒包的文件名是 Sky_X_<方位>.bmp（X 是占位符）：装之前问用户装到哪一关
    let skyLetter: SkyLetter | undefined;
    if (queue.some(task => task.category === "sky")) {
      const letter = await askSkyTarget();
      if (letter === null) return; // 用户取消了安装
      skyLetter = letter;
    }

    for (const task of queue) {
      if (
        task.isDependency &&
        instancePath &&
        (await dependencySatisfied(instancePath, task))
      )
        continue;
      const outcome = await importFromUrl(task.url, skyLetter, {
        title: task.isDependency ? task.name : name || task.name,
        isDependency: task.isDependency,
        // 名字对齐：新文件已经按下载站的名字装好了，旧名字那份就没用了
        onInstalled:
          stalePath && !task.isDependency
            ? async result => {
                const keep = new Set(result.installedPaths.map(resourceKey));
                if (stalePath && !keep.has(resourceKey(stalePath))) {
                  await backend.delete(stalePath).catch(() => {});
                }
              }
            : undefined
      });
      // 用户取消了就断掉整条依赖链（失败或去重命中都继续装下一个）
      if (outcome === "cancelled") break;
    }
  } catch (e) {
    message.error(
      t("brp.import.failed", {
        reason: e instanceof Error ? e.message : String(e)
      })
    );
  }
}
