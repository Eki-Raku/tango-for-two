//! Personal model and search settings, strictly scoped to the verified local account.
use crate::{
    local_chat::shared_game, native_auth::native_session, native_session::SessionSnapshot,
};
use jiff::Timestamp;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, future::Future, sync::Arc, time::Duration};
use t2_core::{
    domain::billing::RequestId,
    personal_settings::{
        self, ConnectionInput, PersonalSecretStore, RoutesInput, SearchInput, SecretChanges,
    },
    providers::gateway::{OfficialGateway, ProviderError},
    storage::memory_recall::RecallMode,
    storage::model_gateway::{
        dispatch_custom_chat_with_result as dispatch_registered_custom_chat,
        hide_legacy_platform_pricing, load_account_usage, CachedAccountUsage, GatewayDispatchError,
        CURRENT_METERING_VERSION,
    },
    AccountDb, AccountGate, AccountScope, DomainResult, SessionStamp, T2Error,
};
use tauri::AppHandle;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::Manager;

mod probes;
mod usage;

use probes::{
    run_sync_catalog, run_test_connection, run_test_search, ConnectionTestInput, SearchTestInput,
};
use usage::{apply_account_usage_refresh, fetch_account_usage, run_usage_overview};

type WireError = String;
const UNAVAILABLE: &str = "本机设置暂不可用";
const REPLACED: &str = "账号会话已变更";
const INVALID: &str = "无效的个人设置操作";
static RECALL_SETTINGS_SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Deserialize)]
struct RecallModeResponse {
    mode: RecallMode,
}

#[cfg(target_os = "android")]
type SystemStore = crate::android_credentials::AndroidPersonalCredentials;
#[cfg(any(target_os = "macos", target_os = "windows"))]
type SystemStore = Arc<crate::desktop_credentials::PersonalCredentials>;

pub(crate) struct AccountSecrets {
    namespace: String,
    store: SystemStore,
}

impl AccountSecrets {
    fn namespace(scope: &AccountScope) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!("{}:{}", scope.backend_origin(), scope.user_id()))
        )
    }

    pub(crate) fn new(app: &AppHandle, scope: &AccountScope) -> Self {
        let namespace = Self::namespace(scope);
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let store = app.state::<SystemStore>().inner().clone();
        #[cfg(target_os = "android")]
        let store = {
            let _ = app;
            crate::android_credentials::AndroidPersonalCredentials
        };
        Self { namespace, store }
    }

    fn entry(&self, reference: &str) -> DomainResult<String> {
        let (resource, id) = reference
            .rsplit_once('-')
            .ok_or(T2Error::LocalStorage("invalid personal key reference"))?;
        let valid_id = id.len() == 32
            && id
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
        let valid_resource = matches!(resource, "search-baidu" | "search-brave")
            || resource
                .strip_prefix("model-")
                .is_some_and(|id| id.parse::<i64>().is_ok_and(|id| id > 0));
        if !valid_id || !valid_resource {
            return Err(T2Error::LocalStorage("invalid personal key reference"));
        }
        Ok(format!("{}-{reference}", self.namespace))
    }

    /// For the native gateway only. The caller must resolve the reference
    /// from its current account's verified route, never an IPC argument.
    pub(crate) fn read_model_key(&self, connection_id: i64, reference: &str) -> DomainResult<Option<String>> {
        let entry = self.entry(reference)?;
        if connection_id <= 0 || !reference.starts_with(&format!("model-{connection_id}-")) {
            return Err(T2Error::LocalStorage("invalid model key reference"));
        }
        self.store
            .read(&entry)
            .map_err(|_| SECURE_STORE_UNAVAILABLE)
    }

    pub(crate) fn read_search_key(
        &self,
        provider: &str,
        reference: &str,
    ) -> DomainResult<Option<String>> {
        if !matches!(provider, "baidu" | "brave")
            || !reference.starts_with(&format!("search-{provider}-"))
        {
            return Err(T2Error::LocalStorage("invalid search key reference"));
        }
        self.store
            .read(&self.entry(reference)?)
            .map_err(|_| SECURE_STORE_UNAVAILABLE)
    }
}

