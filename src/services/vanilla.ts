import backend, { type VanillaFileState, type VanillaGroup } from "@/backend";
import { t } from "@/i18n";
import { importFromUrl } from "@/services/brp";
import { hubUrl } from "@/services/hub";

/**
 * 原版素材：校验在 Rust（`commands/vanilla.rs`，只内置 hash 清单），恢复从下载站装原版补丁包。
 *
 * 每组对应下载站上的一个原版资源（都是从原版游戏原样提取、未做修改的文件）：
 * 关卡 / 机关 / 核心组件是 x-patch（内容镜像游戏根目录，装上即覆盖），
 * 材质 / 音效是对应类别的资源包，天空盒是 A ~ L 十二个 sky 包（装的时候指定关卡字母）。
 * 换了下载站上的资源 id，改这里就行。
 */
const PACKAGE_OF: Record<Exclude<VanillaGroup, "sky">, number> = {
  levels: 898,
  ph: 899,
  core: 900,
  textures: 799,
  sounds: 798
};
/** 原版天空盒 A ~ L：785 ~ 796 */
const SKY_PACKAGE_A = 785;
const SKY_LETTERS = "ABCDEFGHIJKL";

/** 界面上的顺序 */
export const VANILLA_GROUPS: VanillaGroup[] = [
  "levels",
  "ph",
  "core",
  "textures",
  "sky",
  "sounds"
];

/** 启动游戏前要校验的组：只看 3D Entities 下的 nmo（材质 / 音效 / 天空盒常被玩家主动替换，不拦启动） */
export const LAUNCH_GROUPS: VanillaGroup[] = ["levels", "ph", "core"];

export const vanillaGroupLabel = (group: VanillaGroup) =>
  t(`vanilla.groups.${group}`);

/** 校验；`groups` 为空时校验全部 */
export const verifyVanilla = (instancePath: string, groups?: VanillaGroup[]) =>
  backend.vanilla.verify(instancePath, groups);

/** 天空盒文件名里的关卡字母：`Textures/Sky/Sky_C_Back.bmp` → C */
const skyLetterOf = (path: string): SkyLetter | undefined => {
  const letter = /\/Sky_([A-L])_[^/]+$/i.exec(path)?.[1]?.toUpperCase();
  return letter as SkyLetter | undefined;
};

/**
 * 从下载站把这一组恢复成原版（走普通的资源导入，进度在「下载任务」页）。
 * `files` 是这一组里不一致的文件：天空盒只重装涉及到的关卡字母。
 * 返回是否全部装上。
 */
export async function restoreVanillaGroup(
  group: VanillaGroup,
  files: VanillaFileState[]
): Promise<boolean> {
  const title = vanillaGroupLabel(group);
  if (group !== "sky") {
    const outcome = await importFromUrl(
      hubUrl(`/packages/${PACKAGE_OF[group]}/download`),
      undefined,
      { title, quiet: true }
    );
    return outcome === "done" || outcome === "duplicate";
  }

  const letters = [
    ...new Set(files.map(f => skyLetterOf(f.path)).filter(Boolean))
  ] as SkyLetter[];
  let ok = true;
  for (const letter of letters) {
    const id = SKY_PACKAGE_A + SKY_LETTERS.indexOf(letter);
    const outcome = await importFromUrl(
      hubUrl(`/packages/${id}/download`),
      letter,
      { title: `${title} ${letter}`, quiet: true }
    );
    if (outcome === "cancelled") return false;
    ok &&= outcome === "done" || outcome === "duplicate";
  }
  return ok;
}
