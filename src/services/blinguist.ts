import { join } from "@tauri-apps/api/path";
import backend from "@/backend";
import { importFromUrl } from "@/services/brp";
import { hubUrl } from "@/services/hub";

/**
 * BLinguist（多语言 mod）的首页快捷设置。
 *
 * mod 文件在 `ModLoader/Mods/BLinguist.*`，配置在 `ModLoader/Configs/BLinguist.cfg`：
 * `Core` 分区的 `B Enable` 是总开关，`S Language` 是显示语言。这里只认中 / 英两种，
 * 其它语言（用户手改的）原样显示、不去动它。
 */

/** 下载站上 BLinguist 的资源 id */
const PACKAGE_ID = 24;
const MOD_NAME = "blinguist";

export type LinguistLanguage = "Chinese" | "English";
/** `off` = 装了但没启用；其它字符串 = 配置里写的是中英以外的语言 */
export type LinguistState = "off" | LinguistLanguage | (string & {});

export const LINGUIST_LANGUAGES: LinguistLanguage[] = ["Chinese", "English"];

/** 按启动器的界面语言挑一个 */
export const linguistLanguageFor = (uiLanguage: string): LinguistLanguage =>
  uiLanguage.startsWith("zh") ? "Chinese" : "English";

const modsDir = (instancePath: string) =>
  join(instancePath, "ModLoader", "Mods");
const configsDir = (instancePath: string) =>
  join(instancePath, "ModLoader", "Configs");
const cfgPath = async (instancePath: string) =>
  join(await configsDir(instancePath), "BLinguist.cfg");

/** 找实例里的 BLinguist（含被禁用的 `.disable`），没有返回 null */
export async function findBLinguist(
  instancePath: string
): Promise<{ name: string; disabled: boolean } | null> {
  try {
    const files = await backend.list(await modsDir(instancePath), [
      "bmod",
      "bmodp",
      "zip"
    ]);
    const file = files.find(
      f => f.name.toLowerCase().split(".")[0] === MOD_NAME
    );
    if (!file) return null;
    return {
      name: file.name,
      disabled: file.name.toLowerCase().endsWith(".disable")
    };
  } catch {
    return null;
  }
}

const coreEntry = (cfg: ModConfig, name: string) =>
  (cfg.entries.Core ?? []).find(e => e.name === name);

/** 读当前状态；还没有配置文件（装了但没进过游戏）时当作没启用 */
export async function readLinguistState(
  instancePath: string
): Promise<LinguistState> {
  let cfg: ModConfig;
  try {
    cfg = await backend.readModConfig(await cfgPath(instancePath));
  } catch {
    return "off";
  }
  if (coreEntry(cfg, "Enable")?.value !== "1") return "off";
  const language = coreEntry(cfg, "Language")?.value ?? "";
  return (
    LINGUIST_LANGUAGES.find(l => l.toLowerCase() === language.toLowerCase()) ??
    language
  );
}

/** 写回配置：其它分区（字体等）不动，缺的项补上 */
export async function writeLinguistState(
  instancePath: string,
  state: "off" | LinguistLanguage
): Promise<void> {
  const path = await cfgPath(instancePath);
  if (!(await backend.exists(path))) {
    // 还没生成过配置（装了但没进过游戏）：照 BML 的格式写一份最小的，进游戏后 mod 会补全其余项
    await backend.mkdir(await configsDir(instancePath));
    await backend.writeTextFile(
      path,
      [
        "# Configuration File for Mod: Ballance Linguist",
        "",
        "# Core settings for BLinguist",
        "Core {",
        "",
        "\t# Globally enable BLinguist",
        `\tB Enable ${state === "off" ? 0 : 1}`,
        "",
        "\t# Display Language",
        `\tS Language ${state === "off" ? "Chinese" : state}`,
        "",
        "}",
        ""
      ].join("\n")
    );
    return;
  }

  const cfg = await backend.readModConfig(path);
  // 分区没登记时后端写文件会整段跳过它
  if (cfg.categories.Core === undefined) cfg.categories.Core = "";
  if (!cfg.entries.Core) cfg.entries.Core = [];
  const set = (name: string, datatype: string, value: string) => {
    const entry = coreEntry(cfg, name);
    if (entry) entry.value = value;
    else cfg.entries.Core.push({ name, description: "", datatype, value });
  };
  set("Enable", "B", state === "off" ? "0" : "1");
  // 关掉时不动语言，下次打开还是原来那个
  if (state !== "off") set("Language", "S", state);
  await backend.saveModConfig(path, cfg);
}

/** 被禁用的 mod 文件重新启用（选了语言却没加载，用户会以为没生效） */
export async function enableBLinguistFile(
  instancePath: string,
  fileName: string
): Promise<void> {
  await backend.enable(await modsDir(instancePath), fileName);
}

/** 从下载站装 BLinguist，装好后按界面语言启用。返回是否装上了 */
export async function installBLinguist(
  instancePath: string,
  uiLanguage: string
): Promise<boolean> {
  const outcome = await importFromUrl(
    hubUrl(`/packages/${PACKAGE_ID}/download`),
    undefined,
    { title: "BLinguist" }
  );
  if (outcome !== "done") return false;
  await writeLinguistState(instancePath, linguistLanguageFor(uiLanguage));
  return true;
}
