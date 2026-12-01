// 非 Windows 平台构建用：拿一份已经编好的 RockoonIO.bmodp 放到 src-tauri/resources/builtin-mods/，
// build.rs 会把它嵌进可执行文件（src/common/assets.rs）。
//
// RockoonIO 是 32 位 MSVC 编译的 BMLPlus 模组（src-bmodp/，build.ps1），macOS / Linux 上编不了；
// 但它本来就是跑在游戏（Wine 里）的 Windows DLL，和平台无关 —— 所以直接用同版本 Windows 构建的产物：
// publish-windows 会把它作为 release 资产 `RockoonIO.bmodp` 单独上传。没有同版本就用最新版。
// 2.8.13 及以前的 release 没有这个资产，退回从 NSIS 安装包里解（需要 7-Zip：`brew install sevenzip`）。
// 资源已存在就什么都不做；想强制更新就先删掉它，或传 --force。

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "Ghomist/Rockoon";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(ROOT, "src-tauri/resources/builtin-mods/RockoonIO.bmodp");
/** 旧安装包里的位置（2.8.13 及以前把它当资源文件打包） */
const ENTRY = "resources/builtin-mods/RockoonIO.bmodp";

if (existsSync(TARGET) && !process.argv.includes("--force")) {
  console.log(`[fetch-bmodp] ${TARGET} 已存在，跳过`);
  process.exit(0);
}

const { version } = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));

async function release(tag) {
  const url = tag
    ? `https://api.github.com/repos/${REPO}/releases/tags/${tag}`
    : `https://api.github.com/repos/${REPO}/releases/latest`;
  // CI 里带上 token：runner 共用出口 IP，匿名调用很容易撞上每小时 60 次的限额
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  return res.ok ? res.json() : null;
}

async function download(url) {
  console.log(`[fetch-bmodp] 下载 ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const rel = (await release(`rockoon-v${version}`)) ?? (await release(null));
if (!rel) {
  console.error(`[fetch-bmodp] 读不到 ${REPO} 的 release`);
  process.exit(1);
}
if (rel.tag_name !== `rockoon-v${version}`) {
  console.warn(`[fetch-bmodp] 没有 v${version} 的 release，改用 ${rel.tag_name} 的 RockoonIO`);
}

const direct = rel.assets?.find(a => a.name === "RockoonIO.bmodp");
const installer = rel.assets?.find(a => /_x64-setup\.exe$/.test(a.name));

try {
  mkdirSync(dirname(TARGET), { recursive: true });
  if (direct) {
    writeFileSync(TARGET, await download(direct.browser_download_url));
  } else if (installer) {
    extractFromInstaller(await download(installer.browser_download_url), installer.name);
  } else {
    throw new Error(`${rel.tag_name} 里既没有 RockoonIO.bmodp，也没有 Windows 安装包`);
  }
  console.log(`[fetch-bmodp] 已写入 ${TARGET}（来自 ${rel.tag_name}）`);
} catch (e) {
  console.error(`[fetch-bmodp] 失败：${e.message}`);
  process.exitCode = 1;
}

/** 旧 release：从 NSIS 安装包里解出来 */
function extractFromInstaller(bytes, name) {
  const sevenZip = ["7zz", "7z"].find(bin => spawnSync(bin, ["i"], { stdio: "ignore" }).status === 0);
  if (!sevenZip) throw new Error("需要 7-Zip 来解 Windows 安装包：brew install sevenzip");
  const work = mkdtempSync(join(tmpdir(), "rockoon-bmodp-"));
  try {
    const file = join(work, name);
    writeFileSync(file, bytes);
    const out = join(work, "out");
    const r = spawnSync(sevenZip, ["x", "-y", `-o${out}`, file, ENTRY], { stdio: "inherit" });
    if (r.status !== 0 || !existsSync(join(out, ENTRY))) throw new Error("安装包里没有 RockoonIO.bmodp");
    copyFileSync(join(out, ENTRY), TARGET);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}