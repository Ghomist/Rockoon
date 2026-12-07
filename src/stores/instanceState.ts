import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import backend from "@/backend";
import { join } from "@/platform/path";

const INSTANCE_STATE_DIR = ".rockoon";
const INSTANCE_STATE_FILE = "instance.json";
const LEGACY_PATCH_RECORD_DIR = "ModLoader";
const LEGACY_PATCH_RECORD_FILE = ".rockoon-patch.json";
const SAVE_DEBOUNCE_MS = 300;

export interface LegacyInstanceMigration {
  instancePath?: string;
  playtime?: number;
  lastPlayedAt?: number;
  seenPatchVersions?: Record<string, string>;
  seenResourceUpdates?: Record<string, number>;
  patchVersions?: Record<string, string>;
}

let pendingLegacyMigration: LegacyInstanceMigration | null = null;

/**
 * Stash per-instance fields read from legacy WebView localStorage so the first
 * matching instance load migrates them into `<instance>/.rockoon/instance.json`.
 */
export function setPendingLegacyInstanceMigration(
  data: LegacyInstanceMigration | null
): void {
  pendingLegacyMigration = data;
}

const defaultInstanceState = (): InstanceStateData => ({
  playtime: 0,
  lastPlayedAt: undefined,
  seenPatchVersions: {},
  seenResourceUpdates: {},
  patches: {}
});

function pickInstanceState(state: InstanceStateData): InstanceStateData {
  const out: InstanceStateData = {
    playtime:
      typeof state.playtime === "number" &&
      Number.isFinite(state.playtime) &&
      state.playtime >= 0
        ? Math.floor(state.playtime)
        : 0,
    seenPatchVersions:
      state.seenPatchVersions && typeof state.seenPatchVersions === "object"
        ? { ...state.seenPatchVersions }
        : {},
    seenResourceUpdates:
      state.seenResourceUpdates && typeof state.seenResourceUpdates === "object"
        ? { ...state.seenResourceUpdates }
        : {},
    patches:
      state.patches && typeof state.patches === "object"
        ? { ...state.patches }
        : {}
  };
  if (
    typeof state.lastPlayedAt === "number" &&
    Number.isFinite(state.lastPlayedAt) &&
    state.lastPlayedAt > 0
  ) {
    out.lastPlayedAt = state.lastPlayedAt;
  }
  return out;
}

function serializeInstanceState(state: InstanceStateData): string {
  return `${JSON.stringify(pickInstanceState(state), null, 2)}\n`;
}

async function stateFilePath(instancePath: string): Promise<string> {
  return join(instancePath, INSTANCE_STATE_DIR, INSTANCE_STATE_FILE);
}

async function readLegacyPatchRecord(
  instancePath: string
): Promise<PatchRecord> {
  try {
    const legacyPath = await join(
      instancePath,
      LEGACY_PATCH_RECORD_DIR,
      LEGACY_PATCH_RECORD_FILE
    );
    if (!(await backend.exists(legacyPath))) return {};
    const parsed: unknown = JSON.parse(await backend.readTextFile(legacyPath));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: PatchRecord = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>
    )) {
      if (value && typeof value === "object") {
        const entry = value as { tag?: unknown; at?: unknown };
        if (typeof entry.tag === "string" && entry.tag) {
          out[key] = {
            tag: entry.tag,
            at: typeof entry.at === "string" ? entry.at : ""
          };
        }
      }
    }
    return out;
  } catch (e) {
    console.warn("Failed to read legacy ModLoader/.rockoon-patch.json:", e);
    return {};
  }
}

let saveTimer: number | undefined;
let saveChain: Promise<void> = Promise.resolve();
let pendingWrite: { instancePath: string; payload: string } | null = null;

function enqueueWrite(instancePath: string, payload: string): Promise<void> {
  saveChain = saveChain.then(async () => {
    try {
      const target = await stateFilePath(instancePath);
      await backend.writeTextFile(target, payload);
    } catch (e) {
      console.warn("Failed to save .rockoon/instance.json:", e);
    }
  });
  return saveChain;
}

export function flushInstanceStateSave(): Promise<void> {
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  const job = pendingWrite;
  pendingWrite = null;
  if (job) {
    return enqueueWrite(job.instancePath, job.payload);
  }
  return saveChain;
}

function scheduleSave(instancePath: string, state: InstanceStateData): void {
  if (pendingWrite && pendingWrite.instancePath !== instancePath) {
    void flushInstanceStateSave();
  }
  pendingWrite = {
    instancePath,
    payload: serializeInstanceState(state)
  };
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(
    () => void flushInstanceStateSave(),
    SAVE_DEBOUNCE_MS
  );
}

interface InstanceStateActions {
  /** Absolute path of the instance currently hydrated in memory. */
  loadedPath: string | null;
  /** Load `<instancePath>/.rockoon/instance.json` (idempotent for same path). */
  load: (instancePath: string, force?: boolean) => Promise<void>;
  /** Persist the current instance state immediately. */
  save: () => Promise<void>;
  /** Accumulate playtime and bump lastPlayedAt for the active instance. */
  addPlaytime: (elapsedSeconds: number) => void;
  /** Dismiss a patch update version for the active instance. */
  markPatchSeen: (key: string, version: string) => void;
  /** Dismiss resource update versions for the active instance. */
  markResourceUpdatesSeen: (entries: Record<string, number>) => void;
  /** Record a Rockoon-installed patch tag for the active (or specified) instance. */
  setPatchRecord: (
    instancePath: string,
    key: string,
    tag: string
  ) => Promise<void>;
  /** Remove a patch record entry for the active (or specified) instance. */
  removePatchRecord: (instancePath: string, key: string) => Promise<void>;
  /** Read patch records for any instancePath (fast path when active). */
  readPatchRecords: (instancePath: string) => Promise<PatchRecord>;
}

