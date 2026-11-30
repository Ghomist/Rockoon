import backend from "@/backend";
import { join } from "@tauri-apps/api/path";

type ChecklistDesc = {
  name: string;
  validator?: (file: { size: number }) => boolean;
};
/** 检查清单 */
const checklists: {
  [key: string]: (string | string[] | ChecklistDesc | ChecklistDesc[])[];
} = {
  ballance: [
    "Bin/Player.exe",
    "BuildingBlocks/",
    "3D Entities/",
    "base.cmo",
    "Database.tdb"
  ],
  bml: [
    ["BuildingBlocks/BML.dll", "BuildingBlocks/BML.dll.disable"],
    "ModLoader/"
  ],
  bmlp: [
    ["BuildingBlocks/BMLPlus.dll", "BuildingBlocks/BMLPlus.dll.disable"],
    "ModLoader/"
  ],
  newPlayer: [
    {
      name: "Bin/Player.exe",
      validator: ({ size }) => {
        // Ballance 原版 Player 大小，新版 Player 大小必小于此值
        return size !== 155648;
      }
    }
  ]
};
type ChecklistType = keyof typeof checklists;

/** 检查清单上的所有文件是否存在 */
const checkFiles = async (
  baseFolder: string,
  checklist: ChecklistType
): Promise<Set<string> | null> => {
  const fileSet = new Set<string>();

  // 校验函数
  const check = async (target: string | ChecklistDesc) => {
    let valid = true;
    // 如果是字符串，统一转换为对象
    if (typeof target === "string") target = { name: target };
    // 检查文件是否存在
    const file = await join(baseFolder, target.name);
    valid = await backend.exists(file);
    // 如果有校验器，执行校验
    if (valid && target.validator) {
      const size = await backend.size(file);
      valid = target.validator({ size });
    }
    // 校验成功，添加到文件集合
    if (valid) fileSet.add(target.name);
    return valid;
  };

  // 执行校验
  for (const target of checklists[checklist]) {
    // 如果是数组，表示多个文件
    if (Array.isArray(target)) {
      // 检查多个文件，只要有一个存在即可
      const results = await Promise.all(target.map(item => check(item)));
      if (!results.some(x => x)) {
        return null;
      }
    } else {
      // 检查单个文件
      if (!(await check(target))) {
        return null;
      }
    }
  }

  return fileSet;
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
  const ballanceFiles = await checkFiles(baseFolder, "ballance");
  if (!ballanceFiles) return null;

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

  const bml = await checkFiles(baseFolder, "bml");
  const bmlp = await checkFiles(baseFolder, "bmlp");
  // 两种加载器可能同时在（如 BML 已 .disable、BML+ 在用）：启用中的那个优先
  const bmlOn = !!bml?.has("BuildingBlocks/BML.dll");
  const bmlpOn = !!bmlp?.has("BuildingBlocks/BMLPlus.dll");
  instance.modLoaderType =
    bmlpOn || (!bmlOn && bmlp) ? "bmlp" : bml ? "bml" : "none";
  instance.modLoaderEnabled = bmlOn || bmlpOn;

  const newPlayer = await checkFiles(baseFolder, "newPlayer");
  instance.playerType = newPlayer ? "new" : "original";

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
