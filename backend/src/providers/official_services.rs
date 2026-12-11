//! The packaged HTTPS root is the stable account scope and the only directory source.
use std::{
    fs,
    path::PathBuf,
    sync::OnceLock,
    time::{Duration, Instant},
};

use reqwest::{Client, ClientBuilder};
use serde::Deserialize;
use tokio::sync::Mutex;
use url::Host;

use super::gateway::ProviderError;

pub const DIRECTORY_PATH: &str = "/api/public/official-services";
const MAX_BYTES: usize = 8192;
const REFRESH: Duration = Duration::from_secs(60);
const RETRY: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
pub enum Service {
    Account,
    Game,
    Gateway,
    Messages,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Services {
    account: String,
    game: String,
    gateway: String,
    messages: String,
}

impl Services {
    fn host(&self, service: Service) -> &str {
        match service {
            Service::Account => &self.account,
            Service::Game => &self.game,
            Service::Gateway => &self.gateway,
            Service::Messages => &self.messages,
        }
    }
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Directory {
    schema: u32,
    root: String,
    version: u64,
    services: Services,
}

fn decode(raw: &[u8], root: &str) -> Option<Directory> {
    if raw.len() > MAX_BYTES {
        return None;
    }
    let snapshot: Directory = serde_json::from_slice(raw).ok()?;
    let allowed = |host: &str| host == root || host == format!("www.{root}")
        || host.strip_suffix(&format!(".svc.{root}")).is_some_and(valid_labels) && host.len() <= 238;
    let services = &snapshot.services;
    (snapshot.schema == 1
        && snapshot.version > 0
        && snapshot.root == root
        && allowed(&services.account)
        && allowed(&services.game)
        && allowed(&services.gateway)
        && allowed(&services.messages))
    .then_some(snapshot)
}

fn valid_labels(prefix: &str) -> bool {
    prefix.split('.').all(|label| {
        !label.is_empty() && label.len() <= 63 && !label.starts_with('-') && !label.ends_with('-')
            && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    })
}

struct State {
    snapshot: Option<Directory>,
    next_check: Instant,
}

impl State {
    fn refresh(&mut self, root: &str, cache: &std::path::Path, bytes: &[u8]) {
        let Some(next) = decode(bytes, root) else { return };
        match self.snapshot.as_ref() {
            Some(old) if old == &next => {}
            Some(old) if next.version <= old.version => return,
            _ => {
                let _ = store(cache, bytes);
                self.snapshot = Some(next);
            }
        }
        self.next_check = Instant::now() + REFRESH;
    }
}

struct Locator {
    scope: String,
    root: String,
    cache: PathBuf,
    state: Mutex<State>,
}

static LOCATOR: OnceLock<Locator> = OnceLock::new();

pub fn configure(scope: &str, cache: PathBuf) -> Result<(), ProviderError> {
    let url = super::network::endpoint(scope)?;
    let Some(Host::Domain(root)) = url.host() else {
        return Err(ProviderError::InvalidEndpoint);
    };
    if scope != format!("https://{root}") {
        return Err(ProviderError::InvalidEndpoint);
    }
    let snapshot = fs::metadata(&cache)
        .ok()
        .filter(|meta| meta.len() <= MAX_BYTES as u64)
        .and_then(|_| fs::read(&cache).ok())
        .and_then(|bytes| decode(&bytes, root));
    LOCATOR
        .set(Locator {
            scope: scope.to_string(),
            root: root.to_string(),
            cache,
            state: Mutex::new(State { snapshot, next_check: Instant::now() }),
        })
        .map_err(|_| ProviderError::Client)
}

pub fn configured() -> bool {
    LOCATOR.get().is_some()
}

/// The caller has selected a packaged or directory-validated official host.
/// Use normal TLS, and allow the system proxy (including system-routed DNS).
pub fn client_builder() -> ClientBuilder {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
}

async fn fetch(locator: &Locator) -> Result<Vec<u8>, ProviderError> {
    let client = client_builder()
        // A cold Windows TLS connection can take the entire five-second budget.
        .timeout(Duration::from_secs(if cfg!(windows) { 15 } else { 5 }))
        .build()
        .map_err(|_| ProviderError::Client)?;
    let mut response = client
        .get(format!("{}{DIRECTORY_PATH}", locator.scope))
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|_| ProviderError::OfficialServices)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(ProviderError::OfficialServices);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ProviderError::OfficialServices)? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(ProviderError::OfficialServices);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn store(cache: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = cache.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = cache.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&temporary, bytes)?;
    if let Err(error) = fs::rename(&temporary, cache) {
        let _ = fs::remove_file(temporary);
        return Err(error);
    }
    Ok(())
}

