import { create } from "zustand";
import backend from "@/backend";

/**
 * 这份产物带了什么内置资源 / 能力（Rust `capabilities` 命令）。
 *
 * 标准版内嵌原版游戏包（约 65 MB），lite 版（`src-tauri/tauri.lite.conf.json`）不带：
 * 同一份代码出两种产物，靠**文件在不在、配置怎么写**判断，不做编译期 feature、也不删功能代码 ——
 * 标准版还要装游戏，删了就没法维护两套产物了。
 *
 * 用法：入口显不显示看这里（安装原版游戏 / 一键恢复原版素材 / 启动前的原版素材校验 / 检查更新）。
 */
interface CapabilitiesState {
  /** 有没有内置的原版游戏包（「安装原版游戏」用；lite 版没有） */
  bundledGame: boolean;
  /** 能不能校验 / 恢复原版素材（内嵌的关卡包在不在 —— 两种产物都有） */
  vanillaRestore: boolean;
  /** 能不能用更新插件自更新（lite 版没有更新源） */
  selfUpdate: boolean;
  /** 能不能换掉自己的 exe 来升级（lite 版：自己下载 + 改名 + 重启） */
  portableUpdate: boolean;
  /** 已经问过后端了（问失败也算问过：宁可按标准版显示，也别把入口藏没了） */
  loaded: boolean;
  load: () => Promise<void>;
}

export const useCapabilitiesStore = create<CapabilitiesState>()(set => ({
  // 默认按标准版：加载完成前界面是开屏，不会渲染这些入口；万一后端调用失败，
  // 保持「有」也和改动前的行为一致
  bundledGame: true,
  vanillaRestore: true,
  selfUpdate: true,
  portableUpdate: false,
  loaded: false,

  async load() {
    try {
      const { bundledGame, vanillaRestore, selfUpdate, portableUpdate } =
        await backend.capabilities();
      set({
        bundledGame,
        vanillaRestore,
        selfUpdate,
        portableUpdate,
        loaded: true
      });
    } catch (e) {
      console.warn("Reading capabilities failed:", e);
      set({ loaded: true });
    }
  }
}));
