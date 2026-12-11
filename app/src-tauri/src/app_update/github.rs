use reqwest::{header, Client, Response, StatusCode, Url};
use semver::Version;
use serde::Deserialize;

use super::{Outcome, BAD_RELEASE, UNAVAILABLE};

pub(super) const PROJECT: &str = "https://github.com/Eki-Raku/tango-for-two";
pub(super) const RELEASES: &str = "https://github.com/Eki-Raku/tango-for-two/releases";
const LATEST: &str = "https://api.github.com/repos/Eki-Raku/tango-for-two/releases/latest";
pub(super) const MANIFEST_NAME: &str = "stable.json";

#[derive(Deserialize)]
pub(super) struct Release {
    tag_name: String,
    html_url: Url,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
pub(super) struct Asset {
    name: String,
    browser_download_url: Url,
    state: String,
    pub(super) size: u64,
    digest: Option<String>,
}

impl Release {
    pub(super) fn version(&self) -> Outcome<Version> {
        let tag = self.tag_name.strip_prefix('v').ok_or(BAD_RELEASE)?;
        let version = Version::parse(tag).map_err(|_| BAD_RELEASE)?;
        if self.draft
            || self.prerelease
            || !version.pre.is_empty()
            || !version.build.is_empty()
            || self.html_url.as_str() != format!("{RELEASES}/tag/v{version}")
        {
            return Err(BAD_RELEASE);
        }
        Ok(version)
    }

    pub(super) fn asset(&self, version: &Version, name: &str) -> Outcome<&Asset> {
        let mut assets = self.assets.iter().filter(|asset| asset.name == name);
        let asset = assets.next().ok_or(BAD_RELEASE)?;
        if assets.next().is_some()
            || asset.state != "uploaded"
            || asset.size == 0
            || asset.browser_download_url != asset_url(version, name)
            || asset.digest.is_some() && asset.sha256().is_none()
        {
            return Err(BAD_RELEASE);
        }
        Ok(asset)
    }
}

impl Asset {
    pub(super) fn sha256(&self) -> Option<&str> {
        let value = self.digest.as_deref()?.strip_prefix("sha256:")?;
        valid_sha256(value).then_some(value)
    }
}

pub(super) fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

pub(super) fn asset_url(version: &Version, name: &str) -> Url {
    Url::parse(&format!("{RELEASES}/download/v{version}/{name}"))
        .expect("official release asset URL")
}

pub(super) fn package_name(version: &Version, platform: &str) -> Outcome<String> {
    let suffix = match platform {
        "darwin-aarch64" => "macOS-arm64.app.tar.gz",
        "darwin-x86_64" => "macOS-x86_64.app.tar.gz",
        "android-aarch64" => "Android-arm64.apk",
        "windows-x86_64-nsis" => "Windows-x64-setup.exe",
        "windows-x86_64-msi" => "Windows-x64.msi",
        _ => return Err(BAD_RELEASE),
    };
    Ok(format!("Tango-for-Two-{version}-{suffix}"))
}

pub(super) fn asset_redirect(status: StatusCode, url: &Url) -> bool {
    status == StatusCode::FOUND
        && url.scheme() == "https"
        && url.domain() == Some("release-assets.githubusercontent.com")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none()
        && (url.path().starts_with("/github-production-release-asset/")
            || url
                .path()
                .starts_with("/github-production-release-asset-2e65be/"))
}

pub(super) async fn latest(client: &Client) -> Outcome<Release> {
    let response = client
        .get(LATEST)
        .header(header::ACCEPT, "application/vnd.github+json")
        .header(header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    serde_json::from_slice(&bounded(response, 512 * 1024).await?).map_err(|_| BAD_RELEASE)
}

pub(super) async fn download(client: &Client, url: Url) -> Outcome<Response> {
    let response = client.get(url).send().await.map_err(|_| UNAVAILABLE)?;
    if !response.status().is_redirection() {
        return Ok(response);
    }
    let location = response
        .headers()
        .get(header::LOCATION)
        .and_then(|header| header.to_str().ok())
        .and_then(|location| Url::parse(location).ok())
        .filter(|url| asset_redirect(response.status(), url))
        .ok_or(BAD_RELEASE)?;
    // The client does not follow redirects itself. The CDN cannot redirect again.
    client.get(location).send().await.map_err(|_| UNAVAILABLE)
}

pub(super) async fn bounded(mut response: Response, limit: usize) -> Outcome<Vec<u8>> {
    if response.status() != StatusCode::OK {
        return Err(UNAVAILABLE);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > limit - bytes.len() {
            return Err(BAD_RELEASE);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
