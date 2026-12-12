import backend from "@/backend";
import { t } from "@/i18n";
import { join } from "@/platform/path";
import { message } from "@/utils/ui/feedback";
import { useAppStore } from "./app";
import { isOptionsFromDisk, markOptionsFromDisk } from "./optionsOrigin";

// ── 游戏选项（Database.tdb）的读写 ──────────────────────────
//
// Database.tdb 里除了选项还有解锁进度和各关成绩，而游戏退出时会整份写回它。
// 所以三条规矩：
// 1. 游戏运行中不让改（改了也会被游戏退出时覆盖，反过来启动器再写又会盖掉新成绩）；
// 2. 游戏退出后重新读一遍，内存里永远是最新的成绩；
// 3. 刚从磁盘读出来的数据不写回（见 optionsOrigin.ts）。

const OPTIONS_SAVE_DELAY = 300;

let pendingOptions: { instancePath: string; options: BallanceOptions } | null =
  null;
let optionsTimer: number | undefined;
let optionsChain: Promise<void> = Promise.resolve();

/** 立刻把还没写的选项写进 Database.tdb（启动游戏、切换配置前调用）。 */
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

/** 这个游戏目录的游戏正在运行 */
export function isGameRunning(instancePath?: string): boolean {
  const { runningInstancePid, runningInstancePath } = useAppStore.getState();
  if (!runningInstancePid) return false;
  return !instancePath || !runningInstancePath
    ? true
    : runningInstancePath === instancePath;
}

/** 游戏运行中拦下修改并提示；返回 true = 被拦下了 */
export function blockedWhileRunning(instancePath?: string): boolean {
  if (!isGameRunning(instancePath)) return false;
  message.warning(t("options.lockedWhileRunning"), { id: "options-locked" });
  return true;
}

/**
 * 改游戏选项的唯一入口：在副本上改、换掉引用，由订阅防抖写回 Database.tdb。
 * 游戏运行中直接拒绝（返回 false，调用方别再提示「已保存」）。
 */
export function editOptions(mutator: (opts: BallanceOptions) => void): boolean {
  const cur = useAppStore.getState().selectedInstanceData;
  if (!cur || blockedWhileRunning(cur.path)) return false;
  const next = structuredClone(cur.options);
  mutator(next);
  useAppStore.setState({ selectedInstanceData: { ...cur, options: next } });
  return true;
}

/** 游戏退出后重读 Database.tdb：拿到新成绩 / 新解锁，之后再改选项也不会盖掉它们 */
export async function reloadOptionsFromDisk(instancePath: string) {
  try {
    const options = markOptionsFromDisk(
      await backend.readOptions(await join(instancePath, "Database.tdb"))
    );
    const cur = useAppStore.getState().selectedInstanceData;
    if (cur?.path === instancePath)
      useAppStore.setState({ selectedInstanceData: { ...cur, options } });
  } catch (e) {
    console.warn("Reloading options after the game exited failed:", e);
  }
}

/** 选项变化 → 写回 Database.tdb（initStores 里调用一次） */
export function watchOptions() {
  useAppStore.subscribe(
    s => s.selectedInstanceData?.options,
    o => {
      const instance = useAppStore.getState().selectedInstanceData;
      if (!instance || !o || isOptionsFromDisk(o)) return;
      // 兜底：游戏运行中不写（正常路径在 editOptions 就拦下了）
      if (isGameRunning(instance.path)) return;
      scheduleOptionsSave(instance.path, o);
    }
  );
}
