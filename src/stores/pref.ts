import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import backend from "@/backend";
import { detectSystemLanguage } from "@/i18n";
import { setPendingLegacyInstanceMigration } from "./instanceState";

export const LEGACY_PREF_STORAGE_KEY = "rockoon-pref";
const SAVE_DEBOUNCE_MS = 300;

const defaultState = (): PreferenceStore => ({
  instancePath: undefined,
  hideWinWhenLaunch: true,
  killInstanceWhenExit: true,
  highscoreDefaultPlayer: "Mr. Default",
  enableBgv: true,
  backgroundBlur: 8,
  maskOpacity: 0.25,
  backgroundImage: undefined,
  backgroundType: "aurora",
  indexExpireTime: 120,
  language: detectSystemLanguage(),
  theme: "auto",
  accent: "sky",
  route: "/game",
  centerWindow: false,
  showWelcome: true,
  mapOnlyMode: true,
  levelSlot: 0,
  ingameMotd: true,
  ingameMotdContent: "Launched from Rockoon!",
  confirmLaunchMap: true,
  blenderPath: undefined,
  downloadProxyMode: "system",
  downloadProxy: "",
  downloadOriginMode: "primary"
});

/** 老版本 / 手改 config.json 时兜底，避免代理模式变成无效值 */
const normalizeProxyMode = (mode?: string): DownloadProxyMode =>
  mode === "custom" || mode === "direct" ? mode : "system";

/** 已经去掉的背景（轨道滚球）换回默认 */
const normalizeBackground = (
  type?: string
): PreferenceStore["backgroundType"] =>
  !type || type === "rolling"
    ? "aurora"
    : (type as PreferenceStore["backgroundType"]);

/** 下载站域名也兜一下，别让手改的 config.json 把地址拼空 */
const normalizeOriginMode = (mode?: string): DownloadOriginMode =>
  mode === "mirror" ? "mirror" : "primary";

/** Explicit projection so only clean global config fields are persisted to config.json. */
function pickGlobalPref(raw: Partial<PreferenceStore>): PreferenceStore {
  const dft = defaultState();
  const merged = { ...dft, ...raw };
  const out: PreferenceStore = {
    hideWinWhenLaunch: Boolean(merged.hideWinWhenLaunch),
    killInstanceWhenExit: Boolean(merged.killInstanceWhenExit),
    highscoreDefaultPlayer:
      typeof merged.highscoreDefaultPlayer === "string"
        ? merged.highscoreDefaultPlayer
        : dft.highscoreDefaultPlayer,
    enableBgv: Boolean(merged.enableBgv),
    backgroundBlur:
      typeof merged.backgroundBlur === "number" &&
      Number.isFinite(merged.backgroundBlur)
        ? merged.backgroundBlur
        : dft.backgroundBlur,
    maskOpacity:
      typeof merged.maskOpacity === "number" &&
      Number.isFinite(merged.maskOpacity)
        ? merged.maskOpacity
        : dft.maskOpacity,
    backgroundType: normalizeBackground(merged.backgroundType),
    indexExpireTime:
      typeof merged.indexExpireTime === "number" &&
      Number.isFinite(merged.indexExpireTime)
        ? merged.indexExpireTime
        : dft.indexExpireTime,
    language:
      typeof merged.language === "string" && merged.language
        ? merged.language
        : dft.language,
    theme:
      merged.theme === "light" ||
      merged.theme === "dark" ||
      merged.theme === "auto"
        ? merged.theme
        : dft.theme,
    accent: merged.accent || dft.accent,
    route:
      typeof merged.route === "string" && merged.route
        ? merged.route
        : dft.route,
    centerWindow: Boolean(merged.centerWindow),
    showWelcome: Boolean(merged.showWelcome),
    mapOnlyMode: Boolean(merged.mapOnlyMode),
    levelSlot:
      typeof merged.levelSlot === "number" && Number.isFinite(merged.levelSlot)
        ? merged.levelSlot
        : dft.levelSlot,
    ingameMotd: Boolean(merged.ingameMotd),
    ingameMotdContent:
      typeof merged.ingameMotdContent === "string"
        ? merged.ingameMotdContent
        : dft.ingameMotdContent,
    confirmLaunchMap: Boolean(merged.confirmLaunchMap),
    downloadProxyMode: normalizeProxyMode(merged.downloadProxyMode),
    downloadProxy:
      typeof merged.downloadProxy === "string" ? merged.downloadProxy : "",
    downloadOriginMode: normalizeOriginMode(merged.downloadOriginMode)
  };
  if (typeof merged.instancePath === "string" && merged.instancePath) {
    out.instancePath = merged.instancePath;
  }
  if (typeof merged.backgroundImage === "string" && merged.backgroundImage) {
    out.backgroundImage = merged.backgroundImage;
  }
  if (typeof merged.blenderPath === "string" && merged.blenderPath) {
    out.blenderPath = merged.blenderPath;
  }
  if (
    typeof merged.skippedUpdateVersion === "string" &&
    merged.skippedUpdateVersion
  ) {
    out.skippedUpdateVersion = merged.skippedUpdateVersion;
  }
  return out;
}

