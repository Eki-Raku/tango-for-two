//! 用项目锁定的更新插件读取发布脚本生成的清单，全程只读写临时文件。
#![cfg(any(target_os = "macos", target_os = "windows"))]

use serde_json::{json, Value};
use std::{env, fs, path::PathBuf, process::Command};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::RemoteRelease;

fn app_input(relative: &str) -> PathBuf {
    env::var_os("T2_AUDIT_APP_INPUT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))
        .join(relative)
}

#[test]
fn default_updater_settings_can_be_read_by_the_installed_plugin() {
    let config: Value =
        serde_json::from_slice(&fs::read(app_input("src-tauri/tauri.conf.json")).unwrap()).unwrap();
    for position in ["alone", "first", "last"] {
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins =
            serde_json::from_value(config.get("plugins").cloned().unwrap_or(json!({}))).unwrap();
        // 外壳使用内存窗口。三个用例都通过 Tauri 正式的插件注册和初始化入口。
        let mut builder = mock_builder();
        let sibling = || tauri::plugin::Builder::<_, Value>::new("audit-sibling").build();
        if position == "last" {
            builder = builder.plugin(sibling());
        }
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
        if position == "first" {
            builder = builder.plugin(sibling());
        }
        let _app = builder.build(context).expect("默认配置应能初始化更新插件");
    }
}

#[test]
fn mac_and_android_manifest_is_readable_for_both_mac_architectures() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let mac = dir.join("mac");
    let android = dir.join("android");
    fs::create_dir(&mac).unwrap();
    fs::create_dir(&android).unwrap();
    fs::write(dir.join("notes"), "  更新说明\n第二行\n").unwrap();

    for (arch, target) in [("arm64", "darwin-aarch64"), ("x86_64", "darwin-x86_64")] {
        for code in [1, 1025, i32::MAX] {
            let version = format!("1.2.{code}");
            let signature = format!("fixture-{arch}-{code}");
            let origin =
                format!("https://github.com/Eki-Raku/tango-for-two/releases/download/v{version}");
            let mac_file = format!("Tango-for-Two-{version}-macOS-{arch}.app.tar.gz");
            let apk_file = format!("Tango-for-Two-{version}-Android-arm64.apk");
            let mac_url = format!("{origin}/{mac_file}");
            let apk_url = format!("{origin}/{apk_file}");
            fs::write(mac.join(&mac_file), b"mac fixture").unwrap();
            fs::write(android.join(&apk_file), b"android fixture").unwrap();
            let base = json!({"identifier": "com.tangofortwo", "version": version, "commit": "b".repeat(40),
                "arch": "arm64", "platform": "android", "versionCode": code,
                "backendPath": "https://api.example.com", "updateRepository": "Eki-Raku/tango-for-two"});
            fs::write(android.join("t2-candidate.json"), base.to_string()).unwrap();
            let mut desktop = base;
            desktop["platform"] = json!("macos");
            desktop["arch"] = json!(arch);
            fs::write(mac.join("t2-candidate.json"), desktop.to_string()).unwrap();
            fs::write(
                mac.join(format!("{mac_file}.sig")),
                format!("{signature}\n"),
            )
            .unwrap();
            let output_dir = dir.join(format!("{arch}-{code}"));
            fs::create_dir(&output_dir).unwrap();
            let manifest = output_dir.join("stable.json");
            let output = Command::new("node")
                .arg(app_input("scripts/create-release-manifest.mjs"))
                .arg(&mac)
                .arg(&android)
                .arg(dir.join("notes"))
                .arg(&manifest)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let raw: Value = serde_json::from_slice(&fs::read(manifest).unwrap()).unwrap();
            assert_eq!(raw["platforms"]["android-aarch64"]["version_code"], code);
            let release: RemoteRelease =
                serde_json::from_value(raw).expect("更新插件应能读取整份清单");
            assert_eq!(release.version.to_string(), version);
            assert_eq!(release.notes.as_deref(), Some("更新说明\n第二行"));
            assert_eq!(release.download_url(target).unwrap().as_str(), mac_url);
            assert_eq!(release.signature(target).unwrap(), &signature);
            assert_eq!(
                release.download_url("android-aarch64").unwrap().as_str(),
                apk_url
            );
            assert_eq!(release.signature("android-aarch64").unwrap(), "");
        }
    }
}
