#!/usr/bin/env node
/**
 * 版本号只有一个真源：`wails.json` 的 `info.productVersion`。
 *
 * 自动对齐：
 * - `package.json` (`version`)
 * - `build/windows/info.json` (`fixed.file_version` 与 `info.0000.ProductVersion`)
 * - `build/windows/wails.exe.manifest` (`version="<ver>.0"`)
 * - `internal/app/app.go` (`var AppVersionString = "<ver>"`)
 *
 * 用法：
 *   node scripts/sync-version.mjs          同步版本号
 *   node scripts/sync-version.mjs --check  仅检查，不一致则非 0 退出（CI 用）
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = path => join(root, path);

const check = process.argv.includes("--check");
const wails = JSON.parse(readFileSync(rel("wails.json"), "utf8"));
const version = wails?.info?.productVersion;

if (!version) {
  console.error("✖ wails.json 里没有 info.productVersion");
  process.exit(1);
}

const coreVersion = version.split("-")[0];
const quadVersion =
  coreVersion.split(".").length === 3 ? `${coreVersion}.0` : coreVersion;
const problems = [];

function syncFile(filePath, currentVal, expectedVal, applyPatch) {
  if (currentVal === expectedVal) return;
  if (check) {
    problems.push(
      `${filePath} 是 ${currentVal}，wails.json 是 ${expectedVal} —— 跑一下 pnpm version:sync`
    );
  } else {
    applyPatch();
    console.log(`✔ ${filePath}: ${currentVal} → ${expectedVal}`);
  }
}

// 1. package.json
const pkgPath = rel("package.json");
const pkgText = readFileSync(pkgPath, "utf8");
const pkgVersion = JSON.parse(pkgText).version;
syncFile("package.json", pkgVersion, version, () => {
  const patched = pkgText.replace(
    /("version"\s*:\s*")[^"]*(")/,
    `$1${version}$2`
  );
  writeFileSync(pkgPath, patched);
});

// 2. build/windows/info.json
const winInfoPath = rel("build/windows/info.json");
const winInfo = JSON.parse(readFileSync(winInfoPath, "utf8"));
const winProd = winInfo?.info?.["0000"]?.ProductVersion;
const winFixed = winInfo?.fixed?.file_version;
syncFile(
  "build/windows/info.json",
  `${winProd} (${winFixed})`,
  `${version} (${quadVersion})`,
  () => {
    winInfo.fixed = winInfo.fixed || {};
    winInfo.fixed.file_version = quadVersion;
    winInfo.info = winInfo.info || {};
    winInfo.info["0000"] = winInfo.info["0000"] || {};
    winInfo.info["0000"].ProductVersion = version;
    writeFileSync(winInfoPath, JSON.stringify(winInfo, null, 2) + "\n");
  }
);

// 3. build/windows/wails.exe.manifest
const manifestPath = rel("build/windows/wails.exe.manifest");
const manifestText = readFileSync(manifestPath, "utf8");
const manifestMatch = manifestText.match(
  /(name="com\.ghomist\.rockoon"\s+version=")([^"]*)(")/
);
if (manifestMatch) {
  syncFile(
    "build/windows/wails.exe.manifest",
    manifestMatch[2],
    quadVersion,
    () => {
      writeFileSync(
        manifestPath,
        manifestText.replace(
          /(name="com\.ghomist\.rockoon"\s+version=")[^"]*(")/,
          `$1${quadVersion}$2`
        )
      );
    }
  );
}

// 4. internal/app/app.go
const appGoPath = rel("internal/app/app.go");
const appGoText = readFileSync(appGoPath, "utf8");
const appGoMatch = appGoText.match(/(var AppVersionString\s*=\s*")([^"]*)(")/);
if (appGoMatch) {
  syncFile("internal/app/app.go", appGoMatch[2], version, () => {
    writeFileSync(
      appGoPath,
      appGoText.replace(
        /(var AppVersionString\s*=\s*")[^"]*(")/,
        `$1${version}$2`
      )
    );
  });
}

if (problems.length) {
  for (const p of problems) console.error(`✖ ${p}`);
  process.exit(1);
}

if (check) console.log(`✔ 版本号一致：${version}`);
