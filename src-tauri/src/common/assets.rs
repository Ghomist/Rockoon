//! 编译时嵌进二进制的资源。
//!
//! 两样东西：
//!
//! - `RockoonIO.bmodp`（内置模组）：标准版是把它当普通资源文件打的（`bundle.resources`），
//!   但 lite 版是**单个 portable exe**、旁边没有任何 resources 目录，所以那份字节必须进二进制。
//!   文件不进 git（`pnpm build:bmodp` 才产出），有就嵌、没有就是 `None` —— 这样 `cargo check` /
//!   只改前端时不用先跑 C++ 构建。
//! - `levels.br`（原版关卡包，51 个 nmo）：`commands/vanilla.rs` 的一键恢复用它。它**入库**
//!   （`tools/pack-vanilla-levels.mjs` 产出），所以两种产物都有这套能力，不用为了几个关卡把
//!   65MB 的完整游戏包塞进 lite。
//!
//! 两个 `include_bytes!` 都是 `build.rs` 生成的。
include!(concat!(env!("OUT_DIR"), "/builtin_mod.rs"));
include!(concat!(env!("OUT_DIR"), "/vanilla_levels.rs"));

#[cfg(test)]
mod tests {
    /// 源文件还在时，嵌进去的字节必须和它一模一样（否则 portable 版装的内置模组是旧的）。
    /// 文件不在（没跑 C++ 构建）就跳过 —— CI 的 check job 和只改前端的本地开发都是这种情形。
    #[test]
    fn builtin_mod_matches_resource_file_when_present() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/resources/builtin-mods/RockoonIO.bmodp"
        );
        let source = std::path::Path::new(path);
        if !source.is_file() {
            eprintln!("skip: {} 不存在（没跑 C++ 构建）", path);
            return;
        }

        let embedded = super::BUILTIN_MOD.expect("资源文件在，嵌入的常量却是 None（跑一下 cargo clean -p rockoon）");
        assert_eq!(embedded, std::fs::read(source).unwrap().as_slice());
    }
}
