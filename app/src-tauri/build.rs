use std::{env, path::Path, process::Command};

fn main() {
    let platform = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    println!("cargo:rustc-check-cfg=cfg(t2_github_updates)");
    if env::var("PROFILE").as_deref() == Ok("release")
        && matches!(platform.as_str(), "macos" | "windows" | "android")
    {
        println!("cargo:rustc-cfg=t2_github_updates");
        if matches!(platform.as_str(), "macos" | "windows") {
            assert!(
                env::var_os("T2_UPDATE_PUBLIC_KEY").is_some(),
                "桌面发布构建必须内嵌更新签名公钥"
            );
        }
    }
    println!("cargo:rerun-if-env-changed=T2_UPDATE_PUBLIC_KEY");
    if let Ok(value) = env::var("T2_UPDATE_PUBLIC_KEY") {
        assert!(
            !value.is_empty() && !value.contains(['\r', '\n']),
            "应用更新签名公钥无效"
        );
        println!("cargo:rustc-env=T2_UPDATE_PUBLIC_KEY={value}");
    }
    println!("cargo:rerun-if-env-changed=T2_OFFICIAL_ROOT_DOMAIN");
    println!("cargo:rerun-if-env-changed=VITE_T2_BACKEND_URL");
    println!("cargo:rerun-if-changed=../../.env");
    println!("cargo:rerun-if-changed=../../frontend/.env.local");
    println!("cargo:rerun-if-changed=../../frontend/scripts/frontend-backend-config.mjs");
    println!("cargo:rerun-if-changed=../scripts/build-tauri-frontend.mjs");
    let configured = env::var_os("VITE_T2_BACKEND_URL").is_some()
        || Path::new("../../frontend/.env.local").is_file();
    if configured || env::var("PROFILE").as_deref() == Ok("release") {
        let output = Command::new("node")
            .args(["--input-type=module", "-e", r#"
                import { resolveFrontendBackendUrl } from '../../frontend/scripts/frontend-backend-config.mjs';
                import { validatePackagedBackendUrl } from '../scripts/build-tauri-frontend.mjs';
                import { officialRoot } from '../scripts/official-root.mjs';
                const backend = process.env.PROFILE === 'release' ? officialRoot() : resolveFrontendBackendUrl();
                if (backend) process.stdout.write(validatePackagedBackendUrl(backend, {
                  buildProfile: process.env.PROFILE,
                  allowLoopbackTest: String(process.env.T2_ALLOW_LOOPBACK_TEST).toLowerCase() === 'true',
                }));
            "#])
            .output()
            .expect("无法读取原生客户端的后端地址");
        assert!(output.status.success(), "原生客户端的后端地址无效");
        let backend = String::from_utf8(output.stdout).expect("后端地址必须是 UTF-8");
        println!("cargo:rustc-env=T2_NATIVE_BACKEND={backend}");
        if env::var("PROFILE").as_deref() == Ok("release") {
            println!("cargo:rustc-env=T2_OFFICIAL_DIRECTORY=1");
        }
    }
    println!("cargo:rerun-if-env-changed=T2_ALLOW_LOOPBACK_TEST");
    tauri_build::build();
}