export type InstanceStateStore = InstanceStateData & InstanceStateActions;

async function readInstanceFile(
  instancePath: string
): Promise<InstanceStateData | null> {
  const file = await stateFilePath(instancePath);
  if (!(await backend.exists(file))) return null;
  try {
    const raw = await backend.readTextFile(file);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return pickInstanceState({
      ...defaultInstanceState(),
      ...(parsed as Partial<InstanceStateData>)
    });
  } catch (e) {
    console.warn("Failed to parse .rockoon/instance.json:", e);
    return null;
  }
}

export const useInstanceStateStore = create<InstanceStateStore>()(
  subscribeWithSelector((set, get) => ({
    ...defaultInstanceState(),
    loadedPath: null,

    async load(instancePath, force = false) {
      if (!instancePath) return;
      const prevPath = get().loadedPath;
      if (!force && prevPath === instancePath) return;

      // Flush any unsaved writes for the previous instance before switching.
      if (prevPath && prevPath !== instancePath) {
        await flushInstanceStateSave();
      }

      const existing = await readInstanceFile(instancePath);
      if (existing) {
        set({ ...existing, loadedPath: instancePath });
        return;
      }

      // First time opening this instance with instance.json: build initial state
      // and migrate legacy ModLoader/.rockoon-patch.json + legacy localStorage.
      const next = defaultInstanceState();
      let migrated = false;

      const legacyPatches = await readLegacyPatchRecord(instancePath);
      if (Object.keys(legacyPatches).length > 0) {
        next.patches = legacyPatches;
        migrated = true;
      }

      if (
        pendingLegacyMigration &&
        (!pendingLegacyMigration.instancePath ||
          pendingLegacyMigration.instancePath.toLowerCase() ===
            instancePath.toLowerCase())
      ) {
        const leg = pendingLegacyMigration;
        pendingLegacyMigration = null;
        if (typeof leg.playtime === "number" && leg.playtime > 0) {
          next.playtime = Math.floor(leg.playtime);
          migrated = true;
        }
        if (typeof leg.lastPlayedAt === "number" && leg.lastPlayedAt > 0) {
          next.lastPlayedAt = leg.lastPlayedAt;
          migrated = true;
        }
        if (
          leg.seenPatchVersions &&
          Object.keys(leg.seenPatchVersions).length > 0
        ) {
          next.seenPatchVersions = { ...leg.seenPatchVersions };
          migrated = true;
        }
        if (
          leg.seenResourceUpdates &&
          Object.keys(leg.seenResourceUpdates).length > 0
        ) {
          next.seenResourceUpdates = { ...leg.seenResourceUpdates };
          migrated = true;
        }
        if (leg.patchVersions) {
          for (const [key, tag] of Object.entries(leg.patchVersions)) {
            if (typeof tag === "string" && tag && !next.patches[key]) {
              next.patches[key] = { tag, at: "" };
              migrated = true;
            }
          }
        }
      }

      const normalized = pickInstanceState(next);
      set({ ...normalized, loadedPath: instancePath });
      if (migrated) {
        await enqueueWrite(instancePath, serializeInstanceState(normalized));
      }
    },

    async save() {
      const path = get().loadedPath;
      if (!path) return;
      pendingWrite = null;
      if (saveTimer !== undefined) {
        window.clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      await enqueueWrite(path, serializeInstanceState(get()));
    },

    addPlaytime(elapsedSeconds) {
      if (elapsedSeconds <= 0) return;
      const path = get().loadedPath;
      set(prev => ({
        playtime: prev.playtime + elapsedSeconds,
        lastPlayedAt: Date.now()
      }));
      if (path) scheduleSave(path, get());
    },

    markPatchSeen(key, version) {
      const path = get().loadedPath;
      set(prev => ({
        seenPatchVersions: {
          ...prev.seenPatchVersions,
          [key]: version
        }
      }));
      if (path) scheduleSave(path, get());
    },

    markResourceUpdatesSeen(entries) {
      const path = get().loadedPath;
      set(prev => ({
        seenResourceUpdates: {
          ...prev.seenResourceUpdates,
          ...entries
        }
      }));
      if (path) scheduleSave(path, get());
    },

    async setPatchRecord(instancePath, key, tag) {
      const entry: PatchRecordEntry = { tag, at: new Date().toISOString() };
      if (get().loadedPath === instancePath) {
        set(prev => ({
          patches: { ...prev.patches, [key]: entry }
        }));
        await get().save();
        return;
      }
      const existing =
        (await readInstanceFile(instancePath)) ?? defaultInstanceState();
      if (Object.keys(existing.patches).length === 0) {
        existing.patches = await readLegacyPatchRecord(instancePath);
      }
      existing.patches[key] = entry;
      await enqueueWrite(instancePath, serializeInstanceState(existing));
    },

    async removePatchRecord(instancePath, key) {
      if (get().loadedPath === instancePath) {
        if (!(key in get().patches)) return;
        const nextPatches = { ...get().patches };
        Reflect.deleteProperty(nextPatches, key);
        set({ patches: nextPatches });
        await get().save();
        return;
      }
      const existing = await readInstanceFile(instancePath);
      if (!existing || !(key in existing.patches)) return;
      Reflect.deleteProperty(existing.patches, key);
      await enqueueWrite(instancePath, serializeInstanceState(existing));
    },

    async readPatchRecords(instancePath) {
      if (get().loadedPath === instancePath) {
        return get().patches;
      }
      const existing = await readInstanceFile(instancePath);
      if (existing) return existing.patches;
      return readLegacyPatchRecord(instancePath);
    }
  }))
);
