import backend from "@/backend";
import { join } from "@tauri-apps/api/path";

/** 认成 Ballance 游戏目录要有的文件 / 文件夹 */
const GAME_FILES = [
  "Bin/Player.exe",
  "BuildingBlocks",
  "3D Entities",
  "base.cmo",
  "Database.tdb"
];

const isGameFolder = async (baseFolder: string): Promise<boolean> => {
  const found = await Promise.all(
    GAME_FILES.map(async rel => backend.exists(await join(baseFolder, rel)))
  );
  return found.every(Boolean);
};
const defaultOptions = (): BallanceOptions => ({
  volume: 1,
  syncToScreen: false,
  keyForward: 68,
  keyBackward: 69,
  keyLeft: 70,
  keyRight: 71,
  keyRotateCam: 39,
  keyLiftCam: 53,
  invertCamRotation: false,
  cloudLayer: true,
  lastPlayer: "Mr. Default",
  levelLock: Array.from({ length: 12 }, (_, level) => level === 0),
  highscores: Array.from({ length: 13 }, () =>
    Array.from({ length: 10 }, () => ({ player: "Mr. Default", score: 0 }))
  )
});

/** 检查 Ballance 文件夹并返回实例的详细信息 */
const getInstanceData = async (
  baseFolder: string
): Promise<InstanceData | null> => {
  if (!(await isGameFolder(baseFolder))) return null;

  const instance = { path: baseFolder } as InstanceData;

  const tdbPath = await join(baseFolder, "Database.tdb");

  try {
    instance.options = await backend.readOptions(tdbPath);
  } catch {
    // 写入默认配置
    console.warn("Failed to read options, writing default options");
    instance.options = defaultOptions();
    backend.saveOptions(tdbPath, instance.options);
  }

  // Player / BML / BML+ 及版本都读自文件本身（Rust ballance/components.rs）
  const { player, bml, bmlp } = await backend.gameComponents(baseFolder);
  // 两种加载器可能同时在（如 BML 已 .disable、BML+ 在用）：启用中的那个优先
  const loader = bmlp?.enabled || (!bml?.enabled && bmlp) ? bmlp : bml;
  instance.modLoaderType = !loader ? "none" : loader === bmlp ? "bmlp" : "bml";
  instance.modLoaderEnabled = !!(bml?.enabled || bmlp?.enabled);
  instance.modLoaderVersion = loader?.version ?? undefined;

  instance.playerType = player.newPlayer ? "new" : "original";
  instance.playerVersion = player.version ?? undefined;
  instance.playerRenderOptions = player.renderOptions;

  return instance;
};

async function installRockoonMod(instance: InstanceData) {
  const modPath = await join(
    instance.path,
    "ModLoader",
    "Mods",
    "RockoonIO.bmodp"
  );
  await backend.installRockoonMod(modPath);
}

/**
 * 启动器自己所在的文件夹是不是一个 Ballance 安装（绿色版：游戏和启动器摆在一起）。
 * 不是游戏目录、或者拿不到启动器路径，都返回 null —— 不改任何东西。
 */
async function getAdjacentInstance(): Promise<InstanceData | null> {
  try {
    const dir = await backend.appDir();
    return await getInstanceData(dir);
  } catch (e) {
    console.warn(
      "Probing the launcher folder for a Ballance install failed:",
      e
    );
    return null;
  }
}

export const instanceBackend = {
  getInstanceData,
  getAdjacentInstance,
  installRockoonMod
};
