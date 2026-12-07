import backend from "@/backend";
import { switchLanguage } from "@/i18n";
import { centerWindow } from "@/platform/window";
import { join } from "@/platform/path";
import { useAppStore } from "./app";
import {
  clearLegacyLocalStorage,
  flushPrefSave,
  schedulePrefSave,
  usePrefStore
} from "./pref";
import { flushInstanceStateSave } from "./instanceState";
import { useProfilesStore } from "./profiles";
import { useCapabilitiesStore } from "./capabilities";
import { initDownloadProxy } from "@/services/network";

// ── 选项写回 Database.tdb ───────────────────────────────────
// 拖滑块 / 连点开关时选项会连着变好几次：合并成一次写（防抖），
// 并且写入一个接一个排队 —— 否则几次异步写入可能乱序完成，旧值盖掉新值。

const OPTIONS_SAVE_DELAY = 300;

let pendingOptions: { instancePath: string; options: BallanceOptions } | null =
  null;
let optionsTimer: number | undefined;
let optionsChain: Promise<void> = Promise.resolve();

/** 立刻把还没写的选项写进 Database.tdb（启动游戏前调用，保证游戏读到的是最新的）。 */
export function flushOptionsSave(): Promise<void> {
  window.clearTimeout(optionsTimer);
  optionsTimer = undefined;
  const job = pendingOptions;
  pendingOptions = null;
  if (job) {
    optionsChain = optionsChain.then(async () => {
      try {
        const dbPath = await join(job.instancePath, "Database.tdb");
        await backend.saveOptions(dbPath, job.options);
      } catch (e) {
        // 实例可能已经被移走了；记一笔，不打断后续写入
        console.warn("Failed to save options:", e);
      }
    });
  }
  return optionsChain;
}

function scheduleOptionsSave(instancePath: string, options: BallanceOptions) {
  // 换了实例：先把上一个实例没写完的写掉
  if (pendingOptions && pendingOptions.instancePath !== instancePath)
    void flushOptionsSave();
  pendingOptions = { instancePath, options };
  window.clearTimeout(optionsTimer);
  optionsTimer = window.setTimeout(
    () => void flushOptionsSave(),
    OPTIONS_SAVE_DELAY
  );
}

/**
 * Wire up store subscriptions and load initial state.
 * Call once on app startup. Router restoration is left to the App component
 * (needs access to the router instance).
 */
export const initStores = async (): Promise<void> => {
  try {
    // 1. Load global launcher config from `<UserConfigDir>/Rockoon/config.json`
    //    (with automatic one-time migration from legacy WebView localStorage).
    const { migratedFromLocalStorage } = await usePrefStore.getState().load();
    backend.config
      .getPath()
      .then(p => console.info("Launcher config path:", p))
      .catch(() => {});

    // 1a. Persist subsequent global pref edits to config.json (debounced & serialized).
    usePrefStore.subscribe(() => schedulePrefSave());

    if (usePrefStore.getState().centerWindow) {
      centerWindow().catch(() => {});
    }

    // 1b. 下载代理：Go 那边只存内存，启动时推一次，之后跟着 pref 变。
    initDownloadProxy();

    // 1c. Sync initial language + follow changes early so boot dialogs match.
    syncLanguage();

    // 2. 先问后端这份产物是安装版还是单文件版（决定自更新走哪条路），赶在 booted 之前问完。
    await useCapabilitiesStore.getState().load();

    // 3. Load single instance + `.rockoon/instance.json` + `.rockoon/profiles.json`。
    //    - 记住的实例还在：直接用；
    //    - 没有记住 / 已经不在了：看启动器自己所在的文件夹（绿色版：游戏和启动器摆同层）——
    //      这样把启动器丢进游戏目录的用户一进来就直接识别到，不用先手动选一遍。
    const prefStore = usePrefStore.getState();
    let loaded = false;
    if (prefStore.instancePath) {
      loaded = await useAppStore
        .getState()
        .loadInstance(prefStore.instancePath);
    }
    if (!loaded) loaded = await useAppStore.getState().adoptAdjacentInstance();
    if (loaded) {
      await useProfilesStore.getState().load();
    }

    // 3b. Only clear legacy localStorage after both config.json and instance.json
    //     have had a chance to migrate their respective fields.
    if (migratedFromLocalStorage) {
      clearLegacyLocalStorage();
    }

    // 4. selectedInstanceData.options changes → write back to Database.tdb.
    //    applyState produces a new options object, so reference equality is enough.
    useAppStore.subscribe(
      s => s.selectedInstanceData?.options,
      o => {
        const instance = useAppStore.getState().selectedInstanceData;
        if (!instance || !o) return;
        scheduleOptionsSave(instance.path, o);
      }
    );

    // 关窗口前把还没写的选项和配置写掉
    window.addEventListener("beforeunload", () => {
      void flushOptionsSave();
      void flushPrefSave();
      void flushInstanceStateSave();
    });
  } finally {
    // 不管加载成没成，都要告诉界面「加载结束了」—— 否则没实例时会一直停在开屏，
    // 有实例时又会在加载完前先闪一下「选实例」的引导页。
    useAppStore.getState().markBooted();
  }
};

function syncLanguage() {
  switchLanguage(usePrefStore.getState().language);
  // Selector form needs subscribeWithSelector.
  usePrefStore.subscribe(
    s => s.language,
    lang => switchLanguage(lang)
  );
}
