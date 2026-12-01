import { useCallback, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as browseDir } from "@tauri-apps/plugin-dialog";

import backend from "@/backend";
import { t } from "@/i18n";
import { useAppStore } from "@/stores/app";
import { useDownloadsStore } from "@/stores/downloads";
import { usePrefStore } from "@/stores/pref";
import { useProfilesStore } from "@/stores/profiles";
import { hubFetch, hubUrl } from "@/services/hub";
import { fetchPatches, installPatchAsTask } from "@/services/patches";
import { installWineIfMissing } from "@/services/wine";
import { message } from "@/utils/ui/feedback";

/** 装原版游戏时顺带装的补丁（用户可在弹窗里改） */
export interface PatchChoice {
  player: boolean;
  bmlplus: boolean;
  bml: boolean;
}

/** 默认勾选新 Player + BML+（BML+ 的前提就是新 Player），BML 不勾 */
export const DEFAULT_PATCH_CHOICE: PatchChoice = {
  player: true,
  bmlplus: true,
  bml: false
};

export interface PatchOptionsState {
  open: boolean;
  value: PatchChoice;
  onChange: (value: PatchChoice) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 勾选项 → 下载站的补丁组件键；顺序即安装顺序（BML+ 依赖新 Player） */
const PATCH_ORDER: { flag: keyof PatchChoice; key: string }[] = [
  { flag: "player", key: "player-vc6" },
  { flag: "bmlplus", key: "bmlplus" },
  { flag: "bml", key: "bml" }
];

/**
 * 选安装目录：只允许空文件夹（装进已有文件的目录会和原有文件混在一起，
 * 覆盖掉别的游戏或个人文件）。选到非空目录就提示并重新弹出选择框，取消返回 null。
 */
/**
 * 下载站上原版游戏包的 sha256（`/game/info`），交给后端下完核对。
 * 读不到（站点暂时连不上 info 接口）就返回 null：下载本身还会再试一次，校验只是少一道。
 */
async function fetchGameSha256(): Promise<string | null> {
  try {
    const res = await hubFetch("/game/info");
    const info = (await res.json()) as { sha256?: unknown };
    return typeof info.sha256 === "string" ? info.sha256 : null;
  } catch (e) {
    console.warn("Reading /game/info failed:", e);
    return null;
  }
}

async function pickEmptyFolder(): Promise<string | null> {
  for (;;) {
    const folder = await browseDir({
      directory: true,
      title: t("game.pickTarget")
    });
    if (!folder) return null;
    try {
      if (await backend.isDirEmpty(folder)) return folder;
      message.error(t("game.folderNotEmpty", { path: folder }));
    } catch (e) {
      console.warn("Check install folder failed:", e);
      message.error(t("game.folderUnreadable", { path: folder }));
    }
  }
}

/** 「更改游戏目录」：选一个已有的 Ballance 目录设为当前实例（设置页与首页共用） */
export async function changeInstanceFolder(): Promise<void> {
  const folder = await browseDir({
    directory: true,
    title: t("onboarding.browse.title")
  });
  if (!folder) return;
  if (!(await useAppStore.getState().loadInstance(folder))) {
    message.error(t("onboarding.invalid"));
    return;
  }
  usePrefStore.setState({ instancePath: folder });
  await useProfilesStore.getState().load();
  message.success(t("settings.instance.changed"));
}

/** 占位任务 id：后端 id 要等 start 返回才拿到，先拿它登记任务（拿到后 update 替换） */
let taskSeq = 0;

/**
 * 「安装原版游戏」流程：先问要不要顺带装补丁（默认 新 Player + BML+）→ 选目标
 * 文件夹 → 从下载站下载原版游戏包并解压 → 设为当前实例 → 按勾选依次安装补丁。
 *
 * 首次引导（没有可用游戏时）和设置里「换文件夹 / 装新游戏」共用这一套；
 * 下载与解压是「下载任务」页里的后台任务（见 stores/downloads），这里只在装完时弹一条
 * 结果，optionsDialog 仍是补丁勾选弹窗。
 */
export function useVanillaInstall(): {
  start: () => void;
  busy: boolean;
  optionsDialog: PatchOptionsState;
} {
  const [busy, setBusy] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [choice, setChoice] = useState<PatchChoice>(DEFAULT_PATCH_CHOICE);

  /** 点「安装原版游戏」：先弹补丁选项（默认勾好），确认后才选目录 */
  const start = useCallback(() => {
    if (busy) return;
    setOptionsOpen(true);
  }, [busy]);

  /** 真正开始：已经选好目录，装游戏 + （可选）装补丁都在这里跑完 */
  const run = async (folder: string, picked: PatchChoice) => {
    setBusy(true);
    let id = "";
    // macOS：顺带把启动器自带的 Wine 解出来（另一个任务；Windows 上什么都不做）
    void installWineIfMissing();
    try {
      const { task, duplicate } = useDownloadsStore.getState().begin({
        id: `game-${++taskSeq}`,
        key: `game:${folder}`,
        kind: "game",
        title: t("game.taskTitle"),
        target: folder,
        cancellable: true,
        startedText: t("game.installing"),
        retry: () => void run(folder, picked)
      });
      // 同一个目录已经在装了：不重复下载
      if (duplicate) return;
      id = task.id;
      useDownloadsStore.getState().update(id, { phase: "connecting" });

      const unlisten: (() => void)[] = [
        await listen<GameInstallProgress>("game-install:progress", e => {
          if (e.payload.id !== id) return;
          const downloads = useDownloadsStore.getState();
          downloads.progress(id, e.payload.downloaded, e.payload.total);
          // progress() 默认把阶段标成 downloading；到了解压阶段得盖回 importing，
          // 顺手把按字节算的「速度」清掉（解压不是下载）
          if (e.payload.phase === "importing")
            downloads.update(id, { phase: "importing", speed: 0 });
          else if (e.payload.phase !== "done")
            downloads.update(id, { phase: e.payload.phase });
        })
      ];
      try {
        let settleComplete: (payload: GameInstallComplete) => void = () => {};
        const completed = new Promise<GameInstallComplete>(resolve => {
          settleComplete = resolve;
        });
        unlisten.push(
          await listen<GameInstallComplete>("game-install:complete", e => {
            if (e.payload.id === id) settleComplete(e.payload);
          })
        );

        // 游戏包从下载站下（启动器不内置）；sha256 读不到也照装，只是少一道校验
        const backendId = await backend.startInstall(
          hubUrl("/game/download"),
          await fetchGameSha256(),
          folder
        );
        // 任务 id 换成后端的，取消才能真的中断这次安装
        useDownloadsStore.getState().update(id, { id: backendId });
        id = backendId;

        const result = await completed;
        const target = result.target ?? folder;
        if (!result.success) {
          const reason = result.error || t("game.failed");
          useDownloadsStore.getState().fail(id, reason);
          message.error(reason);
          return;
        }

        // 装好就把它设为当前实例，用户不用再去手动选一次
        useDownloadsStore.getState().succeed(id);
        if (await useAppStore.getState().loadInstance(target)) {
          usePrefStore.setState({ instancePath: target });
          await useProfilesStore.getState().load();
        }

        // 顺带装勾选的补丁：失败不影响已经装好的游戏，也不影响后面的补丁（逐个 try），
        // 最后只提示一次。例外：BML+ 依赖新 Player —— 勾了新 Player 但它没装上，就不装 BML+
        const installedPatches: string[] = [];
        const failedFlags = new Set<keyof PatchChoice>();
        let components: Awaited<ReturnType<typeof fetchPatches>> = [];
        try {
          components = await fetchPatches();
        } catch (patchError) {
          console.warn("Fetching the patch list failed:", patchError);
          PATCH_ORDER.forEach(
            ({ flag }) => picked[flag] && failedFlags.add(flag)
          );
        }
        for (const { flag, key } of PATCH_ORDER) {
          if (!picked[flag] || failedFlags.has(flag)) continue;
          if (flag === "bmlplus" && failedFlags.has("player")) {
            failedFlags.add(flag);
            continue;
          }
          const component = components.find(c => c.key === key);
          if (!component || !component.package_id) continue;
          try {
            if (await installPatchAsTask(component, target, null))
              installedPatches.push(`${component.name} ${component.latest}`);
          } catch (patchError) {
            console.warn(`Installing patch ${key} failed:`, patchError);
            failedFlags.add(flag);
          }
        }
        if (failedFlags.size > 0) message.error(t("game.patchFailed"));

        message.success(
          installedPatches.length
            ? t("game.installedWithPatches", {
                path: target,
                patches: installedPatches.join("、")
              })
            : t("game.installed", { path: target })
        );
      } finally {
        unlisten.forEach(fn => fn());
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (id) useDownloadsStore.getState().fail(id, reason);
      message.error(reason || t("game.failed"));
    } finally {
      setBusy(false);
    }
  };

  const optionsDialog: PatchOptionsState = {
    open: optionsOpen,
    value: choice,
    onChange: setChoice,
    onConfirm: async () => {
      setOptionsOpen(false);
      const folder = await pickEmptyFolder();
      if (!folder) return;
      await run(folder, choice);
    },
    onCancel: () => setOptionsOpen(false)
  };

  return { start, busy, optionsDialog };
}
