import { create } from "zustand";
import backend from "@/backend";
import { useAppStore } from "./app";
import { usePrefStore } from "./pref";
import { join } from "@/platform/path";
import { blockedWhileRunning, flushOptionsSave } from "./options";

const PROFILE_DIR = ".rockoon";
const PROFILE_FILE = "profiles.json";

/** Resource dirs whose disable-state we capture per-profile. */
const RESOURCE_DIRS: { dir: string; exts: string[] }[] = [
  { dir: "ModLoader/Maps", exts: ["cmo", "nmo"] },
  { dir: "ModLoader/Mods", exts: ["bmod", "bmodp", "zip"] },
  { dir: "BuildingBlocks", exts: ["dll"] }
];
const MODCFG_DIR = "ModLoader/Configs";
const MODCFG_EXTS = ["cfg", "ini"];

const genId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const profilesFilePath = (instancePath: string) =>
  join(instancePath, PROFILE_DIR, PROFILE_FILE);

const playerIniPath = (instancePath: string) =>
  join(instancePath, "Bin", "Player.ini");

interface ProfilesState {
  index: ProfileIndex;
  profiles: () => Profile[];
  currentProfile: () => Profile | undefined;
  load: () => Promise<void>;
  save: () => Promise<void>;
  ensureDefaultProfile: () => Promise<void>;
  /** 切换配置；游戏运行中会被拒绝，返回 false */
  switchProfile: (id: string) => Promise<boolean>;
  createProfile: (name: string) => Promise<Profile>;
  deleteProfile: (id: string) => Promise<boolean>;
  renameProfile: (id: string, name: string) => Promise<void>;
  captureCurrentState: () => Promise<{
    disabledFiles: string[];
    gameOptions: ProfileGameOptions;
    launchConfig: BallanceLaunchConfig | undefined;
    modConfigs: Record<string, ModConfig>;
  }>;
  enumerateDisabled: (
    absDir: string,
    logicalPrefix: string,
    exts: string[]
  ) => Promise<string[]>;
  captureModConfigs: (
    instancePath: string
  ) => Promise<Record<string, ModConfig>>;
  applyState: (profile: Profile) => Promise<void>;
  /** 把当前磁盘状态存回当前配置（切换 / 新建之前调用，免得丢掉最近的改动） */
  snapshotCurrentProfile: () => Promise<void>;
  /** 应用完配置后：选项落盘、重新读实例、通知各页面刷新 */
  reloadAfterApply: () => Promise<void>;
  toggleFile: (logical: string, enable: boolean) => Promise<void>;
}

const emptyIndex: ProfileIndex = { profiles: [], currentId: "" };

