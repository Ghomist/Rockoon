// 非 Windows 平台本地构建用：拿一份已经编好的 RockoonIO.bmodp 放到 src-tauri/resources/builtin-mods/，
// build.rs 会把它嵌进可执行文件（src/common/assets.rs）。
//
// RockoonIO 是 32 位 MSVC 编译的 BMLPlus 模组（src-bmodp/，build.ps1），macOS / Linux 上编不了；
// 但它本来就是跑在游戏（Wine 里）的 Windows DLL，和平台无关，直接用 Windows 编好的那份即可。
//
// - CI（release.yml 的 publish-macos）：Windows job 通过 artifact `rockoon-io` 把这次编好的文件放到位，
//   这里看到文件已存在就直接跳过。
// - 本地：从仓库最近一次发布流程的 artifact `rockoon-io` 下载（需要 GitHub 登录：GITHUB_TOKEN 或 `gh auth login`，
//   artifact 保留 90 天）；拿不到就退回从 2.8.13 及更早的 NSIS 安装包里解（需要 7-Zip：`brew install sevenzip`）。
// 资源已存在就什么都不做；想强制更新就先删掉它，或传 --force。

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "Ghomist/Rockoon";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(ROOT, "src-tauri/resources/builtin-mods/RockoonIO.bmodp");
/** 旧安装包里的位置（2.8.13 及以前把它当资源文件打包） */
const ENTRY = "resources/builtin-mods/RockoonIO.bmodp";
/** 最后一个把它打进安装包的版本 */
const LAST_BUNDLED = "rockoon-v2.8.13";

if (existsSync(TARGET) && !process.argv.includes("--force")) {
  console.log(`[fetch-bmodp] ${TARGET} 已存在，跳过`);
  process.exit(0);
}

function githubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

async function api(path, token) {
  const headers = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { headers });
  return res.ok ? res.json() : null;
}

async function download(url, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** 解出压缩包里的某个文件到 TARGET（zip 用 unzip，NSIS 安装包用 7-Zip） */
function extract(bytes, name, entry, tool) {
  const work = mkdtempSync(join(tmpdir(), "rockoon-bmodp-"));
  try {
    const file = join(work, name);
    writeFileSync(file, bytes);
    const out = join(work, "out");
    const r = spawnSync(tool, tool === "unzip" ? ["-o", file, entry, "-d", out] : ["x", "-y", `-o${out}`, file, entry], {
      stdio: "inherit"
    });
    if (r.status !== 0 || !existsSync(join(out, entry))) throw new Error(`${name} 里没有 ${entry}`);
    mkdirSync(dirname(TARGET), { recursive: true });
    copyFileSync(join(out, entry), TARGET);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function fromArtifact(token) {
  if (!token) throw new Error("没有 GitHub 登录信息（设置 GITHUB_TOKEN 或运行 gh auth login）");
  const list = await api("/actions/artifacts?name=rockoon-io&per_page=1", token);
  const artifact = list?.artifacts?.find(a => !a.expired);
  if (!artifact) throw new Error("没有可用的 rockoon-io artifact（可能已过期）");
  console.log(`[fetch-bmodp] 下载 artifact rockoon-io（${artifact.created_at}）`);
  extract(await download(artifact.archive_download_url, token), "rockoon-io.zip", "RockoonIO.bmodp", "unzip");
}

async function fromOldInstaller(token) {
  const sevenZip = ["7zz", "7z"].find(bin => spawnSync(bin, ["i"], { stdio: "ignore" }).status === 0);
  if (!sevenZip) throw new Error("需要 7-Zip 来解 Windows 安装包：brew install sevenzip");
  const rel = await api(`/releases/tags/${LAST_BUNDLED}`, token);
  const installer = rel?.assets?.find(a => /_x64-setup\.exe$/.test(a.name));
  if (!installer) throw new Error(`${LAST_BUNDLED} 里没有 Windows 安装包`);
  console.warn(`[fetch-bmodp] 改用 ${LAST_BUNDLED} 安装包里的 RockoonIO（可能不是最新版）`);
  extract(await download(installer.browser_download_url), installer.name, ENTRY, sevenZip);
}

const token = githubToken();
try {
  try {
    await fromArtifact(token);
  } catch (e) {
    console.warn(`[fetch-bmodp] ${e.message}`);
    await fromOldInstaller(token);
  }
  console.log(`[fetch-bmodp] 已写入 ${TARGET}`);
} catch (e) {
  console.error(`[fetch-bmodp] 失败：${e.message}`);
  console.error("[fetch-bmodp] 也可以把 Windows 构建出的 src-tauri/resources/builtin-mods/RockoonIO.bmodp 手动复制过来");
  process.exitCode = 1;
}