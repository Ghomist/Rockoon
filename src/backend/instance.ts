import backend from "@/backend";
import { join } from "@/platform/path";
import { markOptionsFromDisk } from "@/stores/optionsOrigin";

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

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * 读 Database.tdb（选项 + 解锁 + 成绩）。
 * 读不出来时先重试（游戏刚退出、杀毒软件扫描时文件可能暂时被占用）；
 * 确实坏了才换成默认数据 —— 但先把坏文件另存一份 `.broken-<时间>`，成绩还有救。
 */
async function readOptionsSafely(tdbPath: string): Promise<BallanceOptions> {
  let lastError: unknown;
  for (const delay of [0, 300, 1000]) {
    if (delay) await sleep(delay);
    try {
      return await backend.readOptions(tdbPath);
    } catch (e) {
      lastError = e;
    }
  }
  console.warn(
    "Database.tdb is unreadable, replacing it with defaults:",
    lastError
  );
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const options = defaultOptions();
  try {
    // 备份成功才覆盖：备份不了就只在内存里用默认值，磁盘上的文件不动
    await backend.copy(tdbPath, `${tdbPath}.broken-${stamp}`);
    await backend.saveOptions(tdbPath, options);
  } catch (e) {
    console.warn("Backing up / resetting the broken Database.tdb failed:", e);
  }
  return options;
}

/** 检查 Ballance 文件夹并返回实例的详细信息 */
const getInstanceData = async (
  baseFolder: string
): Promise<InstanceData | null> => {
  if (!(await isGameFolder(baseFolder))) return null;

  const instance = { path: baseFolder } as InstanceData;

  const tdbPath = await join(baseFolder, "Database.tdb");

  instance.options = markOptionsFromDisk(await readOptionsSafely(tdbPath));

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
