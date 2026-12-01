use std::path::PathBuf;

fn main() {
    embed_builtin_mod();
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
