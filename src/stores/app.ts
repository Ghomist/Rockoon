import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { instanceBackend } from "@/backend/instance";
import { usePrefStore } from "./pref";
import { useInstanceStateStore } from "./instanceState";

interface AppState {
  selectedInstanceData: InstanceData | undefined;
  runningInstancePid: number | undefined;
  runningInstancePath: string | undefined;
  runningInstanceTimestamp: number;
  refreshKey: number;
  /** 开屏状态：initStores 跑完前，界面还不知道到底有没有实例 */
  booted: boolean;
  markBooted: () => void;
  loadInstance: (path: string) => Promise<boolean>;
  /**
   * 没有（有效的）已选实例时，看看启动器自己所在的文件夹是不是一个 Ballance 安装。
   * 命中就把它当成当前实例并记进 pref —— 绿色版（游戏和启动器摆同层）一进启动器就能直接用。
   */
  adoptAdjacentInstance: () => Promise<boolean>;
  /**
   * 把这次游戏已经过去的时长计入当前实例的 playtime。`minSeconds`：攒够这么多秒才记
   * （轮询时传 30：避免每秒落盘一次 `.rockoon/instance.json`）。
   */
  updateInstanceRunningTime: (minSeconds?: number) => void;
  triggerRefresh: () => void;
}

export const useAppStore = create<AppState>()(
  subscribeWithSelector((set, get) => ({
    selectedInstanceData: undefined,
    runningInstancePid: undefined,
    runningInstancePath: undefined,
    runningInstanceTimestamp: 0,
    refreshKey: 0,
    booted: false,

    /** Load the single instance's InstanceData, instance.json state, and install RockoonIO mod. */
    async loadInstance(path) {
      const newInstanceData = await instanceBackend.getInstanceData(path);
      if (newInstanceData) {
        set({ selectedInstanceData: newInstanceData });
        await useInstanceStateStore.getState().load(newInstanceData.path);
        instanceBackend.installRockoonMod(newInstanceData);
        return true;
      }
      return false;
    },

    async adoptAdjacentInstance() {
      const found = await instanceBackend.getAdjacentInstance();
      if (!found) return false;
      set({ selectedInstanceData: found });
      await useInstanceStateStore.getState().load(found.path);
      instanceBackend.installRockoonMod(found);
      usePrefStore.setState({ instancePath: found.path });
      return true;
    },

    markBooted() {
      set({ booted: true });
    },

    updateInstanceRunningTime(minSeconds = 0) {
      const { runningInstancePath, runningInstanceTimestamp } = get();
      if (!runningInstancePath || runningInstanceTimestamp <= 0) return;
      const elapsedSeconds = Math.floor(
        (Date.now() - runningInstanceTimestamp) / 1000
      );
      if (elapsedSeconds > 0 && elapsedSeconds >= minSeconds) {
        useInstanceStateStore.getState().addPlaytime(elapsedSeconds);
        // 只推进记过的整秒，零头留到下次，长时间游戏也不会少算
        set({
          runningInstanceTimestamp:
            runningInstanceTimestamp + elapsedSeconds * 1000
        });
      }
    },

    /** Increment refresh counter to signal all pages to re-fetch data. */
    triggerRefresh() {
      set(s => ({ refreshKey: s.refreshKey + 1 }));
    }
  }))
);
