#!/usr/bin/env node
/**
 * 版本号只有一个真源：`src-tauri/tauri.conf.json` 的 `version`。
 *
 * Tauri 拿它出包名、`latest.json`、NSIS 安装包文件名（标准版和 lite 版都用它 ——
 * `tauri.macos.conf.json`、`tauri.lite.conf.json` 故意**不写** `version`，
 * 配置是叠加的，不写就继承主配置，所以它们永远不会和主配置漂移）。
 *
 * 唯一需要手工对齐的是 `package.json` 的 `version`（它只是给 npm / 工具链看的，
 * 不参与发版，所以容易忘）。
 *
 *   node scripts/sync-version.mjs          把 package.json 对齐到 tauri.conf.json
 *   node scripts/sync-version.mjs --check  只检查，不一致就非 0 退出（CI 用）
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = path => join(root, path);

const readJson = path => JSON.parse(readFileSync(rel(path), "utf8"));
const check = process.argv.includes("--check");

const version = readJson("src-tauri/tauri.conf.json").version;
if (!version) {
  console.error("✖ src-tauri/tauri.conf.json 里没有 version");
  process.exit(1);
}

const problems = [];

// 1. 覆盖配置必须继承版本号，不能各写一份（写一份就必然漂移）
for (const overlay of [
  "src-tauri/tauri.macos.conf.json",
  "src-tauri/tauri.lite.conf.json"
]) {
  if ("version" in readJson(overlay)) {
    problems.push(
      `${overlay} 不该写 version —— 不写才会继承 tauri.conf.json 的 ${version}`
    );
  }
}

// 2. package.json 的 version 跟主配置对齐
const pkgPath = rel("package.json");
const pkgText = readFileSync(pkgPath, "utf8");
const pkgVersion = JSON.parse(pkgText).version;

if (pkgVersion !== version) {
  if (check) {
    problems.push(
      `package.json 是 ${pkgVersion}，tauri.conf.json 是 ${version} —— 跑一下 pnpm version:sync`
    );
  } else {
    // 只替换顶层那一处，别动别的地方的格式化
    const patched = pkgText.replace(
      /("version"\s*:\s*")[^"]*(")/,
      `$1${version}$2`
    );
    if (JSON.parse(patched).version !== version) {
      console.error("✖ package.json 的 version 替换失败");
      process.exit(1);
    }
    writeFileSync(pkgPath, patched);
    console.log(`✔ package.json: ${pkgVersion} → ${version}`);
  }
}

// 3. src-tauri/Cargo.toml 的 [package] version 也跟主配置对齐（同样只给工具链看，
//    最容易被忘 —— 之前一直停在 0.1.0）。只改 [package] 段里那一处，不碰依赖版本。
const cargoPath = rel("src-tauri/Cargo.toml");
const cargoText = readFileSync(cargoPath, "utf8");
const cargoRe = /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]*(")/;
const cargoMatch = cargoText.match(cargoRe);
if (!cargoMatch) {
  console.error("✖ src-tauri/Cargo.toml 里找不到 [package] 段的 version");
  process.exit(1);
}
const cargoVersion = cargoText
  .slice(cargoMatch.index)
  .match(/version\s*=\s*"([^"]*)"/)[1];

if (cargoVersion !== version) {
  if (check) {
    problems.push(
      `src-tauri/Cargo.toml 是 ${cargoVersion}，tauri.conf.json 是 ${version} —— 跑一下 pnpm version:sync`
    );
  } else {
    writeFileSync(cargoPath, cargoText.replace(cargoRe, `$1${version}$2`));
    console.log(`✔ src-tauri/Cargo.toml: ${cargoVersion} → ${version}`);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`✖ ${problem}`);
  process.exit(1);
}

if (check) console.log(`✔ 版本号一致：${version}`);
