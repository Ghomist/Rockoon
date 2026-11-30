use std::path::PathBuf;

fn main() {
    embed_builtin_mod();
    embed_vanilla_levels();
    tauri_build::build()
}

/// 把内置模组 `RockoonIO.bmodp` 嵌进二进制（见 `src/common/assets.rs`）。
///
/// 生成 `$OUT_DIR/builtin_mod.rs`，内容是 `pub const BUILTIN_MOD: Option<&[u8]>`。
/// 文件不存在就生成 `None`：这个文件不进 git（`pnpm build:bmodp` 才产出），
/// 不能让 `cargo check` / `cargo test` 在没有 C++ 构建产物时失败。
fn embed_builtin_mod() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let source = manifest_dir.join("resources/builtin-mods/RockoonIO.bmodp");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("builtin_mod.rs");

    println!("cargo:rerun-if-changed={}", source.display());

    let code = if source.is_file() {
        // include_bytes! 的路径必须是字面量：用 concat! + env! 拼出来，不写死本机路径
        "/// 编译时嵌进来的内置模组（`RockoonIO.bmodp`）。构建时文件不存在则为 `None`。\n\
         pub const BUILTIN_MOD: Option<&[u8]> = Some(include_bytes!(concat!(\n\
         env!(\"CARGO_MANIFEST_DIR\"),\n\
         \"/resources/builtin-mods/RockoonIO.bmodp\"\n\
         )));\n"
    } else {
        "/// 构建时没有 `resources/builtin-mods/RockoonIO.bmodp`（没跑 C++ 构建）。\n\
         pub const BUILTIN_MOD: Option<&[u8]> = None;\n"
    };

    std::fs::write(&out, code).expect("写入 builtin_mod.rs 失败");
}

/// 把原版关卡包 `resources/vanilla/levels.br` 嵌进二进制（见 `src/common/assets.rs`）。
///
/// 生成 `$OUT_DIR/vanilla_levels.rs`，内容是 `pub const VANILLA_LEVELS: Option<&[u8]>`。
/// 这份包是**入库**的（`tools/pack-vanilla-levels.mjs` 产出，约 5.3MB），所以正常构建总有；
/// 缺了也只是「一键恢复原版素材」用不了，不该让构建失败。
///
/// 为什么不直接用内置游戏包 `resources/game/*.zip`：那个 65MB、不进 git，lite 产物也不带它，
/// 而恢复只需要 51 个 nmo。
fn embed_vanilla_levels() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let source = manifest_dir.join("resources/vanilla/levels.br");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("vanilla_levels.rs");

    println!("cargo:rerun-if-changed={}", source.display());

    let code = if source.is_file() {
        "/// 编译时嵌进来的原版关卡包（brotli 压的 `levels.br`，见 `commands/vanilla.rs`）。\n\
         pub const VANILLA_LEVELS: Option<&[u8]> = Some(include_bytes!(concat!(\n\
         env!(\"CARGO_MANIFEST_DIR\"),\n\
         \"/resources/vanilla/levels.br\"\n\
         )));\n"
    } else {
        "/// 构建时没有 `resources/vanilla/levels.br`（跑 tools/pack-vanilla-levels.mjs 生成）。\n\
         pub const VANILLA_LEVELS: Option<&[u8]> = None;\n"
    };

    std::fs::write(&out, code).expect("写入 vanilla_levels.rs 失败");
}