pub async fn origin(scope: &str, service: Service) -> Result<String, ProviderError> {
    let Some(locator) = LOCATOR.get() else {
        // Isolated development/test hosts retain their original explicit configuration.
        return Ok(scope.to_string());
    };
    if locator.scope != scope {
        return Err(ProviderError::InvalidEndpoint);
    }
    let mut state = locator.state.lock().await;
    if Instant::now() >= state.next_check {
        state.next_check = Instant::now() + RETRY;
        if let Ok(bytes) = fetch(locator).await {
            state.refresh(&locator.root, &locator.cache, &bytes);
        }
    }
    state.snapshot.as_ref()
        .map(|snapshot| format!("https://{}", snapshot.services.host(service)))
        .ok_or(ProviderError::OfficialServices)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stale_or_conflicting_directory_replies_never_replace_an_accepted_revision() {
        let root = "example.test";
        let cache = std::env::temp_dir().join(format!("t2-directory-{}.json", uuid::Uuid::new_v4()));
        let snapshot = |version: u64, game: &str| serde_json::to_vec(&json!({
            "schema": 1, "version": version, "root": root, "services": {
                "account": root, "game": game, "gateway": root, "messages": root
            }
        })).unwrap();
        let records = [
            (1, snapshot(1, root)),
            (2, snapshot(2, root)),
            (2, snapshot(2, "two.svc.example.test")),
            (0, snapshot(0, root)),
            (0, snapshot(3, "obsolete.example.test")),
        ];
        // Five possible deliveries at each position, including repeated responses.
        for sequence in 0..records.len().pow(3) {
            let mut state = State { snapshot: None, next_check: Instant::now() };
            let mut expected_version = 0;
            let mut expected = None;
            let mut rest = sequence;
            for _ in 0..3 {
                let (version, bytes) = &records[rest % records.len()];
                rest /= records.len();
                let previous_check = state.next_check;
                state.refresh(root, &cache, bytes);
                let accepted = *version > expected_version || expected == Some(bytes);
                if *version > expected_version {
                    expected_version = *version;
                    expected = Some(bytes);
                }
                if !accepted {
                    assert_eq!(state.next_check, previous_check);
                }
                assert_eq!(state.snapshot.as_ref().map(|d| d.version), expected.map(|_| expected_version));
                let disk = fs::read(&cache).ok();
                assert_eq!(disk.as_ref(), expected);
                assert!(state.snapshot == disk.as_deref().and_then(|raw| decode(raw, root)));
            }
            if expected.is_some() { fs::remove_file(&cache).unwrap(); }
        }
    }

    #[test]
    fn accepts_only_the_root_and_service_hosts() {
        let root = "example.test";
        let mut value = json!({"schema":1,"version":2,"root":root,"services":{
            "account":root,"game":"www.example.test","gateway":"retained-route.svc.example.test","messages":root
        }});
        assert!(decode(&serde_json::to_vec(&value).unwrap(), root).is_some());
        for invalid in ["downloads.example.test", "game.example.test", "https://example.test",
                        "example.test:443", "example.test.attacker.test", "example.test.", ".svc.example.test",
                        "unsafe/path.svc.example.test", "-host.svc.example.test"] {
            value["services"]["gateway"] = json!(invalid);
            assert!(decode(&serde_json::to_vec(&value).unwrap(), root).is_none());
        }
    }
}
