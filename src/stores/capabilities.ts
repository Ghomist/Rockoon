import { create } from "zustand";
import backend from "@/backend";

/**
 * 这份产物怎么升级（Rust `capabilities` 命令）。
 *
 * 安装版与单文件版是同一次构建产出的同一个 exe：后端看 exe 旁边有没有 NSIS 的 `uninstall.exe`
 * 来区分。安装版走更新插件（`selfUpdate`），单文件版自己下载新 exe 换掉自己（`portableUpdate`）。
 */
interface CapabilitiesState {
  /** 用更新插件升级（安装版；macOS 也是） */
  selfUpdate: boolean;
  /** 换掉自己的 exe 来升级（单文件版） */
  portableUpdate: boolean;
  /** 已经问过后端了（问失败也算问过：按安装版处理） */
  loaded: boolean;
  load: () => Promise<void>;
}

export const useCapabilitiesStore = create<CapabilitiesState>()(set => ({
  selfUpdate: true,
  portableUpdate: false,
  loaded: false,

  async load() {
    try {
      const { selfUpdate, portableUpdate } = await backend.capabilities();
      set({ selfUpdate, portableUpdate, loaded: true });
    } catch (e) {
      console.warn("Reading capabilities failed:", e);
      set({ loaded: true });
    }
  }
}));
