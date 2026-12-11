//! 客户端只从官方 GitHub 仓库的稳定发布更新。
mod github;

use reqwest::{Client, StatusCode, Url};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{ipc::Channel, AppHandle, State};

const MAX_PACKAGE: u64 = 256 * 1024 * 1024;
const BAD_RELEASE: &str = "更新清单不完整或不匹配当前平台。";
const UNAVAILABLE: &str = "暂时无法读取更新，请检查网络后重试。";
const INTEGRITY: &str = "更新包校验失败，当前版本仍可使用。";
const CANCELLED: &str = "已取消更新。";
const CHANGED: &str = "发布版本已变更，请重新检查更新。";
type Outcome<T> = Result<T, &'static str>;

#[derive(Clone, Deserialize)]
struct Package {
    url: Url,
    size: u64,
    sha256: String,
    #[serde(default)]
    signature: String,
    #[serde(default)]
    version_code: Option<i32>,
}

#[derive(Deserialize)]
struct Manifest {
    schema: u32,
    bundle_id: String,
    version: Version,
    notes: String,
    platforms: BTreeMap<String, Package>,
}

#[derive(Clone)]
struct Selection {
    version: Version,
    notes: String,
    package: Package,
}

impl Selection {
    fn same_artifact(&self, other: &Self) -> bool {
        self.version == other.version
            && self.package.url == other.package.url
            && self.package.size == other.package.size
            && self.package.sha256 == other.package.sha256
            && self.package.signature == other.package.signature
            && self.package.version_code == other.package.version_code
    }
}

#[derive(Default)]
pub struct Updates(Mutex<UpdateState>);

#[derive(Default)]
struct UpdateState {
    selected: Option<Selection>,
    operation: Option<Arc<AtomicBool>>,
    restart: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    prepared: Option<PreparedDesktop>,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
struct PreparedDesktop {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
}

#[derive(Serialize)]
pub struct Installed {
    version: String,
    platform: String,
    configured: bool,
    restart_pending: bool,
    updating: bool,
}

#[derive(Serialize)]
pub struct Available {
    version: String,
    notes: String,
    bytes: u64,
}

#[derive(Serialize)]
pub struct Progress {
    received: u64,
    total: u64,
}

fn configured() -> Outcome<()> {
    #[cfg(target_os = "windows")]
    update_target()?;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if option_env!("T2_UPDATE_PUBLIC_KEY").is_none() {
        return Err("此安装包未配置应用内更新。");
    }
    cfg!(t2_github_updates)
        .then_some(())
        .ok_or("此安装包未配置应用内更新。")
}

fn client() -> Outcome<Client> {
    Client::builder()
        .https_only(true)
        .user_agent("Tango for Two updater")
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| UNAVAILABLE)
}

#[cfg(target_os = "macos")]
fn platform() -> String {
    format!("darwin-{}", std::env::consts::ARCH)
}
#[cfg(target_os = "windows")]
fn platform() -> String {
    format!("windows-{}", std::env::consts::ARCH)
}

#[cfg(target_os = "windows")]
fn update_target() -> Outcome<String> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    let format = match bundle_type() {
        Some(BundleType::Msi) => "msi",
        Some(BundleType::Nsis) => "nsis",
        _ => return Err("此程序未从 Windows 安装包启动，无法确定更新格式。"),
    };
    Ok(format!("{}-{format}", platform()))
}

#[cfg(not(target_os = "windows"))]
fn update_target() -> Outcome<String> {
    Ok(platform())
}
#[cfg(target_os = "android")]
fn platform() -> String {
    format!("android-{}", std::env::consts::ARCH)
}