function serializePref(state: PreferenceStore): string {
  return `${JSON.stringify(pickGlobalPref(state), null, 2)}\n`;
}

function readLegacyLocalStorage(): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_PREF_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function clearLegacyLocalStorage(): void {
  try {
    window.localStorage.removeItem(LEGACY_PREF_STORAGE_KEY);
  } catch {
    // ignore storage access failures
  }
}

let saveTimer: number | undefined;
let saveChain: Promise<void> = Promise.resolve();
let pendingPayload: string | null = null;
let loadedFromDisk = false;

function enqueuePrefWrite(payload: string): Promise<void> {
  saveChain = saveChain.then(async () => {
    try {
      await backend.config.write(payload);
    } catch (e) {
      console.warn("Failed to save launcher config.json:", e);
    }
  });
  return saveChain;
}

export function schedulePrefSave(): void {
  if (!loadedFromDisk) return;
  pendingPayload = serializePref(usePrefStore.getState());
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(() => void flushPrefSave(), SAVE_DEBOUNCE_MS);
}

export function flushPrefSave(): Promise<void> {
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  const payload = pendingPayload;
  pendingPayload = null;
  if (payload !== null) {
    return enqueuePrefWrite(payload);
  }
  return saveChain;
}

function cancelPrefSave(): void {
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  pendingPayload = null;
}

interface PrefActions {
  /** Load global config from `<UserConfigDir>/Rockoon/config.json` (with one-time localStorage migration). */
  load: () => Promise<{ migratedFromLocalStorage: boolean }>;
  /** Persist global preferences immediately to config.json. */
  save: () => Promise<void>;
  /** Reset persisted launcher config and clear any legacy WebView storage. */
  restore: () => Promise<void>;
}

export type PrefStore = PreferenceStore & PrefActions;

export const usePrefStore = create<PrefStore>()(
  subscribeWithSelector((set, get) => ({
    ...defaultState(),

    async load() {
      let migratedFromLocalStorage = false;
      try {
        const raw = await backend.config.read();
        if (raw.trim()) {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            set(pickGlobalPref(parsed as Partial<PreferenceStore>));
            loadedFromDisk = true;
            return { migratedFromLocalStorage: false };
          }
        }
      } catch (e) {
        console.warn("Failed to load launcher config.json, falling back:", e);
      }

      // No config.json yet (or unreadable): perform one-time migration from:
      // 1) current WebView localStorage (3.0 pre-release users), or
      // 2) Tauri 2.x WebView2 LevelDB (2.x users upgrading to 3.0).
      let legacy = readLegacyLocalStorage();
      let fromLocalStorage = Boolean(legacy && Object.keys(legacy).length > 0);
      if (!fromLocalStorage) {
        try {
          const tauriRaw = await backend.config.readLegacyTauriPref();
          if (tauriRaw) {
            const parsed: unknown = JSON.parse(tauriRaw);
            if (
              parsed &&
              typeof parsed === "object" &&
              !Array.isArray(parsed)
            ) {
              legacy = parsed as Record<string, unknown>;
              console.info(
                "Migrating legacy Tauri 2.x preferences to config.json"
              );
            }
          }
        } catch (e) {
          console.warn("Legacy Tauri 2.x pref migration skipped:", e);
        }
      }

      if (legacy && Object.keys(legacy).length > 0) {
        const next = pickGlobalPref(legacy as Partial<PreferenceStore>);
        set(next);
        setPendingLegacyInstanceMigration({
          instancePath: next.instancePath,
          playtime:
            typeof legacy.playtime === "number" ? legacy.playtime : undefined,
          lastPlayedAt:
            typeof legacy.lastPlayedAt === "number"
              ? legacy.lastPlayedAt
              : undefined,
          seenPatchVersions:
            legacy.seenPatchVersions &&
            typeof legacy.seenPatchVersions === "object"
              ? (legacy.seenPatchVersions as Record<string, string>)
              : undefined,
          seenResourceUpdates:
            legacy.seenResourceUpdates &&
            typeof legacy.seenResourceUpdates === "object"
              ? (legacy.seenResourceUpdates as Record<string, number>)
              : undefined,
          patchVersions:
            legacy.patchVersions && typeof legacy.patchVersions === "object"
              ? (legacy.patchVersions as Record<string, string>)
              : undefined
        });
        loadedFromDisk = true;
        migratedFromLocalStorage = fromLocalStorage;
        await enqueuePrefWrite(serializePref(next));
      } else {
        const fresh = defaultState();
        set(fresh);
        loadedFromDisk = true;
        await enqueuePrefWrite(serializePref(fresh));
      }

      return { migratedFromLocalStorage };
    },

    async save() {
      if (!loadedFromDisk) return;
      cancelPrefSave();
      await enqueuePrefWrite(serializePref(get()));
    },

    async restore() {
      cancelPrefSave();
      const fresh = defaultState();
      try {
        window.localStorage.clear();
      } catch {
        // ignore
      }
      // Write a clean default config.json (instead of deleting it) so the next
      // reload does not re-import legacy Tauri 2.x data.
      await enqueuePrefWrite(serializePref(fresh));
      set(fresh);
      loadedFromDisk = true;
    }
  }))
);