/// Native chat runner integration. A request must already be registered by
/// the caller's account-scoped chat transaction. No command exposes this API.
pub(crate) async fn dispatch_custom_chat_with_result(
    app: &AppHandle,
    expected: &SessionSnapshot,
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    request_id: &RequestId,
    payload: &Value,
    guard: impl Fn(&rusqlite::Connection) -> DomainResult<()>,
    apply: impl FnOnce(&rusqlite::Transaction<'_>, &Value) -> DomainResult<()>,
) -> Result<Value, GatewayDispatchError> {
    let session = native_session(app);
    let scope = AccountScope::new(&expected.scope.backend, &expected.scope.account_id)?;
    // AccountDb enforces its own scope against this stamp on every operation.
    if *stamp != SessionStamp::new(scope.clone(), expected.generation) {
        return Err(T2Error::LocalSessionChanged.into());
    }
    session
        .verified_status_for(expected)
        .map_err(|_| T2Error::LocalSessionChanged)?;
    let secrets = AccountSecrets::new(app, &scope);
    let result = dispatch_registered_custom_chat(
        db,
        gate,
        stamp,
        request_id,
        payload,
        guard,
        |id, reference| secrets.read_model_key(id, reference),
        apply,
    )
    .await;
    session
        .verified_status_for(expected)
        .map_err(|_| T2Error::LocalSessionChanged)?;
    result
}

const SECURE_STORE_UNAVAILABLE: T2Error =
    T2Error::LocalStorage("personal credential store unavailable");

impl PersonalSecretStore for AccountSecrets {
    fn has(&self, reference: &str) -> DomainResult<bool> {
        self.store
            .has(&self.entry(reference)?)
            .map_err(|_| SECURE_STORE_UNAVAILABLE)
    }

    fn put(&self, reference: &str, key: &str) -> DomainResult<()> {
        self.store
            .put(&self.entry(reference)?, key)
            .map_err(|_| SECURE_STORE_UNAVAILABLE)
    }

    fn delete(&self, reference: &str) -> DomainResult<()> {
        self.store
            .delete(&self.entry(reference)?)
            .map_err(|_| SECURE_STORE_UNAVAILABLE)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersonalSettingsIdentity {
    generation: u64,
    backend_scope: String,
    account_id: String,
    session_id: String,
}

fn wire_error(error: T2Error) -> WireError {
    match error {
        T2Error::Validation(message) if message == "invalid local data" => INVALID.into(),
        T2Error::Validation(message) => message,
        T2Error::LocalSessionChanged | T2Error::LocalAccountRestricted => REPLACED.into(),
        _ => UNAVAILABLE.into(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MemoryRetrievalInput {
    mode: RecallMode,
}

enum Operation {
    Models,
    Search,
    Usage,
    AddConnection(ConnectionInput),
    EditConnection(i64, ConnectionInput),
    RemoveConnection(i64),
    GetCatalog(i64),
    SyncCatalog(i64),
    TestConnection(i64, ConnectionTestInput),
    SaveRoutes(RoutesInput),
    SaveSearch(SearchInput),
    TestSearch(SearchTestInput),
    SaveMemoryRetrieval(MemoryRetrievalInput),
    RebuildMemoryIndex(i64),
}

fn parse_body<T: serde::de::DeserializeOwned>(body: Option<Value>) -> Result<T, WireError> {
    body.and_then(|value| serde_json::from_value(value).ok())
        .ok_or_else(|| INVALID.into())
}

fn parse_connection_id(part: &str) -> Result<i64, WireError> {
    part.parse::<i64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or_else(|| INVALID.to_string())
}

impl Operation {
    fn parse(method: &str, path: &str, body: Option<Value>) -> Result<Self, WireError> {
        match (method, path) {
            ("GET", "/my/models") if body.is_none() => Ok(Self::Models),
            ("GET", "/my/models/search-api") if body.is_none() => Ok(Self::Search),
            ("GET", "/personal-usage") if body.is_none() => Ok(Self::Usage),
            ("POST", "/my/models/connections") => Ok(Self::AddConnection(parse_body(body)?)),
            ("PUT", "/my/models/routes") => {
                let input: RoutesInput = parse_body(body)?;
                input.reject_readonly_purposes().map_err(wire_error)?;
                Ok(Self::SaveRoutes(input))
            }
            ("PUT", "/my/models/search-api") => Ok(Self::SaveSearch(parse_body(body)?)),
            ("POST", "/my/models/search-api/test") => Ok(Self::TestSearch(parse_body(body)?)),
            ("PUT", "/my/models/memory-retrieval") => {
                Ok(Self::SaveMemoryRetrieval(parse_body(body)?))
            }
            ("POST", _) if body.is_none() && path.starts_with("/my/models/memory-index/") => {
                let role = path
                    .strip_prefix("/my/models/memory-index/")
                    .and_then(|part| part.strip_suffix("/rebuild"))
                    .and_then(|part| part.parse::<i64>().ok())
                    .filter(|id| *id > 0)
                    .ok_or_else(|| INVALID.to_string())?;
                Ok(Self::RebuildMemoryIndex(role))
            }
            _ => {
                let rest = path
                    .strip_prefix("/my/models/connections/")
                    .ok_or_else(|| INVALID.to_string())?;
                if let Some(id_part) = rest.strip_suffix("/catalog") {
                    let id = parse_connection_id(id_part)?;
                    return match method {
                        "GET" if body.is_none() => Ok(Self::GetCatalog(id)),
                        _ => Err(INVALID.into()),
                    };
                }
                if let Some(id_part) = rest.strip_suffix("/catalog/sync") {
                    let id = parse_connection_id(id_part)?;
                    return match method {
                        "POST" if body.is_none() => Ok(Self::SyncCatalog(id)),
                        _ => Err(INVALID.into()),
                    };
                }
                if let Some(id_part) = rest.strip_suffix("/test") {
                    let id = parse_connection_id(id_part)?;
                    return match method {
                        "POST" => Ok(Self::TestConnection(id, parse_body(body)?)),
                        _ => Err(INVALID.into()),
                    };
                }
                let id = parse_connection_id(rest)?;
                match method {
                    "PATCH" => Ok(Self::EditConnection(id, parse_body(body)?)),
                    "DELETE" if body.is_none() => Ok(Self::RemoveConnection(id)),
                    _ => Err(INVALID.into()),
                }
            }
        }
    }
}

struct VerifiedContext {
    current: SessionSnapshot,
    stamp: SessionStamp,
    store: AccountSecrets,
    db: Arc<AccountDb>,
    gate: Arc<AccountGate>,
}

fn open_verified_context(
    app: &AppHandle,
    identity: &PersonalSettingsIdentity,
) -> Result<VerifiedContext, WireError> {
    let session = native_session(app);
    let (_, current, _) = session
        .verified_status()
        .map_err(|_| UNAVAILABLE.to_string())?;
    let current = current
        .filter(|current| {
            current.generation == identity.generation
                && current.scope.backend == identity.backend_scope
                && current.scope.account_id == identity.account_id
                && current.scope.session_id == identity.session_id
        })
        .ok_or_else(|| REPLACED.to_string())?;
    let scope =
        AccountScope::new(&current.scope.backend, &current.scope.account_id).map_err(wire_error)?;
    let stamp = SessionStamp::new(scope.clone(), current.generation);
    let store = AccountSecrets::new(app, &scope);
    let db = crate::local_game::database(app, scope).map_err(str::to_string)?;
    let gate = session
        .while_current(&current, || crate::local_game::gate(app, &stamp))
        .map_err(|_| REPLACED.to_string())?
        .map_err(str::to_string)?;
    Ok(VerifiedContext {
        current,
        stamp,
        store,
        db,
        gate,
    })
}

#[tauri::command]
pub async fn local_personal_settings(
    app: AppHandle,
    method: String,
    path: String,
    body: Option<Value>,
    identity: PersonalSettingsIdentity,
) -> Result<Value, WireError> {
    let operation = Operation::parse(&method, &path, body)?;
    match operation {
        Operation::Models => run_models(app, identity).await,
        Operation::Usage => run_usage_overview(app, identity).await,
        Operation::SyncCatalog(id) => run_sync_catalog(app, identity, id).await,
        Operation::TestConnection(id, input) => run_test_connection(app, identity, id, input).await,
        Operation::TestSearch(input) => run_test_search(app, identity, input).await,
        operation @ (Operation::SaveMemoryRetrieval(_) | Operation::RebuildMemoryIndex(_)) => {
            run_shared_recall_operation(app, identity, operation).await
        }
        sync_op => run_sync_operation(app, identity, sync_op).await,
    }
}

async fn run_shared_recall_operation(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
    operation: Operation,
) -> Result<Value, WireError> {
    let _sync = RECALL_SETTINGS_SYNC.lock().await;
    let app_read = app.clone();
    let ctx =
        tauri::async_runtime::spawn_blocking(move || open_verified_context(&app_read, &identity))
            .await
            .map_err(|_| UNAVAILABLE.to_string())??;
    let session = native_session(&app);
    match operation {
        Operation::SaveMemoryRetrieval(input) => {
            let saved: RecallModeResponse = shared_game::request_for_session(
                &session,
                ctx.current.clone(),
                reqwest::Method::PUT,
                "account/recall-mode",
                Some(&json!({"mode": input.mode})),
            )
            .await
            .map_err(wire_error)?;
            if saved.mode != input.mode {
                return Err(UNAVAILABLE.into());
            }
            tauri::async_runtime::spawn_blocking(move || {
                session
                    .while_current(&ctx.current, || {
                        ctx.db
                            .write(&ctx.gate, &ctx.stamp, |db| {
                                personal_settings::write_memory_retrieval(db, saved.mode.as_str())
                            })
                            .map_err(wire_error)
                    })
                    .map_err(|_| REPLACED.to_owned())?
            })
            .await
            .map_err(|_| UNAVAILABLE.to_string())??;
            Ok(json!({"mode":saved.mode}))
        }
        Operation::RebuildMemoryIndex(role) => {
            let owner = ctx.current.scope.account_id.clone();
            let db = ctx.db;
            let gate = ctx.gate;
            let stamp = ctx.stamp;
            let role_id: uuid::Uuid = tauri::async_runtime::spawn_blocking(move || {
                db.read(&gate, &stamp, |conn| {
                    let role = t2_core::role_assets::shared::cached_role(conn, &owner, role)?;
                    Ok(serde_json::from_value(role["role_id"].clone())?)
                })
            })
            .await
            .map_err(|_| UNAVAILABLE.to_string())?
            .map_err(wire_error)?;
            shared_game::request_for_session(
                &session,
                ctx.current,
                reqwest::Method::POST,
                &format!("roles/{role_id}/recall-rebuild"),
                None,
            )
            .await
            .map_err(wire_error)
        }
        _ => Err(INVALID.into()),
    }
}

async fn run_models(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
) -> Result<Value, WireError> {
    let app_read = app.clone();
    let ctx =
        tauri::async_runtime::spawn_blocking(move || open_verified_context(&app_read, &identity))
            .await
            .map_err(|_| UNAVAILABLE.to_string())??;
    // Order both sources by the start of the refresh, even if fallback takes longer.
    let fetched_at = Timestamp::now();
    let token = &ctx.current.tokens.access_token;
    let refreshed = match OfficialGateway::for_backend(&ctx.current.scope.backend) {
        Ok(gateway) => {
            fetch_platform_package(
                fetch_account_usage(&gateway, token, fetched_at),
                || gateway.access_me(token),
                fetched_at,
            )
            .await
        }
        Err(_) => None,
    };
    let _sync = RECALL_SETTINGS_SYNC.lock().await;
    let recalled_mode = shared_game::request_for_session::<RecallModeResponse>(
        &native_session(&app),
        ctx.current.clone(),
        reqwest::Method::GET,
        "account/recall-mode",
        None,
    )
    .await
    .ok()
    .map(|value| value.mode);
    tauri::async_runtime::spawn_blocking(move || {
        let session = native_session(&app);
        remove_obsolete_secrets(&ctx);
        let presence = ModelKeyPresence::read(&ctx).map_err(wire_error)?;
        session
            .while_current(&ctx.current, || {
                let owner = &ctx.current.scope.account_id;
                let synced = apply_platform_package_refresh(
                    &ctx.db,
                    &ctx.gate,
                    &ctx.stamp,
                    owner,
                    refreshed.as_ref(),
                )
                .map_err(wire_error)?;
                if let Some(mode) = recalled_mode {
                    ctx.db
                        .write(&ctx.gate, &ctx.stamp, |db| {
                            personal_settings::write_memory_retrieval(db, mode.as_str())
                        })
                        .map_err(wire_error)?;
                }
                ctx.db
                    .read(&ctx.gate, &ctx.stamp, |db| {
                        presence.verify(db)?;
                        model_settings(db, owner, synced, |reference| {
                            Ok(presence.available.contains(reference))
                        })
                    })
                    .map_err(wire_error)
            })
            .map_err(|_| REPLACED.to_string())?
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

fn remove_obsolete_secrets(ctx: &VerifiedContext) {
    let _ = personal_settings::cleanup_personal_secrets(&ctx.db, &ctx.gate, &ctx.stamp, &ctx.store);
}

fn commit_secret_settings(
    app: &AppHandle,
    ctx: &VerifiedContext,
    changes: SecretChanges<'_>,
    write: impl FnOnce(&rusqlite::Transaction<'_>) -> DomainResult<Value>,
) -> Result<Value, WireError> {
    let session = native_session(app);
    let result = session
        .while_current(&ctx.current, || ctx.db.write(&ctx.gate, &ctx.stamp, write))
        .map_err(|_| REPLACED.to_owned())?
        .map_err(wire_error)?;
    changes.commit();
    remove_obsolete_secrets(ctx);
    session
        .verified_status_for(&ctx.current)
        .map_err(|_| REPLACED.to_owned())?;
    Ok(result)
}

fn save_model_connection(
    app: &AppHandle,
    ctx: &VerifiedContext,
    id: Option<i64>,
    input: ConnectionInput,
) -> Result<Value, WireError> {
    let mut update = if id.is_some() {
        ctx.db.read(&ctx.gate, &ctx.stamp, |db| {
            personal_settings::prepare_connection(db, id, input)
        })
    } else {
        ctx.db.write(&ctx.gate, &ctx.stamp, |tx| {
            personal_settings::prepare_connection(tx, id, input)
        })
    }
    .map_err(wire_error)?;
    let mut changes = SecretChanges::for_account(&ctx.store, &ctx.db, &ctx.gate, &ctx.stamp)
        .map_err(wire_error)?;
    update.stage(&mut changes).map_err(wire_error)?;
    commit_secret_settings(app, ctx, changes, |tx| Ok(json!(update.write(tx)?)))
}

async fn run_sync_operation(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
    operation: Operation,
) -> Result<Value, WireError> {
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = open_verified_context(&app, &identity)?;
        let session = native_session(&app);
        remove_obsolete_secrets(&ctx);
        let operation = match operation {
            Operation::AddConnection(input) => {
                return save_model_connection(&app, &ctx, None, input)
            }
            Operation::EditConnection(id, input) => {
                return save_model_connection(&app, &ctx, Some(id), input)
            }
            Operation::SaveSearch(input) => {
                let mut update = ctx
                    .db
                    .read(&ctx.gate, &ctx.stamp, |db| {
                        personal_settings::prepare_search(db, input)
                    })
                    .map_err(wire_error)?;
                let mut changes =
                    SecretChanges::for_account(&ctx.store, &ctx.db, &ctx.gate, &ctx.stamp)
                        .map_err(wire_error)?;
                update.stage(&mut changes).map_err(wire_error)?;
                return commit_secret_settings(&app, &ctx, changes, |db| {
                    Ok(json!(update.write(db)?))
                });
            }
            operation => operation,
        };
        if matches!(&operation, Operation::Search) {
            let read_settings = || {
                ctx.db
                    .read(&ctx.gate, &ctx.stamp, personal_settings::stored_search)
            };
            let (provider, reference) = read_settings().map_err(wire_error)?;
            let present = reference
                .as_deref()
                .map(|key| ctx.store.has(key))
                .transpose()
                .map_err(wire_error)?
                .unwrap_or(false);
            if read_settings().map_err(wire_error)? != (provider.clone(), reference) {
                return Err("搜索设置已变更，请重新读取".into());
            }
            session
                .verified_status_for(&ctx.current)
                .map_err(|_| REPLACED.to_owned())?;
            return Ok(json!({ "provider": provider, "has_api_key": present }));
        }
        let model_presence = matches!(&operation, Operation::SaveRoutes(_))
            .then(|| ModelKeyPresence::read(&ctx))
            .transpose()
            .map_err(wire_error)?;
        let result = session
            .while_current(&ctx.current, || {
                crate::local_game::gate(&app, &ctx.stamp).map_err(str::to_owned)?;
                if let Operation::GetCatalog(id) = operation {
                    return ctx
                        .db
                        .read(&ctx.gate, &ctx.stamp, |db| {
                            Ok(json!(personal_settings::connection_catalog(db, id)?))
                        })
                        .map_err(wire_error);
                }
                let result = ctx
                    .db
                    .write(&ctx.gate, &ctx.stamp, |db| {
                        Ok(match operation {
                            Operation::RemoveConnection(id) => {
                                personal_settings::delete_connection(db, id)?;
                                json!({})
                            }
                            Operation::SaveRoutes(input) => {
                                let presence = model_presence
                                    .as_ref()
                                    .ok_or(T2Error::LocalStorage("missing model key presence"))?;
                                let has_key =
                                    |reference: &str| Ok(presence.available.contains(reference));
                                presence.verify(db)?;
                                personal_settings::write_routes(db, has_key, input)?;
                                model_settings(db, &identity.account_id, None, has_key)?
                            }
                            _ => {
                                return Err(T2Error::LocalStorage("unexpected settings operation"))
                            }
                        })
                    })
                    .map_err(wire_error)?;
                Ok(result)
            })
            .map_err(|_| REPLACED.to_string())??;
        remove_obsolete_secrets(&ctx);
        session
            .verified_status_for(&ctx.current)
            .map_err(|_| REPLACED.to_owned())?;
        Ok(result)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

struct ModelKeyPresence {
    references: Vec<String>,
    available: HashSet<String>,
}

impl ModelKeyPresence {
    fn read(ctx: &VerifiedContext) -> DomainResult<Self> {
        let references = ctx
            .db
            .read(&ctx.gate, &ctx.stamp, personal_settings::model_key_refs)?;
        let mut available = HashSet::new();
        for reference in &references {
            if ctx.store.has(reference)? {
                available.insert(reference.clone());
            }
        }
        Ok(Self {
            references,
            available,
        })
    }

    fn verify(&self, db: &rusqlite::Connection) -> DomainResult<()> {
        if personal_settings::model_key_refs(db)? != self.references {
            return Err(T2Error::Validation("模型连接已更新，请重新读取".into()));
        }
        Ok(())
    }
}

const ACCESS_PLATFORM_PACKAGE_KEY: &str = "official-platform-package";

#[derive(Clone, Copy, PartialEq, Eq)]
enum PlatformPackageSource {
    Usage,
    Access,
}

#[derive(Deserialize, Serialize)]
struct PlatformPackageSnapshot {
    group: Value,
    // A cached snapshot must carry the key even when the package was cleared.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    platform_package: Option<Value>,
    fetched_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pricing_unit_version: Option<u64>,
}

enum PlatformPackageRefresh {
    Usage(CachedAccountUsage),
    Access(PlatformPackageSnapshot),
}

fn package_routes(package: &Value) -> Option<&[Value]> {
    package.get("routes")?.as_array().map(Vec::as_slice)
}

fn has_legacy_route_pricing(package: &Value) -> bool {
    package_routes(package).is_some_and(|routes| {
        routes.iter().any(|route| {
            let pricing = &route["pricing"];
            pricing.get("mode").is_none() && pricing.get("unit").is_some()
        })
    })
}

fn catalog_fields(value: &Value, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|&key| {
                let field = value.get(key)?;
                (!field.is_object() && !field.is_array()).then(|| (key.to_owned(), field.clone()))
            })
            .collect(),
    )
}

impl PlatformPackageSnapshot {
    fn from_package(
        group: Value,
        package: &Value,
        fetched_at: Timestamp,
        pricing_unit_version: Option<u64>,
    ) -> Option<Self> {
        let platform_package = if package.is_null() {
            None
        } else {
            Some(sanitize_platform_package(package)?)
        };
        Some(Self {
            group,
            platform_package,
            fetched_at,
            pricing_unit_version,
        })
    }

    fn cache_order(&self) -> (bool, i64) {
        (
            self.pricing_unit_version == Some(CURRENT_METERING_VERSION),
            self.fetched_at.as_microsecond(),
        )
    }

    fn from_access(data: &Value, fetched_at: Timestamp) -> Option<Self> {
        let package = data.get("platform_package")?;
        // Access may omit a version. Its pricing shape identifies the old contract.
        if data
            .get("pricing_unit_version")
            .is_some_and(|version| version.as_u64() != Some(CURRENT_METERING_VERSION))
            || has_legacy_route_pricing(package)
        {
            return None;
        }
        let mut group = catalog_fields(
            &data["group"],
            &[
                "id",
                "code",
                "name",
                "enabled",
                "builtin",
                "package_id",
                "package_revision_id",
                "credits_per_cycle",
                "commercial_tier",
                "expires_at",
            ],
        );
        if let Some(pending) = data["group"].get("pending") {
            group["pending"] = if pending.is_null() {
                Value::Null
            } else {
                catalog_fields(
                    pending,
                    &[
                        "group_id",
                        "group_name",
                        "commercial_tier",
                        "effective_at",
                        "expires_at",
                    ],
                )
            };
        }
        Self::from_package(group, package, fetched_at, Some(CURRENT_METERING_VERSION))
    }

    fn from_usage(cached: &CachedAccountUsage) -> Option<Self> {
        let package = cached.report.platform_package.as_ref()?;
        Self::from_package(
            cached.report.group.clone(),
            package,
            cached.fetched_at,
            cached.report.metering_version,
        )
    }
}

fn public_decimal(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    if text.len() > 150 || text.starts_with('-') {
        return None;
    }
    let start = text.strip_prefix('+').unwrap_or(text);
    if !start.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    // Check finiteness without converting the value used for display or calculation.
    text.parse::<f64>().ok()?.is_finite().then_some(text)
}

pub(crate) fn sanitize_route_pricing(pricing: &Value) -> Option<Value> {
    match pricing.get("mode")?.as_str()? {
        "token" => Some(json!({
            "mode": "token",
            "input_per_1m": public_decimal(&pricing["input_per_1m"])?,
            "output_per_1m": public_decimal(&pricing["output_per_1m"])?,
        })),
        "request" => Some(json!({
            "mode": "request",
            "unit_rate": public_decimal(&pricing["unit_rate"])?,
        })),
        "tiered_expr" => Some(json!({ "mode": "tiered_expr" })),
        _ => None,
    }
}

pub(crate) fn sanitize_platform_package(package: &Value) -> Option<Value> {
    let routes = package_routes(package)?;
    let mut platform_package = catalog_fields(package, &["id", "name", "revision_id"]);
    platform_package["routes"] = Value::Array(
        routes
            .iter()
            .filter(|route| route.is_object())
            .map(|route| {
                let mut public = catalog_fields(
                    route,
                    &[
                        "purpose",
                        "model",
                        "model_name",
                        "thinking",
                        "web_search_adapter",
                        "fallback_to_platform",
                    ],
                );
                if let Some(pricing) = route.get("pricing") {
                    if pricing.is_null() {
                        public["pricing"] = Value::Null;
                    } else if let Some(pricing) = sanitize_route_pricing(pricing) {
                        public["pricing"] = pricing;
                    }
                }
                public
            })
            .collect(),
    );
    Some(platform_package)
}

async fn fetch_platform_package<F>(
    usage: impl Future<Output = Result<CachedAccountUsage, ProviderError>>,
    access_me: impl FnOnce() -> F,
    fetched_at: Timestamp,
) -> Option<PlatformPackageRefresh>
where
    F: Future<Output = DomainResult<Value>>,
{
    if let Ok(cached) = usage.await {
        if cached
            .report
            .platform_package
            .as_ref()
            .is_some_and(|package| package.is_null() || package_routes(package).is_some())
        {
            return Some(PlatformPackageRefresh::Usage(cached));
        }
    }
    let data = tokio::time::timeout(Duration::from_secs(3), access_me())
        .await
        .ok()?
        .ok()?;
    PlatformPackageSnapshot::from_access(&data, fetched_at).map(PlatformPackageRefresh::Access)
}

fn load_access_platform_package(
    db: &rusqlite::Connection,
    owner: &str,
) -> DomainResult<Option<PlatformPackageSnapshot>> {
    let saved: Option<String> = db
        .query_row(
            "SELECT value FROM system_settings WHERE owner_user_id=?1 AND key=?2 AND is_encrypted=0",
            (owner, ACCESS_PLATFORM_PACKAGE_KEY),
            |row| row.get(0),
        )
        .optional()?;
    Ok(saved
        .and_then(|value| serde_json::from_str::<PlatformPackageSnapshot>(&value).ok())
        .and_then(|mut snapshot| {
            if snapshot
                .platform_package
                .as_ref()
                .is_some_and(has_legacy_route_pricing)
            {
                snapshot.pricing_unit_version = None;
            }
            if snapshot.pricing_unit_version != Some(CURRENT_METERING_VERSION) {
                hide_legacy_platform_pricing(&mut snapshot.group, snapshot.platform_package.as_mut());
            }
            if let Some(package) = &mut snapshot.platform_package {
                *package = sanitize_platform_package(package)?;
            }
            Some(snapshot)
        }))
}

fn cache_access_platform_package(
    tx: &rusqlite::Transaction<'_>,
    owner: &str,
    snapshot: &PlatformPackageSnapshot,
) -> DomainResult<bool> {
    if load_access_platform_package(tx, owner)?
        .is_some_and(|saved| saved.cache_order() >= snapshot.cache_order())
    {
        return Ok(false);
    }
    let changed = tx.execute(
        "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
         VALUES (?1,?2,?3,0,CURRENT_TIMESTAMP)
         ON CONFLICT(owner_user_id,key) DO UPDATE SET value=excluded.value,
            is_encrypted=0,updated_at=excluded.updated_at",
        (
            owner,
            ACCESS_PLATFORM_PACKAGE_KEY,
            serde_json::to_string(snapshot)?,
        ),
    )?;
    Ok(changed == 1)
}

fn apply_platform_package_refresh(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    owner: &str,
    refreshed: Option<&PlatformPackageRefresh>,
) -> DomainResult<Option<(PlatformPackageSource, i64)>> {
    match refreshed {
        Some(PlatformPackageRefresh::Usage(cached)) => {
            let (usage_at, access_stored) =
                apply_account_usage_refresh(db, gate, stamp, owner, Some(cached))?;
            Ok(usage_at
                .map(|at| (PlatformPackageSource::Usage, at.as_microsecond()))
                .or_else(|| {
                    access_stored.then_some((
                        PlatformPackageSource::Access,
                        cached.fetched_at.as_microsecond(),
                    ))
                }))
        }
        Some(PlatformPackageRefresh::Access(snapshot)) => {
            let stored = db.write(gate, stamp, |tx| {
                cache_access_platform_package(tx, owner, snapshot)
            })?;
            Ok(stored.then_some((
                PlatformPackageSource::Access,
                snapshot.fetched_at.as_microsecond(),
            )))
        }
        None => Ok(None),
    }
}

fn model_settings(
    db: &rusqlite::Connection,
    owner: &str,
    synced: Option<(PlatformPackageSource, i64)>,
    has_key: impl Fn(&str) -> DomainResult<bool>,
) -> DomainResult<Value> {
    let mut group = json!({
        "id": 1,
        "code": "local",
        "name": "本机模式",
        "enabled": true,
        "builtin": true,
        "package_id": 1,
        "credits_per_cycle": null,
        "commercial_tier": null,
        "expires_at": null,
    });
    let mut platform_package = json!({
        "id": 0, "name": "平台套餐", "revision_id": 0, "routes": [],
    });
    let usage = match load_account_usage(db) {
        Ok(cached) => cached
            .as_ref()
            .and_then(PlatformPackageSnapshot::from_usage),
        Err(T2Error::Serialization(_)) => None,
        Err(error) => return Err(error),
    };
    let access = load_access_platform_package(db, owner)?;
    let latest = [
        (PlatformPackageSource::Access, access),
        (PlatformPackageSource::Usage, usage),
    ]
    .into_iter()
    .filter_map(|(source, snapshot)| Some((source, snapshot?)))
    .max_by_key(|(_, snapshot)| snapshot.cache_order());
    let sync_status = if let Some((source, snapshot)) = latest {
        if let Some(package) = snapshot.platform_package {
            platform_package = package;
        }
        if snapshot
            .group
            .as_object()
            .is_some_and(|group| !group.is_empty())
        {
            group = snapshot.group;
        }
        if synced == Some((source, snapshot.fetched_at.as_microsecond())) {
            "fresh"
        } else {
            "cached"
        }
    } else {
        "unavailable"
    };
    Ok(json!({
        "purposes": personal_settings::PURPOSES,
        "readonly_purposes": personal_settings::READONLY_PURPOSES,
        "route_parents": personal_settings::PURPOSES.into_iter()
            .filter_map(|purpose| personal_settings::model_parent(purpose).map(|parent| (purpose, parent)))
            .collect::<std::collections::BTreeMap<_,_>>(),
        "connections": personal_settings::connections(db, has_key)?,
        "routes": personal_settings::routes(db)?,
        "memory_retrieval_mode": personal_settings::memory_retrieval(db)?,
        "platform_package": platform_package,
        "platform_package_sync_status": sync_status,
        "group": group,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::SignedDuration;
    use t2_core::{
        domain::billing::{AccountUsage, CreditCycle, Credits, UsageTotals},
        storage::model_gateway::cache_account_usage,
        AccountStatus,
    };

    pub(super) struct ModelSettingsAccount {
        pub(super) db: AccountDb,
        pub(super) gate: AccountGate,
        pub(super) stamp: SessionStamp,
        root: TestDirectory,
    }

    struct TestDirectory(std::path::PathBuf);
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    impl ModelSettingsAccount {
        pub(super) fn open() -> Self {
            let root = TestDirectory(
                std::env::temp_dir().join(format!("t2-model-settings-{}", uuid::Uuid::new_v4())),
            );
            let scope = AccountScope::new("https://qa.invalid", "alice").unwrap();
            let db = AccountDb::open(&root.0, scope.clone()).unwrap();
            let gate = AccountGate::default();
            let stamp = SessionStamp::new(scope, 1);
            gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
            Self {
                db,
                gate,
                stamp,
                root,
            }
        }

        fn write<T>(
            &self,
            f: impl FnOnce(&rusqlite::Transaction<'_>) -> DomainResult<T>,
        ) -> DomainResult<T> {
            self.db.write(&self.gate, &self.stamp, f)
        }

        pub(super) fn read(
            &self,
            synced: Option<(PlatformPackageSource, i64)>,
        ) -> DomainResult<Value> {
            self.db.read(&self.gate, &self.stamp, |conn| {
                model_settings(conn, "alice", synced, |_| Ok(false))
            })
        }

        fn refresh(&self, refresh: Option<&PlatformPackageRefresh>) -> DomainResult<Value> {
            let synced = apply_platform_package_refresh(
                &self.db,
                &self.gate,
                &self.stamp,
                "alice",
                refresh,
            )?;
            self.read(synced)
        }
    }

    fn usage_snapshot(
        fetched_at: Timestamp,
        group: Value,
        platform_package: Option<Value>,
    ) -> CachedAccountUsage {
        CachedAccountUsage {
            fetched_at,
            report: AccountUsage {
                metering_version: Some(CURRENT_METERING_VERSION),
                group,
                platform_package,
                cycle: CreditCycle {
                    id: "test-cycle".into(),
                    group_id: None,
                    starts_at: fetched_at - SignedDuration::from_hours(1),
                    ends_at: fetched_at + SignedDuration::from_hours(1),
                    grant: Credits::ZERO,
                    settled: Credits::ZERO,
                    configured: true,
                    ledger_remaining: Some(Credits::ZERO),
                    available: None,
                    balance_state: Some("unavailable".into()),
                    balance_as_of: None,
                },
                usage: UsageTotals::default(),
                totals: None,
                items: Vec::new(),
                unattributed_calls: 0,
            },
        }
    }

    pub(super) fn priced_package() -> (Value, Value) {
        let raw = json!({
            "id":7,"name":"测试套餐","revision_id":18,"api_key":"discard",
            "routes":[
                {"purpose":"chat","model":"fixture","model_name":"fixture","thinking":false,
                 "fallback_to_platform":true,"base_url":"discard","call_mode":"pinned","channel_id":42,
                 "_channel_connection":{"api_key":"discard"},
                 "pricing":{"mode":"token","input_rate":"1e-8","output_rate":"+2.0E-8",
                            "input_per_1m":"0.01","output_per_1m":"0.02","internal":"discard"}},
                {"purpose":"image","model_name":"fixture-image",
                 "pricing":{"mode":"request","unit_rate":"25","input_rate":"discard"}},
                {"purpose":"web_search","model_name":"fixture-search","web_search_adapter":"search_api","pricing":null},
                {"purpose":"memory","model_name":"fixture-memory","pricing":{"mode":"request","unit_rate":"-1"}},
                {"purpose":"vision","model_name":"fixture-vision","pricing":{"mode":"tiered_expr","billing_expr":"discard"}}
            ],
        });
        let public = json!({
            "id":7,"name":"测试套餐","revision_id":18,
            "routes":[
                {"purpose":"chat","model":"fixture","model_name":"fixture","thinking":false,"fallback_to_platform":true,
                 "pricing":{"mode":"token","input_per_1m":"0.01","output_per_1m":"0.02"}},
                {"purpose":"image","model_name":"fixture-image","pricing":{"mode":"request","unit_rate":"25"}},
                {"purpose":"web_search","model_name":"fixture-search","web_search_adapter":"search_api","pricing":null},
                {"purpose":"memory","model_name":"fixture-memory"},
                {"purpose":"vision","model_name":"fixture-vision","pricing":{"mode":"tiered_expr"}}
            ],
        });
        (raw, public)
    }

    #[test]
    fn pricing_accepts_nonnegative_decimal_strings_and_drops_only_invalid_fields() {
        for rate in [
            json!(null),
            json!(1),
            json!(""),
            json!("-0.1"),
            json!(" NaN"),
            json!("NaN"),
            json!("inf"),
            json!("1e309"),
            json!("1e"),
            json!("1_000"),
            json!("1".repeat(151)),
        ] {
            assert!(sanitize_route_pricing(&json!({"mode":"request","unit_rate":rate})).is_none());
        }
        for rate in ["0", "25", "+1.25E-2", "1e20", &"9".repeat(150)] {
            let price = json!({"mode":"request","unit_rate":rate});
            assert_eq!(sanitize_route_pricing(&price), Some(price));
        }
        assert!(sanitize_route_pricing(&json!({"mode":"other","unit_rate":"1"})).is_none());
        assert!(sanitize_route_pricing(&json!({"unit":"request","unit_rate":"1"})).is_none());
        let mut token = json!({
            "mode":"token",
            "input_per_1m":"1000000000000000000","output_per_1m":"0",
        });
        assert_eq!(sanitize_route_pricing(&token), Some(token.clone()));
        token["output_per_1m"] = json!("-1");
        assert_eq!(sanitize_route_pricing(&token), None);
        assert!(sanitize_route_pricing(&json!({"mode":"token","output_per_1m":"1"})).is_none());
        let (raw, public) = priced_package();
        assert_eq!(sanitize_platform_package(&raw), Some(public));
    }

    #[test]
    fn model_settings_project_valid_cached_package_and_group() {
        let account = ModelSettingsAccount::open();
        let fallback = account.read(None).unwrap();
        assert_eq!(
            fallback["platform_package"],
            json!({"id":0,"name":"平台套餐","revision_id":0,"routes":[]})
        );
        assert_eq!(fallback["group"]["code"], "local");
        assert_eq!(fallback["platform_package_sync_status"], "unavailable");

        let mut now = Timestamp::now();
        let group = json!({"id":42,"name":"订阅用户组","package_id":7});
        let package = json!({
            "id":7,"name":"订阅套餐","revision_id":18,
            "routes":[{"purpose":"chat","model":"fixture-model"}],
        });
        for (cached_group, cached_package, expected_group, expected_package) in [
            (
                group.clone(),
                None,
                &fallback["group"],
                &fallback["platform_package"],
            ),
            (
                group.clone(),
                Some(json!({"routes":{}})),
                &fallback["group"],
                &fallback["platform_package"],
            ),
            (group.clone(), Some(package.clone()), &group, &package),
            (
                json!({}),
                Some(package.clone()),
                &fallback["group"],
                &package,
            ),
        ] {
            now += SignedDuration::from_micros(1);
            let stored = account
                .write(|tx| {
                    cache_account_usage(tx, &usage_snapshot(now, cached_group, cached_package))
                })
                .unwrap();
            assert!(stored);
            let settings = account.read(None).unwrap();
            assert_eq!(&settings["group"], expected_group);
            assert_eq!(&settings["platform_package"], expected_package);
            assert_eq!(
                settings["platform_package_sync_status"],
                if expected_package == &package {
                    "cached"
                } else {
                    "unavailable"
                }
            );
        }
    }

    #[tokio::test]
    async fn access_cache_hides_v2_prices_until_a_v3_refresh() {
        let account = ModelSettingsAccount::open();
        let fetched_at = Timestamp::now();
        let (mut legacy_package, public_package) = priced_package();
        legacy_package["routes"][1]["pricing"] = json!({"unit":"request","unit_rate":"12500000"});
        let legacy = json!({
            "pricing_unit_version": 2,
            "group": {"id":42,"name":"原套餐分组","credits_per_cycle":"50000000"},
            "platform_package": legacy_package,
            "fetched_at": fetched_at + SignedDuration::from_secs(1),
        });
        account
            .write(|tx| {
                tx.execute(
                    "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
                 VALUES ('alice',?1,?2,0,CURRENT_TIMESTAMP)",
                    (ACCESS_PLATFORM_PACKAGE_KEY, legacy.to_string()),
                )?;
                Ok(())
            })
            .unwrap();

        let offline = account.refresh(None).unwrap();
        assert_eq!(offline["platform_package_sync_status"], "cached");
        assert_eq!(offline["platform_package"]["revision_id"], 18);
        let routes = offline["platform_package"]["routes"].as_array().unwrap();
        assert_eq!(routes[1]["model_name"], "fixture-image");
        assert!(routes.iter().all(|route| route.get("pricing").is_none()));
        assert_eq!(offline["group"]["name"], "原套餐分组");
        assert!(offline["group"]["credits_per_cycle"].is_null());
        for mut response in [
            legacy.clone(),
            json!({"group": legacy["group"],"platform_package": legacy_package}),
        ] {
            assert!(PlatformPackageSnapshot::from_access(&response, fetched_at).is_none());
            response["pricing_unit_version"] = json!(CURRENT_METERING_VERSION);
            assert!(PlatformPackageSnapshot::from_access(&response, fetched_at).is_none());
        }

        let response = json!({
            "pricing_unit_version": CURRENT_METERING_VERSION,
            "group": {"id":42,"name":"原套餐分组","credits_per_cycle":"100"},
            "platform_package": public_package,
        });
        let refresh = fetch_platform_package(
            std::future::ready(Err(ProviderError::DeliveryUnknown)),
            || std::future::ready(Ok(response)),
            fetched_at,
        )
        .await
        .unwrap();
        let fresh = account.refresh(Some(&refresh)).unwrap();
        assert_eq!(fresh["platform_package_sync_status"], "fresh");
        assert_eq!(fresh["platform_package"], public_package);
        assert_eq!(fresh["group"]["credits_per_cycle"], "100");
        let retained = account.refresh(None).unwrap();
        assert_eq!(retained["platform_package_sync_status"], "cached");
        assert_eq!(retained["platform_package"], fresh["platform_package"]);
        assert_eq!(retained["group"], fresh["group"]);
    }

    #[tokio::test]
    async fn explicit_null_from_usage_or_access_replaces_cached_routes() {
        for source in [PlatformPackageSource::Usage, PlatformPackageSource::Access] {
            let account = ModelSettingsAccount::open();
            let old_at = "2026-11-21T00:00:00.123001Z".parse::<Timestamp>().unwrap();
            let fetched_at = old_at + SignedDuration::from_micros(1);
            let old_group = json!({"id":42, "package_id":7});
            let package = json!({"id":7,"name":"旧套餐","revision_id":18,
                "routes":[{"purpose":"chat","model_name":"retired-model"}]});
            let usage = PlatformPackageRefresh::Usage(usage_snapshot(
                old_at,
                old_group.clone(),
                Some(package.clone()),
            ));
            account.refresh(Some(&usage)).unwrap();
            let access = PlatformPackageRefresh::Access(
                PlatformPackageSnapshot::from_access(
                    &json!({"group": old_group, "platform_package": package}),
                    old_at,
                )
                .unwrap(),
            );
            account.refresh(Some(&access)).unwrap();
            assert_eq!(account.refresh(None).unwrap()["platform_package"], package);

            let live_group = json!({"id":43, "name":"新分组", "package_id":null});
            let mut report =
                serde_json::to_value(usage_snapshot(fetched_at, live_group.clone(), None).report)
                    .unwrap();
            report["platform_package"] = Value::Null;
            let refresh = match source {
                PlatformPackageSource::Usage => {
                    fetch_platform_package(
                        std::future::ready(Ok(CachedAccountUsage {
                            report: serde_json::from_value(report).unwrap(),
                            fetched_at,
                        })),
                        || async { panic!("explicit null from usage is a live catalog refresh") },
                        fetched_at,
                    )
                    .await
                }
                PlatformPackageSource::Access => {
                    fetch_platform_package(
                        std::future::ready(Err(ProviderError::Http(403))),
                        || {
                            std::future::ready(Ok(
                                json!({"group":live_group,"platform_package":null}),
                            ))
                        },
                        fetched_at,
                    )
                    .await
                }
            };
            let empty = json!({"id":0,"name":"平台套餐","revision_id":0,"routes":[]});
            let fresh = account.refresh(Some(&refresh.unwrap())).unwrap();
            assert_eq!(fresh["platform_package_sync_status"], "fresh");
            assert_eq!(fresh["platform_package"], empty);
            assert_eq!(fresh["group"], live_group);
            account
                .db
                .read(&account.gate, &account.stamp, |conn| {
                    let cleared = load_access_platform_package(conn, "alice")?.unwrap();
                    assert_eq!(cleared.fetched_at, fetched_at);
                    assert!(cleared.platform_package.is_none());
                    if source == PlatformPackageSource::Usage {
                        let saved = load_account_usage(conn)?.unwrap();
                        assert_eq!(saved.fetched_at, fetched_at);
                        assert_eq!(saved.report.platform_package, Some(Value::Null));
                    }
                    Ok(())
                })
                .unwrap();

            let offline = account.refresh(None).unwrap();
            assert_eq!(offline["platform_package_sync_status"], "cached");
            assert_eq!(offline["platform_package"], empty);
            assert_eq!(offline["group"], live_group);

            let legacy_usage = usage_snapshot(
                fetched_at + SignedDuration::from_micros(1),
                json!({"id":44}),
                None,
            );
            apply_account_usage_refresh(
                &account.db,
                &account.gate,
                &account.stamp,
                "alice",
                Some(&legacy_usage),
            )
            .unwrap();
            assert_eq!(account.refresh(None).unwrap(), offline);
        }
    }

    #[test]
    fn explicit_package_refresh_survives_newer_usage_that_omits_the_package() {
        let at = |micros| Timestamp::UNIX_EPOCH + SignedDuration::from_micros(micros);
        let old_package = json!({"id":5,"routes":[{"purpose":"chat","model":"old"}]});
        let replacement = json!({"id":15,"routes":[{"purpose":"chat","model":"replacement"}]});
        let newest_package = json!({"id":25,"routes":[{"purpose":"chat","model":"newest"}]});
        for explicit in [Value::Null, replacement] {
            let account = ModelSettingsAccount::open();
            let empty = account.read(None).unwrap()["platform_package"].clone();
            let old = PlatformPackageRefresh::Usage(usage_snapshot(
                at(5),
                json!({"id":5}),
                Some(old_package.clone()),
            ));
            account.refresh(Some(&old)).unwrap();

            let omitted = usage_snapshot(at(20), json!({"id":20}), None);
            assert_eq!(
                apply_account_usage_refresh(
                    &account.db,
                    &account.gate,
                    &account.stamp,
                    "alice",
                    Some(&omitted),
                )
                .unwrap(),
                (Some(at(20)), false)
            );
            assert_eq!(account.read(None).unwrap()["platform_package"], old_package);

            let group = json!({"id":15});
            let late = PlatformPackageRefresh::Usage(usage_snapshot(
                at(15),
                group.clone(),
                Some(explicit.clone()),
            ));
            let fresh = account.refresh(Some(&late)).unwrap();
            let expected = if explicit.is_null() {
                &empty
            } else {
                &explicit
            };
            assert_eq!(&fresh["platform_package"], expected);
            assert_eq!(fresh["platform_package_sync_status"], "fresh");
            assert_eq!(fresh["group"], group);
            account
                .db
                .read(&account.gate, &account.stamp, |conn| {
                    let usage = load_account_usage(conn)?.unwrap();
                    assert_eq!(usage.fetched_at, at(20));
                    assert!(usage.report.platform_package.is_none());
                    assert_eq!(
                        load_access_platform_package(conn, "alice")?
                            .unwrap()
                            .fetched_at,
                        at(15)
                    );
                    Ok(())
                })
                .unwrap();
            let offline = account.read(None).unwrap();
            assert_eq!(&offline["platform_package"], expected);
            assert_eq!(offline["platform_package_sync_status"], "cached");

            let newest = PlatformPackageRefresh::Usage(usage_snapshot(
                at(25),
                json!({"id":25}),
                Some(newest_package.clone()),
            ));
            let fresh = account.refresh(Some(&newest)).unwrap();
            assert_eq!(fresh["platform_package"], newest_package);
            assert_eq!(fresh["platform_package_sync_status"], "fresh");
            let after_stale_refresh = account.refresh(Some(&late)).unwrap();
            assert_eq!(after_stale_refresh["platform_package"], newest_package);
            assert_eq!(
                after_stale_refresh["platform_package_sync_status"],
                "cached"
            );
        }
    }

    #[tokio::test]
    async fn usage_forbidden_falls_back_to_a_sanitized_account_scoped_access_catalog() {
        let account = ModelSettingsAccount::open();
        let now = "2026-11-21T00:00:00.123002Z".parse::<Timestamp>().unwrap();
        let (package, public_package) = priced_package();
        let access = json!({
            "group": {"id":42,"name":"测试分组","package_id":7,"internal_key":"discard"},
            "platform_package": package,
            "menus": [{"name":"discard"}],
        });
        let fallback = fetch_platform_package(
            std::future::ready(Err(ProviderError::Http(403))),
            || std::future::ready(Ok(access)),
            now,
        )
        .await;
        let fresh = account.refresh(fallback.as_ref()).unwrap();
        assert_eq!(fresh["platform_package_sync_status"], "fresh");
        assert_eq!(
            fresh["group"],
            json!({"id":42,"name":"测试分组","package_id":7})
        );
        assert_eq!(fresh["platform_package"], public_package);
        let offline = account.refresh(None).unwrap();
        assert_eq!(offline["platform_package_sync_status"], "cached");
        assert_eq!(offline["platform_package"], public_package);
        account
            .db
            .read(&account.gate, &account.stamp, |db| {
                let raw: String = db.query_row(
                    "SELECT value FROM system_settings WHERE owner_user_id='alice' AND key=?1",
                    [ACCESS_PLATFORM_PACKAGE_KEY],
                    |row| row.get(0),
                )?;
                assert_eq!(
                    serde_json::from_str::<Value>(&raw)?,
                    json!({
                        "group": fresh["group"],
                        "platform_package": fresh["platform_package"],
                        "fetched_at": now,
                        "pricing_unit_version": CURRENT_METERING_VERSION,
                    })
                );
                assert!(load_account_usage(db)?.is_none());
                assert!(load_access_platform_package(db, "bob")?.is_none());
                Ok(())
            })
            .unwrap();

        let usage = |fetched_at| {
            Ok(usage_snapshot(
                fetched_at,
                json!({"id":43}),
                Some(json!({"id":8,"routes":[]})),
            ))
        };
        let older = now - SignedDuration::from_micros(1);
        let refresh = fetch_platform_package(
            std::future::ready(usage(older)),
            || async { panic!("usage already provided the catalog") },
            older,
        )
        .await;
        let cached = account.refresh(refresh.as_ref()).unwrap();
        assert_eq!(cached["platform_package_sync_status"], "cached");
        assert_eq!(cached["platform_package"], fresh["platform_package"]);
        let same_time = PlatformPackageRefresh::Access(
            PlatformPackageSnapshot::from_access(
                &json!({"platform_package":{"id":9,"routes":[]}}),
                now,
            )
            .unwrap(),
        );
        assert_eq!(
            account.refresh(Some(&same_time)).unwrap()["platform_package"],
            public_package
        );

        let newer =
            PlatformPackageRefresh::Usage(usage(now + SignedDuration::from_micros(1)).unwrap());
        let refreshed = account.refresh(Some(&newer)).unwrap();
        assert_eq!(refreshed["platform_package_sync_status"], "fresh");
        assert_eq!(refreshed["platform_package"]["id"], 8);
        let offline = account.refresh(None).unwrap();
        assert_eq!(offline["platform_package_sync_status"], "cached");
        assert_eq!(offline["platform_package"], refreshed["platform_package"]);

        let other_scope = AccountScope::new("https://other.invalid", "alice").unwrap();
        let other_db = AccountDb::open(&account.root.0, other_scope.clone()).unwrap();
        let other_stamp = SessionStamp::new(other_scope, 2);
        account
            .gate
            .activate(other_stamp.clone(), AccountStatus::Active)
            .unwrap();
        let isolated = other_db
            .read(&account.gate, &other_stamp, |db| {
                model_settings(db, "alice", None, |_| Ok(false))
            })
            .unwrap();
        assert_eq!(isolated["platform_package_sync_status"], "unavailable");
        assert!(matches!(
            account.refresh(fallback.as_ref()),
            Err(T2Error::LocalSessionChanged)
        ));
    }

    #[test]
    fn model_settings_ignores_corrupt_cache_json_and_preserves_route_save_and_storage_errors() {
        let account = ModelSettingsAccount::open();
        let owner = "alice";
        account
            .write(|tx| {
                // Valid SQLite JSON with an invalid account-usage shape.
                tx.execute(
                    "INSERT INTO local_account_usage_cache VALUES (1, '{}', 1)",
                    [],
                )?;
                tx.execute(
                    "INSERT INTO system_settings VALUES (?1,?2,'{broken',0,CURRENT_TIMESTAMP)",
                    (owner, ACCESS_PLATFORM_PACKAGE_KEY),
                )?;
                Ok(())
            })
            .unwrap();
        let settings = account.read(None).unwrap();
        assert_eq!(settings["platform_package_sync_status"], "unavailable");
        assert_eq!(settings["platform_package"]["routes"], json!([]));
        assert_eq!(settings["purposes"].as_array().unwrap().len(), 12);
        assert!(settings["purposes"]
            .as_array()
            .unwrap()
            .contains(&json!("intent")));
        assert!(settings["route_parents"].get("intent").is_none());
        assert_eq!(
            settings["readonly_purposes"],
            json!(["web_search", "rerank", "embedding"])
        );

        let input = serde_json::from_value(json!({
            "routes": [{"purpose":"workshop","source":"platform"}, {"purpose":"intent","source":"platform"}],
        }))
        .unwrap();
        let saved = account
            .write(|tx| {
                personal_settings::write_routes(tx, |_| Ok(false), input)?;
                model_settings(tx, owner, None, |_| Ok(false))
            })
            .unwrap();
        assert_eq!(saved["platform_package_sync_status"], "unavailable");
        assert!(saved["routes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|route| route["purpose"] == "intent" && route["source"] == "platform"));
        account
            .db
            .read(&account.gate, &account.stamp, |db| {
                let source: String = db.query_row(
                    "SELECT source FROM local_model_route WHERE purpose='workshop'",
                    [],
                    |row| row.get(0),
                )?;
                assert_eq!(source, "platform");
                Ok(())
            })
            .unwrap();

        account
            .write(|tx| {
                // The cache column is TEXT, but SQLite permits a BLOB in this table.
                tx.execute(
                    "UPDATE system_settings SET value=x'01' WHERE owner_user_id=?1 AND key=?2",
                    (owner, ACCESS_PLATFORM_PACKAGE_KEY),
                )?;
                Ok(())
            })
            .unwrap();
        assert!(matches!(account.read(None), Err(T2Error::LocalStorage(_))));
    }

    #[test]
    fn carries_no_arbitrary_transport_or_secret_read_method() {
        assert!(Operation::parse("GET", "/my/models", None).is_ok());
        for purpose in personal_settings::READONLY_PURPOSES {
            assert!(matches!(
                Operation::parse("PUT", "/my/models/routes", Some(json!({
                    "routes":[{"purpose":purpose,"source":"platform"}],
                }))),
                Err(message) if message.contains("只读")
            ));
        }
        assert!(Operation::parse("GET", "/my/models/search-api", None).is_ok());
        assert!(Operation::parse("GET", "/personal-usage", None).is_ok());
        assert!(Operation::parse("GET", "/my/models/connections/1/catalog", None).is_ok());
        assert!(Operation::parse("POST", "/my/models/connections/1/catalog/sync", None).is_ok());
        assert!(Operation::parse(
            "POST",
            "/my/models/connections/1/test",
            Some(json!({ "model_name": "gpt-4o", "purpose": "chat" }))
        )
        .is_ok());
        assert!(Operation::parse(
            "POST",
            "/my/models/search-api/test",
            Some(json!({
                "model": "",
                "web_search_adapter": "search_api",
                "search_api_provider": "brave",
                "search_api_key": "",
                "clear_search_api_key": false
            }))
        )
        .is_ok());
        for (method, path) in [
            ("GET", "/my/models/connections/1"),
            ("POST", "/my/models/connections/1/catalog"),
            ("GET", "/my/models/connections/1/catalog/sync"),
            ("POST", "/my/models/connections/1/test"),
            ("GET", "/my/models/search-api/key"),
            ("POST", "/my/models/search-api/test"),
            ("GET", "/owner/models"),
            ("GET", "https://example.invalid/api/my/models"),
        ] {
            assert!(Operation::parse(method, path, None).is_err());
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn desktop_files_project_presence_and_clear_across_store_instances() {
        let directory = tempfile::tempdir().unwrap();
        let open = || Arc::new(crate::desktop_credentials::PersonalCredentials::new(directory.path()));
        let namespace = |origin, user| AccountSecrets::namespace(&AccountScope::new(origin, user).unwrap());
        let a = namespace("https://example.invalid", "a");
        let b = namespace("https://example.invalid", "b");
        let other_backend = namespace("https://other.invalid", "a");
        let reference =
            |scope: &str, resource: &str| format!("{scope}-{resource}-{}", "f".repeat(32));
        let model = reference(&a, "model-1");
        let search = reference(&a, "search-brave");
        let other = reference(&b, "model-1");
        let store = open();
        store.put(&model, "fixture-model-value").unwrap();
        store.put(&search, "fixture-search-value").unwrap();

        let after_restart = open();
        assert!(after_restart.has(&model).unwrap());
        assert!(after_restart.has(&search).unwrap());
        assert!(!after_restart.has(&other).unwrap());
        let current = AccountSecrets {
            namespace: a,
            store: open(),
        };
        let peer = AccountSecrets {
            namespace: b,
            store: open(),
        };
        let peer_backend = AccountSecrets {
            namespace: other_backend,
            store: open(),
        };
        let model_reference = format!("model-1-{}", "f".repeat(32));
        assert!(
            current
                .read_model_key(1, &model_reference)
                .unwrap()
                .as_deref()
                == Some("fixture-model-value")
        );
        assert!(peer.read_model_key(1, &model_reference).unwrap().is_none());
        assert!(peer_backend.read_model_key(1, &model_reference).unwrap().is_none());
        let search_reference = format!("search-brave-{}", "f".repeat(32));
        assert_eq!(current.read_search_key("brave", &search_reference).unwrap().as_deref(), Some("fixture-search-value"));
        for isolated in [peer, peer_backend] {
            assert!(isolated.read_search_key("brave", &search_reference).unwrap().is_none());
        }
        assert!(current.read_model_key(2, &model_reference).is_err());
        assert!(current
            .read_model_key(1, &format!("search-brave-{}", "f".repeat(32)))
            .is_err());
        after_restart.put(&model, "fixture-model-rotated").unwrap();
        let proof = open();
        assert!(proof.has(&model).unwrap());
        proof.delete(&model).unwrap();
        proof.delete(&search).unwrap();
        assert!(!store.has(&model).unwrap());
        assert!(!store.has(&search).unwrap());
    }
}