#[cfg(target_os = "android")]
fn installed_release(_app: &AppHandle) -> Outcome<(Version, Option<i32>)> {
    let (name, code) = crate::android_credentials::installed_update_version()?;
    let version = Version::parse(&name).map_err(|_| "暂时无法读取本机版本。")?;
    if code <= 0 {
        return Err("暂时无法读取本机版本。");
    }
    Ok((version, Some(code)))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn installed_release(app: &AppHandle) -> Outcome<(Version, Option<i32>)> {
    Ok((app.package_info().version.clone(), None))
}

fn select_release(
    manifest: Manifest,
    published: &github::Release,
    current: &Version,
    bundle_id: &str,
    platform: &str,
    version_code: Option<i32>,
) -> Outcome<Option<Selection>> {
    let version = published.version()?;
    if manifest.schema != 1
        || manifest.bundle_id != bundle_id
        || manifest.notes.chars().count() > 12_000
        || manifest.version != version
    {
        return Err(BAD_RELEASE);
    }
    if manifest.version.cmp_precedence(current).is_le() {
        return Ok(None);
    }
    let package = manifest
        .platforms
        .get(platform)
        .cloned()
        .ok_or(BAD_RELEASE)?;
    let name = github::package_name(&version, platform)?;
    let asset = published.asset(&version, &name)?;
    if package.url != github::asset_url(&version, &name)
        || package.size != asset.size
        || package.size > MAX_PACKAGE
        || !github::valid_sha256(&package.sha256)
        || asset
            .sha256()
            .is_some_and(|digest| digest != package.sha256)
        || match version_code {
            Some(installed) => !package
                .version_code
                .is_some_and(|number| number > installed),
            None => package.signature.is_empty() || package.signature.len() > 8192,
        }
    {
        return Err(BAD_RELEASE);
    }
    Ok(Some(Selection {
        version: manifest.version,
        notes: manifest.notes,
        package,
    }))
}

async fn read_release(app: &AppHandle, client: &Client) -> Outcome<Option<Selection>> {
    let read = async {
        let published = github::latest(client).await?;
        let tag = published.version()?;
        let asset = published.asset(&tag, github::MANIFEST_NAME)?;
        let url = github::asset_url(&tag, github::MANIFEST_NAME);
        let bytes = github::bounded(github::download(client, url).await?, 64 * 1024).await?;
        if bytes.len() as u64 != asset.size
            || asset
                .sha256()
                .is_some_and(|digest| digest != format!("{:x}", Sha256::digest(&bytes)))
        {
            return Err(INTEGRITY);
        }
        let manifest = serde_json::from_slice(&bytes).map_err(|_| BAD_RELEASE)?;
        let (version, code) = installed_release(app)?;
        select_release(
            manifest,
            &published,
            &version,
            &app.config().identifier,
            &update_target()?,
            code,
        )
    };
    tokio::time::timeout(Duration::from_secs(12), read)
        .await
        .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub fn update_info(app: AppHandle, state: State<'_, Updates>) -> Outcome<Installed> {
    let (version, _) = installed_release(&app)?;
    let state = state.0.lock().expect("update state");
    Ok(Installed {
        version: version.to_string(),
        platform: platform(),
        configured: configured().is_ok(),
        restart_pending: state.restart,
        updating: state.operation.is_some(),
    })
}

#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, Updates>) -> Outcome<Option<Available>> {
    configured()?;
    let result = read_release(&app, &client()?).await;
    let mut state = state.0.lock().expect("update state");
    if state.operation.is_some() || state.restart {
        return Err("更新正在进行。");
    }
    state.selected = result.as_ref().ok().and_then(|value| value.clone());
    result.map(|item| {
        item.map(|value| Available {
            version: value.version.to_string(),
            notes: value.notes,
            bytes: value.package.size,
        })
    })
}

fn verify_hash(digest: Sha256, received: u64, package: &Package) -> Outcome<()> {
    if received == package.size && format!("{:x}", digest.finalize()) == package.sha256 {
        Ok(())
    } else {
        Err(INTEGRITY)
    }
}

async fn receive(
    package: &Package,
    mut response: reqwest::Response,
    channel: &Channel<Progress>,
    mut write: impl FnMut(&[u8]) -> Outcome<()>,
) -> Outcome<()> {
    if response.status() != StatusCode::OK {
        return Err(UNAVAILABLE);
    }
    if response
        .content_length()
        .is_some_and(|size| size != package.size)
    {
        return Err(INTEGRITY);
    }
    let mut received = 0;
    let mut reported = 0;
    let mut digest = Sha256::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        received += chunk.len() as u64;
        if received > package.size {
            return Err(INTEGRITY);
        }
        write(&chunk)?;
        digest.update(&chunk);
        if received - reported >= 256 * 1024 || received == package.size {
            let _ = channel.send(Progress {
                received,
                total: package.size,
            });
            reported = received;
        }
    }
    verify_hash(digest, received, package)
}