export const useProfilesStore = create<ProfilesState>((set, get) => ({
  index: emptyIndex,

  profiles: () => get().index.profiles,
  currentProfile: () =>
    get().index.profiles.find(p => p.id === get().index.currentId),

  /** Read .rockoon/profiles.json from disk; create default if missing/corrupt. */
  async load() {
    const instancePath = usePrefStore.getState().instancePath;
    if (!instancePath) return;

    const file = await profilesFilePath(instancePath);
    let parsed: ProfileIndex | undefined;
    if (await backend.exists(file)) {
      let text: string;
      try {
        text = await backend.readTextFile(file);
      } catch (e) {
        // 读不了（被占用等）不等于没有：别拿默认配置去覆盖它，这次先不加载
        console.warn("Cannot read profiles.json, leaving it untouched:", e);
        set({ index: { ...emptyIndex, profiles: [] } });
        return;
      }
      try {
        parsed = JSON.parse(text) as ProfileIndex;
      } catch (e) {
        // 损坏：当作没有，但先把原文件改名留着（下面会重建 profiles.json）
        console.warn("profiles.json is corrupt, keeping a copy:", e);
        const stamp = new Date()
          .toISOString()
          .replace(/[-:T]/g, "")
          .slice(0, 14);
        await backend
          .rename(file, `${file}.broken-${stamp}`)
          .catch(err =>
            console.warn("Keeping corrupt profiles.json failed:", err)
          );
      }
    }

    // 整体替换而不是「读到了才更新」：换游戏目录后文件缺失/损坏意味着「这个游戏
    // 还没有任何配置」。把上一个游戏的列表留在内存里，既会显示错配置，也会在
    // 下一次 save() 时把旧列表写进新游戏目录（配置串味）。
    set({
      index: parsed?.profiles?.length ? parsed : { ...emptyIndex, profiles: [] }
    });

    const { index } = get();
    if (!index.profiles.length) {
      await get().ensureDefaultProfile();
    } else if (!index.profiles.some(p => p.id === index.currentId)) {
      set({
        index: { ...index, currentId: index.profiles[0].id }
      });
    }
  },

  async save() {
    const instancePath = usePrefStore.getState().instancePath;
    // 没加载成功（列表为空）时绝不写：否则会用空列表盖掉磁盘上读不了的那份
    if (!instancePath || !get().index.profiles.length) return;
    await backend.writeTextFile(
      await profilesFilePath(instancePath),
      `${JSON.stringify(get().index, null, 2)}\n`
    );
  },

  /** Create a default profile from the current disk state. */
  async ensureDefaultProfile() {
    const snapshot = await get().captureCurrentState();
    const profile: Profile = {
      id: genId(),
      name: "Default",
      createdAt: Date.now(),
      ...snapshot
    };
    set({
      index: { profiles: [profile], currentId: profile.id }
    });
    await get().save();
  },

  /** Switch profiles: snapshot outgoing, then apply target state to disk. */
  async switchProfile(id) {
    const { index } = get();
    if (id === index.currentId) return true;
    const target = index.profiles.find(p => p.id === id);
    if (!target) return false;
    // 游戏退出时会覆写 Database.tdb 与 mod 配置：运行中切换会被它冲掉
    if (blockedWhileRunning()) return false;

    await get().snapshotCurrentProfile();
    await get().applyState(target);
    set({ index: { ...get().index, currentId: id } });
    await get().save();
    await get().reloadAfterApply();
    return true;
  },

  async snapshotCurrentProfile() {
    const outgoing = get().currentProfile();
    if (!outgoing) return;
    const snapshot = await get().captureCurrentState();
    const { index } = get();
    set({
      index: {
        ...index,
        profiles: index.profiles.map(p =>
          p.id === outgoing.id ? { ...p, ...snapshot } : p
        )
      }
    });
  },

  async reloadAfterApply() {
    // applyState 改了选项：先等它写进 Database.tdb，再从磁盘重读实例
    await flushOptionsSave();
    await get().load();
    const instancePath = usePrefStore.getState().instancePath;
    if (instancePath) await useAppStore.getState().loadInstance(instancePath);
    useAppStore.getState().triggerRefresh();
  },

  /** Snapshot current disk state as a new profile, mark as current. */
  async createProfile(name) {
    // 新配置从当前状态复制而来；旧配置也先存一下当前状态，切回去时不丢最近的改动
    await get().snapshotCurrentProfile();
    const snapshot = await get().captureCurrentState();
    const profile: Profile = {
      id: genId(),
      name,
      createdAt: Date.now(),
      ...snapshot
    };
    const { index } = get();
    set({
      index: {
        profiles: [...index.profiles, profile],
        currentId: profile.id
      }
    });
    await get().save();
    return profile;
  },

  async deleteProfile(id) {
    const { index } = get();
    if (index.profiles.length <= 1) return false; // keep at least one
    const next = index.profiles.filter(p => p.id !== id);
    let newCurrentId = index.currentId;
    const switched = index.currentId === id;
    if (switched) {
      if (blockedWhileRunning()) return false;
      newCurrentId = next[0].id;
      await get().applyState(next[0]);
    }
    set({ index: { profiles: next, currentId: newCurrentId } });
    await get().save();
    if (switched) await get().reloadAfterApply();
    return true;
  },

  async renameProfile(id, name) {
    const { index } = get();
    set({
      index: {
        ...index,
        profiles: index.profiles.map(p => (p.id === id ? { ...p, name } : p))
      }
    });
    await get().save();
  },

  /** Snapshot current disk state (without id/name/createdAt). */
  async captureCurrentState() {
    const instancePath = usePrefStore.getState().instancePath!;
    const app = useAppStore.getState();

    const disabledFiles: string[] = [];
    for (const { dir, exts } of RESOURCE_DIRS) {
      const absDir = await join(instancePath, ...dir.split("/"));
      disabledFiles.push(...(await get().enumerateDisabled(absDir, dir, exts)));
    }

    const gameOptions = {} as ProfileGameOptions;
    if (app.selectedInstanceData) {
      const o = app.selectedInstanceData.options;
      gameOptions.volume = o.volume;
      gameOptions.syncToScreen = o.syncToScreen;
      gameOptions.keyForward = o.keyForward;
      gameOptions.keyBackward = o.keyBackward;
      gameOptions.keyLeft = o.keyLeft;
      gameOptions.keyRight = o.keyRight;
      gameOptions.keyRotateCam = o.keyRotateCam;
      gameOptions.keyLiftCam = o.keyLiftCam;
      gameOptions.invertCamRotation = o.invertCamRotation;
      gameOptions.cloudLayer = o.cloudLayer;
      gameOptions.lastPlayer = o.lastPlayer;
    }

    let launchConfig: BallanceLaunchConfig | undefined;
    try {
      launchConfig = await backend.readLaunchConfig(
        await playerIniPath(instancePath)
      );
    } catch {
      // no Player.ini: leave empty
    }

    const modConfigs = await get().captureModConfigs(instancePath);
    return { disabledFiles, gameOptions, launchConfig, modConfigs };
  },

  /** Recursively enumerate logical paths of disabled files under a dir. */
  async enumerateDisabled(absDir, logicalPrefix, exts) {
    const result: string[] = [];
    let files: ManagedFile[] = [];
    try {
      files = await backend.list(absDir, exts);
    } catch {
      return result;
    }
    for (const f of files) {
      if (f.name.endsWith(".disable")) {
        const logical = f.name.slice(0, -".disable".length);
        result.push(`${logicalPrefix}/${logical}`);
      }
    }

    let dirs: string[] = [];
    try {
      dirs = await backend.listDirs(absDir);
    } catch {
      // ignore
    }
    for (const d of dirs) {
      const baseName = d.split(/[\\/]/).pop()!;
      result.push(
        ...(await get().enumerateDisabled(
          d,
          `${logicalPrefix}/${baseName}`,
          exts
        ))
      );
    }
    return result;
  },

  async captureModConfigs(instancePath) {
    const result: Record<string, ModConfig> = {};
    const cfgDir = await join(instancePath, ...MODCFG_DIR.split("/"));
    let files: ManagedFile[] = [];
    try {
      files = await backend.list(cfgDir, MODCFG_EXTS);
    } catch {
      return result;
    }
    for (const f of files) {
      try {
        result[f.name] = await backend.readModConfig(
          await join(cfgDir, f.name)
        );
      } catch {
        // skip unreadable
      }
    }
    return result;
  },

  /** Apply a profile's state to disk. */
  async applyState(profile) {
    const instancePath = usePrefStore.getState().instancePath!;

    // 1. Sync disabled set: diff, toggle as needed.
    const currentDisabled = new Set<string>();
    for (const { dir, exts } of RESOURCE_DIRS) {
      const absDir = await join(instancePath, ...dir.split("/"));
      for (const f of await get().enumerateDisabled(absDir, dir, exts)) {
        currentDisabled.add(f);
      }
    }
    // 逐个容错：配置里记着的文件可能已经被删 / 改名，跳过它，别让切换停在一半
    const toggle = async (logical: string, enable: boolean) => {
      try {
        await get().toggleFile(logical, enable);
      } catch (e) {
        console.warn(
          `Profile: cannot ${enable ? "enable" : "disable"} ${logical}:`,
          e
        );
      }
    };
    const targetDisabled = new Set(profile.disabledFiles);
    for (const logical of currentDisabled) {
      if (!targetDisabled.has(logical)) await toggle(logical, true);
    }
    for (const logical of targetDisabled) {
      if (!currentDisabled.has(logical)) await toggle(logical, false);
    }

    // 2. Game options: merge subset (keep levelLock/highscores) into a *new*
    //    object — the write-back watcher only reacts to a changed reference.
    const app = useAppStore.getState();
    // 老配置可能没存过选项（创建时实例还没加载）：没有就不动
    if (app.selectedInstanceData && profile.gameOptions?.keyForward != null) {
      const o = structuredClone(app.selectedInstanceData.options);
      const g = profile.gameOptions;
      o.volume = g.volume;
      o.syncToScreen = g.syncToScreen;
      o.keyForward = g.keyForward;
      o.keyBackward = g.keyBackward;
      o.keyLeft = g.keyLeft;
      o.keyRight = g.keyRight;
      o.keyRotateCam = g.keyRotateCam;
      o.keyLiftCam = g.keyLiftCam;
      o.invertCamRotation = g.invertCamRotation;
      o.cloudLayer = g.cloudLayer;
      o.lastPlayer = g.lastPlayer;
      useAppStore.setState({
        selectedInstanceData: { ...app.selectedInstanceData, options: o }
      });
    }

    // 3. Launch config
    if (profile.launchConfig) {
      try {
        await backend.saveLaunchConfig(
          await playerIniPath(instancePath),
          profile.launchConfig
        );
      } catch {
        // no Player.ini: ignore
      }
    }

    // 4. Mod configs
    if (profile.modConfigs) {
      const cfgDir = await join(instancePath, ...MODCFG_DIR.split("/"));
      for (const [fileName, cfg] of Object.entries(profile.modConfigs)) {
        try {
          await backend.saveModConfig(await join(cfgDir, fileName), cfg);
        } catch {
          // skip
        }
      }
    }
  },

  /** Toggle enable/disable for a file by its logical path. */
  async toggleFile(logical, enable) {
    const instancePath = usePrefStore.getState().instancePath!;
    const parts = logical.split("/");
    const fileName = parts.pop()!;
    const relDir = parts.join("/");
    const absDir = relDir
      ? await join(instancePath, ...relDir.split("/"))
      : instancePath;
    if (enable) await backend.enable(absDir, `${fileName}.disable`);
    else await backend.disable(absDir, fileName);
  }
}));
