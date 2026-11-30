// 把原版关卡文件（`3D Entities/**/*.nmo`）打包成启动器内嵌的 `resources/vanilla/levels.br`。
//
// 为什么要单独打包：lite 版是**单个 portable exe**，旁边没有内置游戏包
// （`resources/game/ballance-original.zip`，65MB，也不进 git），但「原版素材校验 / 一键恢复」
// 只需要这 51 个 nmo（约 19MB）。单独压一份 brotli（约 5.3MB）嵌进二进制，
// 两个产物就都有了这套能力，也不用为了几个关卡把整个游戏包塞进 lite。
//
// 格式（brotli 之前的小容器，Rust 侧在 `commands/vanilla.rs` 里解）：
//   "RKLV1\0"                     6 字节 magic
//   u32 count                     条目数
//   条目 × count: u16 nameLen, name(UTF-8, 正斜杠, 相对游戏根), u32 offset, u32 size
//   data                          offset 相对 data 段起点
//
// 用法：
//   node tools/pack-vanilla-levels.mjs <解压好的原版游戏目录> [输出文件]
//   （`tools/gen-vanilla-assets.ps1` 会在生成清单后自动调用它）

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

const root = process.argv[2];
const out = process.argv[3] ?? join("src-tauri", "resources", "vanilla", "levels.br");
if (!root) {
  console.error("用法: node tools/pack-vanilla-levels.mjs <原版游戏目录> [输出文件]");
  process.exit(1);
}

/** 递归找 `3D Entities` 下所有 nmo（扩展名大小写不敏感，原版里 `.nmo` / `.NMO` 混用） */
function findNmo(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) findNmo(path, acc);
    else if (entry.name.toLowerCase().endsWith(".nmo")) acc.push(path);
  }
  return acc;
}

const levelsDir = join(root, "3D Entities");
const files = findNmo(levelsDir)
  .map(path => ({
    name: relative(root, path).split(sep).join("/"),
    data: readFileSync(path)
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

if (files.length === 0) {
  console.error(`没有找到 nmo：${levelsDir}`);
  process.exit(1);
}

const headerSize =
  6 + 4 + files.reduce((sum, f) => sum + 2 + Buffer.byteLength(f.name) + 8, 0);
const header = Buffer.alloc(headerSize);
header.write("RKLV1\0", 0, "latin1");
header.writeUInt32LE(files.length, 6);
let cursor = 10;
let offset = 0;
for (const file of files) {
  const name = Buffer.from(file.name, "utf8");
  header.writeUInt16LE(name.length, cursor);
  cursor += 2;
  name.copy(header, cursor);
  cursor += name.length;
  header.writeUInt32LE(offset, cursor);
  header.writeUInt32LE(file.data.length, cursor + 4);
  cursor += 8;
  offset += file.data.length;
}

const raw = Buffer.concat([header, ...files.map(f => f.data)]);
// q11 一次压好就不动了（约 40 秒），换来 exe 少 1MB 左右；文件进 git，CI 不用重压
const packed = brotliCompressSync(raw, {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: 11,
    [constants.BROTLI_PARAM_LGWIN]: 24
  }
});
writeFileSync(out, packed);

const mb = n => (n / 1e6).toFixed(2);
console.log(
  `levels.br  ${files.length} 个文件, ${mb(raw.length)} MB → ${mb(packed.length)} MB  ${out}`
);