async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(70)).await;
    }
}

async fn refresh(app: &AppHandle, client: &Client, selected: &Selection) -> Outcome<Selection> {
    let fresh = read_release(app, client).await?.ok_or(CHANGED)?;
    if !selected.same_artifact(&fresh) {
        return Err(CHANGED);
    }
    Ok(fresh)
}

#[cfg(target_os = "macos")]
fn verify_mac_metadata(data: &[u8], identifier: &str, version: &str) -> Outcome<()> {
    use std::{io::Read, path::Component};

    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(data));
    let mut matched = false;
    for entry in archive.entries().map_err(|_| INTEGRITY)? {
        let mut entry = entry.map_err(|_| INTEGRITY)?;
        let path = entry.path().map_err(|_| INTEGRITY)?;
        let mut parts = path.components().filter_map(|part| match part {
            Component::CurDir => None,
            other => Some(other),
        });
        let root = parts.next();
        let path_matches = matches!(root, Some(Component::Normal(name)) if name.to_string_lossy().ends_with(".app"))
            && parts.next() == Some(Component::Normal("Contents".as_ref()))
            && parts.next() == Some(Component::Normal("Info.plist".as_ref()))
            && parts.next().is_none();
        if !path_matches {
            continue;
        }
        if matched || !entry.header().entry_type().is_file() || entry.size() > 65_536 {
            return Err(INTEGRITY);
        }
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).map_err(|_| INTEGRITY)?;
        let info = plist::Value::from_reader(std::io::Cursor::new(bytes)).map_err(|_| INTEGRITY)?;
        let info = info.as_dictionary().ok_or(INTEGRITY)?;
        if info
            .get("CFBundleIdentifier")
            .and_then(plist::Value::as_string)
            != Some(identifier)
            || info
                .get("CFBundleShortVersionString")
                .and_then(plist::Value::as_string)
                != Some(version)
        {
            return Err(INTEGRITY);
        }
        matched = true;
    }
    if matched {
        Ok(())
    } else {
        Err(INTEGRITY)
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn prepare_desktop(
    app: &AppHandle,
    client: &Client,
    selected: &Selection,
    progress: &Channel<Progress>,
    cancel: &AtomicBool,
) -> Outcome<PreparedDesktop> {
    use tauri_plugin_updater::UpdaterExt;

    let download = async {
        let fresh = refresh(app, client, selected).await?;
        let response = github::download(client, fresh.package.url.clone()).await?;
        let mut data = Vec::with_capacity(fresh.package.size as usize);
        receive(&fresh.package, response, progress, |chunk| {
            data.extend_from_slice(chunk);
            Ok(())
        })
        .await?;
        let builder = app.updater_builder();
        #[cfg(target_os = "windows")]
        let builder = builder.target(update_target()?);
        let updater = builder
            .endpoints(vec![github::asset_url(
                &fresh.version,
                github::MANIFEST_NAME,
            )])
            .map_err(|_| BAD_RELEASE)?
            .pubkey(option_env!("T2_UPDATE_PUBLIC_KEY").ok_or(BAD_RELEASE)?)
            .timeout(Duration::from_secs(12))
            .configure_client(|builder| {
                builder
                    .https_only(true)
                    .user_agent("Tango for Two updater")
                    .redirect(reqwest_updater::redirect::Policy::custom(|attempt| {
                        if attempt.previous().len() == 1
                            && github::asset_redirect(attempt.status(), attempt.url())
                        {
                            attempt.follow()
                        } else {
                            attempt.error("unexpected release asset redirect")
                        }
                    }))
            })
            .build()
            .map_err(|_| BAD_RELEASE)?;
        let update = updater
            .check()
            .await
            .map_err(|_| UNAVAILABLE)?
            .ok_or(CHANGED)?;
        if update.version != fresh.version.to_string()
            || update.signature != fresh.package.signature
            || update.download_url != fresh.package.url
        {
            return Err(CHANGED);
        }
        Ok((update, data))
    };
    let (update, data) = tokio::select! { biased; _ = cancelled(cancel) => Err(CANCELLED), result = download => result }?;
    #[cfg(target_os = "macos")]
    let identifier = app.config().identifier.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        update.verify(&data).map_err(|_| INTEGRITY)?;
        #[cfg(target_os = "macos")]
        verify_mac_metadata(&data, &identifier, &update.version)?;
        Ok::<PreparedDesktop, &'static str>(PreparedDesktop {
            update,
            bytes: data,
        })
    })
    .await
    .map_err(|_| INTEGRITY)??;
    if cancel.load(Ordering::Relaxed) {
        Err(CANCELLED)
    } else {
        Ok(prepared)
    }
}

