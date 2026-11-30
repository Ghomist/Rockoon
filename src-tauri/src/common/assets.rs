//! 编译时嵌进二进制的资源。
//!
//! 只有一样东西需要它：`RockoonIO.bmodp`（内置模组）。标准版是把它当普通资源文件打的
//! （`bundle.resources`），但 lite 版是**单个 portable exe**、旁边没有任何 resources 目录，
//! 所以那份字节必须在编译时进二进制。
//!
//! 真正的 `include_bytes!` 由 `build.rs` 生成（文件不进 git，由 `pnpm build:bmodp` 产出）：
//! 有就嵌、没有就是 `None` —— 这样 `cargo check` / 只改前端时不用先跑 C++ 构建。
include!(concat!(env!("OUT_DIR"), "/builtin_mod.rs"));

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
