import backend from "@/backend";
import { t } from "@/i18n";
import { join } from "@/platform/path";
import { importFromFile } from "@/services/brp";
import { askSkyTarget } from "@/services/sky";
import { useAppStore } from "@/stores/app";
import { dialog, message } from "@/utils/ui/feedback";

type DirectKind = "map" | "mod" | "sky" | "texture" | "sound";

const SKY_FILE_RE = /^Sky_([A-MX])_(Front|Back|Left|Right|Down|Up)\.bmp$/i;

const DIRECT_TARGET: Record<
  DirectKind,
  { segments: string[]; labelKey: string; displayTarget: string }
> = {
  map: {
    segments: ["ModLoader", "Maps"],
    labelKey: "brp.category.map",
    displayTarget: "ModLoader/Maps/"
  },
  mod: {
    segments: ["ModLoader", "Mods"],
    labelKey: "brp.category.mod",
    displayTarget: "ModLoader/Mods/"
  },
  sky: {
    segments: ["Textures", "Sky"],
    labelKey: "brp.category.sky",
    displayTarget: "Textures/Sky/"
  },
  texture: {
    segments: ["Textures"],
    labelKey: "brp.category.texture",
    displayTarget: "Textures/"
  },
  sound: {
    segments: ["Sounds"],
    labelKey: "brp.category.sound",
    displayTarget: "Sounds/"
  }
};

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const extOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
};

function classifyDroppedFile(
  path: string
): { kind: "package" } | { kind: DirectKind; skyLetter?: string } | null {
  const name = baseName(path);
  const ext = extOf(name);
  if (ext === "brp" || ext === "zip") return { kind: "package" };
  if (ext === "nmo" || ext === "cmo") return { kind: "map" };
  if (ext === "bmod" || ext === "bmodp") return { kind: "mod" };
  if (ext === "wav") return { kind: "sound" };
  if (ext === "bmp") {
    const m = name.match(SKY_FILE_RE);
    if (m) return { kind: "sky", skyLetter: m[1].toUpperCase() };
    return { kind: "texture" };
  }
  if (ext === "tga" || ext === "avi") return { kind: "texture" };
  return null;
}

/** 目标位置已有同名文件时问一句：覆盖 / 跳过这些（关掉弹窗 = 跳过） */
function askOverwrite(names: string[]): Promise<boolean> {
  const shown = names.slice(0, 8).join("、");
  const more =
    names.length > 8
      ? t("dropImport.andMore", { count: names.length - 8 })
      : "";
  return new Promise(resolve => {
    dialog.warning({
      title: t("dropImport.overwriteTitle"),
      content: t("dropImport.overwriteContent", {
        count: names.length,
        files: shown + more
      }),
      positiveText: t("dropImport.overwrite"),
      negativeText: t("dropImport.skipExisting"),
      onPositiveClick: () => resolve(true),
      onNegativeClick: () => resolve(false),
      onClose: () => resolve(false)
    });
  });
}

/**
 * 拖进窗口的文件：自动按扩展名/命名识别类型并导入到当前游戏实例。
 * - `.brp` / `.zip` → BRP 资源包管线
 * - `.nmo` / `.cmo` → `ModLoader/Maps/`
 * - `.bmod` / `.bmodp` → `ModLoader/Mods/`
 * - `Sky_<A-M|X>_<方向>.bmp` → `Textures/Sky/`（占位 `X` 会先问装到哪一关）
 * - 其它 `.bmp` / `.tga` / `.avi` → `Textures/`
 * - `.wav` → `Sounds/`
 */
export async function importDroppedFiles(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const instance = useAppStore.getState().selectedInstanceData;
  if (!instance) {
    message.error(t("brp.error.noInstance"));
    return;
  }

  const packages: string[] = [];
  const direct: { path: string; kind: DirectKind; skyLetter?: string }[] = [];
  const unsupported: string[] = [];

  for (const p of paths) {
    const cls = classifyDroppedFile(p);
    if (!cls) unsupported.push(baseName(p));
    else if (cls.kind === "package") packages.push(p);
    else direct.push({ path: p, kind: cls.kind, skyLetter: cls.skyLetter });
  }

  if (packages.length === 0 && direct.length === 0) {
    message.warning(t("dropImport.unsupported"));
    return;
  }

  // 占位天空盒（Sky_X_*.bmp）：整批只问一次装到哪一关
  let skyTarget: SkyLetter | undefined;
  const hasPlaceholderSky = direct.some(
    item => item.kind === "sky" && item.skyLetter === "X"
  );
  if (hasPlaceholderSky) {
    const chosen = await askSkyTarget();
    if (chosen === null) {
      // 用户取消了天空盒安装：跳过占位天空盒，其余文件照常导入
    } else {
      skyTarget = chosen;
    }
  }

  const importedCounts = new Map<DirectKind, number>();
  const failed: string[] = [];

  // 先算好每个文件要去哪：同名文件已存在的要先问用户（以前是直接覆盖）
  const planned: {
    item: (typeof direct)[number];
    name: string;
    target: string;
  }[] = [];
  for (const item of direct) {
    if (item.kind === "sky" && item.skyLetter === "X" && !skyTarget) {
      continue;
    }
    let name = baseName(item.path);
    if (
      item.kind === "sky" &&
      item.skyLetter === "X" &&
      skyTarget &&
      skyTarget !== "X"
    ) {
      name = name.replace(/^Sky_X_/i, `Sky_${skyTarget}_`);
    }
    const spec = DIRECT_TARGET[item.kind];
    const targetDir = await join(instance.path, ...spec.segments);
    planned.push({ item, name, target: await join(targetDir, name) });
  }
  const existing = new Set<string>();
  for (const p of planned) {
    if (await backend.exists(p.target)) existing.add(p.target);
    else if (await backend.exists(`${p.target}.disable`)) {
      // 被禁用的同名资源：覆盖它本身并保持禁用，不另起一份启用的
      p.target = `${p.target}.disable`;
      existing.add(p.target);
    }
  }
  const overwrite =
    existing.size === 0 ||
    (await askOverwrite(
      planned.filter(p => existing.has(p.target)).map(p => p.name)
    ));

  for (const { item, name, target: targetPath } of planned) {
    if (!overwrite && existing.has(targetPath)) continue;
    try {
      await backend.copy(item.path, targetPath);
      importedCounts.set(item.kind, (importedCounts.get(item.kind) ?? 0) + 1);
    } catch (e) {
      console.error("Drop import failed:", item.path, e);
      failed.push(name);
    }
  }

  if (importedCounts.size > 0) {
    useAppStore.getState().triggerRefresh();
    const parts: string[] = [];
    for (const [kind, count] of importedCounts) {
      const spec = DIRECT_TARGET[kind];
      parts.push(
        t("dropImport.item", {
          count,
          category: t(spec.labelKey),
          target: spec.displayTarget
        })
      );
    }
    message.success(t("dropImport.success", { summary: parts.join("；") }));
  }

  if (failed.length > 0) {
    message.error(t("dropImport.failed", { files: failed.join(", ") }));
  }

  if (unsupported.length > 0) {
    message.warning(t("dropImport.skipped", { files: unsupported.join(", ") }));
  }

  for (const pkg of packages) {
    await importFromFile(pkg);
  }
}