#[cfg(target_os = "android")]
async fn install(
    app: &AppHandle,
    client: &Client,
    selected: &Selection,
    progress: &Channel<Progress>,
    cancel: &AtomicBool,
) -> Outcome<&'static str> {
    use std::{
        fs,
        io::{BufReader, Read, Write},
    };

    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|_| UNAVAILABLE)?
        .join("t2-updates");
    fs::create_dir_all(&dir).map_err(|_| UNAVAILABLE)?;
    let cached = dir.join("package.apk");
    let pending = dir.join("package.part");
    let _ = fs::remove_file(&pending);
    let prepare = async {
        let fresh = refresh(app, client, selected).await?;
        let package = &fresh.package;
        let verified = (|| -> Outcome<()> {
            let file = fs::File::open(&cached).map_err(|_| INTEGRITY)?;
            if file.metadata().map_err(|_| INTEGRITY)?.len() != package.size {
                return Err(INTEGRITY);
            }
            let mut reader = BufReader::new(file).take(package.size + 1);
            let mut digest = Sha256::new();
            let mut bytes = [0; 64 * 1024];
            let mut size = 0;
            loop {
                let copied = reader.read(&mut bytes).map_err(|_| INTEGRITY)?;
                if copied == 0 {
                    break;
                }
                size += copied as u64;
                digest.update(&bytes[..copied]);
            }
            verify_hash(digest, size, package)
        })();
        if verified.is_ok() {
            return Ok(fresh);
        }
        let _ = fs::remove_file(&cached);
        let response = github::download(client, fresh.package.url.clone()).await?;
        let mut file = fs::File::create(&pending).map_err(|_| UNAVAILABLE)?;
        receive(&fresh.package, response, progress, |chunk| {
            file.write_all(chunk).map_err(|_| UNAVAILABLE)
        })
        .await?;
        file.sync_all().map_err(|_| UNAVAILABLE)?;
        drop(file);
        fs::rename(&pending, &cached).map_err(|_| UNAVAILABLE)?;
        Ok(fresh)
    };
    let result = tokio::select! { biased; _ = cancelled(cancel) => Err(CANCELLED), result = prepare => result };
    let _ = fs::remove_file(&pending);
    let fresh = result?;
    crate::android_credentials::open_update_installer(
        &cached,
        &fresh.version.to_string(),
        fresh.package.version_code.ok_or(BAD_RELEASE)?,
    )
}

#[cfg(target_os = "android")]
pub fn clear_old_android_download(app: &AppHandle) {
    let Ok(root) = app.path().app_cache_dir() else {
        return;
    };
    let dir = root.join("t2-updates");
    let _ = std::fs::remove_file(dir.join("package.part"));
    let package = dir.join("package.apk");
    if std::fs::metadata(&package)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_some_and(|age| age > Duration::from_secs(86_400))
    {
        let _ = std::fs::remove_file(package);
    }
}

#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    state: State<'_, Updates>,
    progress: Channel<Progress>,
) -> Outcome<&'static str> {
    configured()?;
    let client = client()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let selected = {
        let mut state = state.0.lock().expect("update state");
        if state.operation.is_some() || state.restart {
            return Err("更新正在进行。");
        }
        let value = state.selected.clone().ok_or("请先检查更新。")?;
        state.operation = Some(cancel.clone());
        value
    };
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let result = prepare_desktop(&app, &client, &selected, &progress, &cancel)
        .await
        .map(|prepared| {
            let mut state = state.0.lock().expect("update state");
            state.restart = true;
            state.prepared = Some(prepared);
            "restart"
        });
    #[cfg(target_os = "android")]
    let result = install(&app, &client, &selected, &progress, &cancel).await;
    let mut state = state.0.lock().expect("update state");
    state.operation = None;
    if result == Err(CHANGED) {
        state.selected = None;
    }
    result
}

#[tauri::command]
pub fn update_cancel(state: State<'_, Updates>) {
    if let Some(cancel) = &state.0.lock().expect("update state").operation {
        cancel.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn update_restart(app: AppHandle, state: State<'_, Updates>) -> Outcome<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let prepared = {
            let mut current = state.0.lock().expect("update state");
            current.prepared.take().ok_or("暂无待重启的更新。")?
        };
        let result = tauri::async_runtime::spawn_blocking(move || {
            let result = prepared.update.install(&prepared.bytes);
            (prepared, result)
        })
        .await;
        match result {
            Ok((_, Ok(()))) => app.request_restart(),
            Ok((prepared, Err(_))) => {
                state.0.lock().expect("update state").prepared = Some(prepared);
                return Err("无法安装更新，请稍后重试。");
            }
            Err(_) => {
                state.0.lock().expect("update state").restart = false;
                return Err("无法安装更新，请重新检查。");
            }
        }
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, state);
        Err("Android 更新由系统安装器确认。")
    }
}

#[tauri::command]
pub fn update_project_link(releases: bool) -> Outcome<()> {
    let url = if releases {
        github::RELEASES
    } else {
        github::PROJECT
    };
    #[cfg(target_os = "android")]
    return crate::android_credentials::open_project_link(url);
    #[cfg(target_os = "windows")]
    let mut open = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut open = std::process::Command::new("/usr/bin/open");
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    open.arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开 GitHub。")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installed_serializes_the_current_platform_key() {
        let installed = Installed {
            version: "0.1.9".into(),
            platform: platform(),
            configured: false,
            restart_pending: false,
            updating: false,
        };
        let value = serde_json::to_value(installed).unwrap();
        let key = value["platform"].as_str().unwrap();
        assert!(!key.is_empty());
        assert_eq!(key, platform());
    }

    const ANDROID: &str = "android-aarch64";
    const MSI: &str = "windows-x86_64-msi";
    const NSIS: &str = "windows-x86_64-nsis";
    const ID: &str = "com.tangofortwo";

    fn package(
        version: &Version,
        platform: &str,
        size: u64,
        code: Option<i32>,
    ) -> serde_json::Value {
        let name = github::package_name(version, platform).unwrap();
        serde_json::json!({
            "url": github::asset_url(version, &name), "size": size, "sha256": "0".repeat(64),
            "signature": if code.is_some() { "" } else { "test-signature" }, "version_code": code
        })
    }

    fn release(version: &Version, platforms: &[(&str, u64)]) -> serde_json::Value {
        let assets: Vec<_> = platforms.iter().map(|(platform, size)| {
            let name = github::package_name(version, platform).unwrap();
            serde_json::json!({
                "browser_download_url": github::asset_url(version, &name), "name": name,
                "size": size, "state": "uploaded", "digest": format!("sha256:{}", "0".repeat(64))
            })
        }).collect();
        serde_json::json!({
            "tag_name": format!("v{version}"), "draft": false, "prerelease": false,
            "html_url": format!("{}/tag/v{version}", github::RELEASES), "assets": assets
        })
    }

    fn sample(version: &Version, code: i32) -> Manifest {
        serde_json::from_value(serde_json::json!({
            "schema": 1, "bundle_id": ID, "version": version, "notes": "新版本",
            "platforms": {ANDROID: package(version, ANDROID, 1, Some(code))}
        }))
        .unwrap()
    }

    fn select(manifest: Manifest) -> Outcome<Option<Selection>> {
        let published =
            serde_json::from_value(release(&manifest.version, &[(ANDROID, 1)])).unwrap();
        select_release(
            manifest,
            &published,
            &Version::new(0, 1, 9),
            ID,
            ANDROID,
            Some(1009),
        )
    }

    #[test]
    fn only_strictly_newer_matching_package_is_available() {
        for (patch, code) in [(9, 1009), (9, 1010), (8, 1008)] {
            assert!(select(sample(&Version::new(0, 1, patch), code))
                .unwrap()
                .is_none());
        }
        let version = Version::new(0, 1, 10);
        assert_eq!(
            select(sample(&version, 1010)).unwrap().unwrap().version,
            version
        );
        assert!(select(sample(&version, 1009)).is_err());
        let mut missing = sample(&version, 1010);
        missing.platforms.clear();
        assert!(select(missing).is_err());
    }

    #[test]
    fn android_updates_need_both_a_new_semantic_version_and_a_new_installed_code() {
        let versions = [(0, 1, 9), (0, 1, 10), (0, 2, 0), (1, 0, 0), (1, 0, 120)];
        let codes = [1, 1009, 1010, i32::MAX];
        for &(ma, mi, pa) in &versions {
            let current = Version::new(ma, mi, pa);
            for &(a, b, c) in &versions {
                let version = Version::new(a, b, c);
                let published = serde_json::from_value(release(&version, &[(ANDROID, 1)])).unwrap();
                for installed_code in codes {
                    for new_code in codes {
                        let result = select_release(
                            sample(&version, new_code),
                            &published,
                            &current,
                            ID,
                            ANDROID,
                            Some(installed_code),
                        );
                        if (a, b, c) <= (ma, mi, pa) {
                            assert!(matches!(result, Ok(None)));
                        } else if new_code > installed_code {
                            assert_eq!(result.unwrap().unwrap().version, version);
                        } else {
                            assert!(matches!(result, Err(BAD_RELEASE)));
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn selected_release_rejects_other_repositories_tags_and_assets() {
        let version = Version::new(0, 1, 10);
        let valid = release(&version, &[(ANDROID, 1)]);
        let current = Version::new(0, 1, 9);
        let check = |json, manifest| {
            let release = serde_json::from_value(json).unwrap();
            select_release(manifest, &release, &current, ID, ANDROID, Some(1009))
        };
        for key in ["draft", "prerelease", "tag_name", "html_url"] {
            let mut other = valid.clone();
            other[key] = match key {
                "draft" | "prerelease" => serde_json::json!(true),
                "tag_name" => serde_json::json!("v0.1.10-rc.1"),
                _ => {
                    serde_json::json!("https://github.com/other/tango-for-two/releases/tag/v0.1.10")
                }
            };
            assert!(check(other, sample(&version, 1010)).is_err(), "{key}");
        }
        for key in ["browser_download_url", "name", "state", "size", "digest"] {
            let mut other = valid.clone();
            other["assets"][0][key] = match key {
                "browser_download_url" => {
                    serde_json::json!(format!("{}/download/v0.1.9/wrong.apk", github::RELEASES))
                }
                "size" => serde_json::json!(2),
                "digest" => serde_json::json!(format!("sha256:{}", "1".repeat(64))),
                _ => serde_json::json!("wrong"),
            };
            assert!(check(other, sample(&version, 1010)).is_err(), "{key}");
        }
        let mut duplicate = valid.clone();
        duplicate["assets"]
            .as_array_mut()
            .unwrap()
            .push(valid["assets"][0].clone());
        assert!(check(duplicate, sample(&version, 1010)).is_err());
        assert!(check(valid.clone(), sample(&Version::new(0, 1, 11), 1011)).is_err());
        let mut altered = sample(&version, 1010);
        altered
            .platforms
            .get_mut(ANDROID)
            .unwrap()
            .url
            .set_query(Some("ignored-by-old-channel"));
        assert!(check(valid, altered).is_err());
    }

    #[test]
    fn downloads_allow_only_the_github_release_asset_redirect() {
        let good = "https://release-assets.githubusercontent.com/github-production-release-asset/1/asset?expires=fixture";
        assert!(github::asset_redirect(
            StatusCode::FOUND,
            &Url::parse(good).unwrap()
        ));
        for bad in [
            "http://release-assets.githubusercontent.com/github-production-release-asset/1/asset",
            "https://release-assets.githubusercontent.com.example.com/github-production-release-asset/1/asset",
            "https://objects.githubusercontent.com/github-production-release-asset/1/asset",
            "https://release-assets.githubusercontent.com/download/1/asset",
            "https://user@release-assets.githubusercontent.com/github-production-release-asset/1/asset",
            "https://release-assets.githubusercontent.com:8443/github-production-release-asset/1/asset",
        ] {
            assert!(!github::asset_redirect(StatusCode::FOUND, &Url::parse(bad).unwrap()), "{bad}");
        }
        assert!(!github::asset_redirect(
            StatusCode::TEMPORARY_REDIRECT,
            &Url::parse(good).unwrap()
        ));
    }

    #[test]
    fn selection_renewal_accepts_only_the_same_download_with_fresh_notes() {
        let start = select(sample(&Version::new(0, 1, 10), 1010))
            .unwrap()
            .unwrap();
        for mask in 0..256 {
            let mut fresh = start.clone();
            if mask & 1 != 0 {
                fresh.version.patch += 1;
            }
            if mask & 2 != 0 {
                fresh.package.url.set_path("/second.apk");
            }
            if mask & 4 != 0 {
                fresh.package.size += 1;
            }
            if mask & 8 != 0 {
                fresh.package.sha256 = "1".repeat(64);
            }
            if mask & 16 != 0 {
                fresh.package.signature.push('a');
            }
            if mask & 32 != 0 {
                fresh.package.version_code = Some(1011);
            }
            if mask & 64 != 0 {
                fresh.notes.push_str("新说明");
            }
            if mask & 128 != 0 {
                fresh.package.url.set_query(Some("renewed"));
            }
            assert_eq!(start.same_artifact(&fresh), mask & 191 == 0);
            assert_eq!(fresh.same_artifact(&start), mask & 191 == 0);
        }
    }

    #[test]
    fn package_integrity_does_not_depend_on_download_chunk_boundaries() {
        let original: Vec<u8> = (0..8).collect();
        let mut package = select(sample(&Version::new(0, 1, 10), 1010))
            .unwrap()
            .unwrap()
            .package;
        package.size = original.len() as u64;
        package.sha256 = format!("{:x}", Sha256::digest(&original));
        for mask in 0..128 {
            for changed in 0..=original.len() {
                let mut bytes = original.clone();
                if changed < bytes.len() {
                    bytes[changed] ^= 1;
                }
                let mut digest = Sha256::new();
                let mut start = 0;
                for cut in 1..bytes.len() {
                    if mask & (1 << (cut - 1)) != 0 {
                        digest.update(&bytes[start..cut]);
                        start = cut;
                    }
                }
                digest.update(&bytes[start..]);
                for received in [7, 8, 9] {
                    assert_eq!(
                        verify_hash(digest.clone(), received, &package).is_ok(),
                        changed == bytes.len() && received == 8
                    );
                }
            }
        }
    }

    #[test]
    fn download_digest_and_size_must_match() {
        let mut package = select(sample(&Version::new(0, 1, 10), 1010))
            .unwrap()
            .unwrap()
            .package;
        let mut hash = Sha256::new();
        hash.update(b"a");
        package.sha256 = format!("{:x}", hash.clone().finalize());
        assert!(verify_hash(hash.clone(), 1, &package).is_ok());
        assert!(verify_hash(hash, 2, &package).is_err());
        assert!(verify_hash(Sha256::new(), 1, &package).is_err());
    }

    #[test]
    fn windows_selects_only_signed_installers_for_the_requested_architecture() {
        let version = Version::new(0, 1, 10);
        let published = serde_json::from_value(release(&version, &[(MSI, 7), (NSIS, 7)])).unwrap();
        for platform in [MSI, NSIS] {
            let other = if platform == MSI { NSIS } else { MSI };
            let select = |package| {
                let manifest = serde_json::from_value(serde_json::json!({
                    "schema": 1, "bundle_id": ID, "version": version, "notes": "",
                    "platforms": {platform: package}
                }))
                .unwrap();
                select_release(
                    manifest,
                    &published,
                    &Version::new(0, 1, 9),
                    ID,
                    platform,
                    None,
                )
            };
            assert!(select(package(&version, platform, 7, None))
                .unwrap()
                .is_some());
            assert!(select(package(&version, other, 7, None)).is_err());
            let mut unsigned = package(&version, platform, 7, None);
            unsigned["signature"] = serde_json::json!("");
            assert!(select(unsigned).is_err());
        }
    }
}
