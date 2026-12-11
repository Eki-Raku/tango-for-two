//! Account-bound local game operations.
use crate::{
    native_auth::native_session,
    native_session::{NativeSession, SessionSnapshot},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use t2_core::{
    role_assets::{
        parse_snapshot, validate_history_query, HistoryQuery, RoleAssets,
    },
    AccountDb, AccountGate, AccountScope, AccountStatus, DomainResult, SessionStamp, T2Error,
};
use tauri::{AppHandle, Manager};

const UNAVAILABLE: &str = "本机资料暂不可用";
const REPLACED: &str = "账号会话已变更";

fn identity(snapshot: &SessionSnapshot) -> Value {
    json!({
        "generation": snapshot.generation, "backendScope": snapshot.scope.backend,
        "accountId": snapshot.scope.account_id, "sessionId": snapshot.scope.session_id
    })
}

pub(crate) fn scope(snapshot: &SessionSnapshot) -> Result<AccountScope, &'static str> {
    AccountScope::new(&snapshot.scope.backend, &snapshot.scope.account_id).map_err(|_| UNAVAILABLE)
}

#[derive(Default)]
pub(crate) struct AccountDatabases(Mutex<Option<(AccountScope, Arc<AccountDb>)>>);

pub(crate) fn database(
    app: &AppHandle,
    scope: AccountScope,
) -> Result<Arc<AccountDb>, &'static str> {
    let cache = app.state::<AccountDatabases>();
    let mut current = cache.0.lock().map_err(|_| UNAVAILABLE)?;
    if let Some((existing, database)) = current.as_ref() {
        if *existing == scope {
            return Ok(database.clone());
        }
    }
    let path = app.path().app_data_dir().map_err(|_| UNAVAILABLE)?;
    let database = Arc::new(AccountDb::open(&path, scope.clone()).map_err(|_| UNAVAILABLE)?);
    *current = Some((scope, database.clone()));
    Ok(database)
}

pub(crate) fn gate(
    app: &AppHandle,
    stamp: &SessionStamp,
) -> Result<Arc<AccountGate>, &'static str> {
    let gate = app.state::<Arc<AccountGate>>().inner().clone();
    gate.activate(stamp.clone(), AccountStatus::Active)
        .map_err(|_| REPLACED)?;
    Ok(gate)
}

#[tauri::command]
pub async fn local_game_status(app: AppHandle) -> Result<Value, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = native_session(&app);
        session.restore_verified().map_err(|_| UNAVAILABLE)?;
        let (generation, current, _) = session.verified_status().map_err(|_| UNAVAILABLE)?;
        let Some(current) = current else {
            let _ = app
                .state::<Arc<AccountGate>>()
                .deactivate(generation.saturating_sub(1));
            return Ok(json!({"identity": null, "readReady": false}));
        };
        scope(&current)?;
        Ok(json!({"identity": identity(&current), "readReady": true}))
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleIdentity {
    pub(crate) generation: u64,
    pub(crate) backend_scope: String,
    pub(crate) account_id: String,
    pub(crate) session_id: String,
}

impl RoleIdentity {
    pub(crate) fn verified(
        &self,
        session: &NativeSession,
        unavailable: &'static str,
    ) -> Result<SessionSnapshot, &'static str> {
        let (_, current, _) = session.verified_status().map_err(|_| unavailable)?;
        current
            .filter(|current| {
                current.generation == self.generation
                    && current.scope.backend == self.backend_scope
                    && current.scope.account_id == self.account_id
                    && current.scope.session_id == self.session_id
            })
            .ok_or(REPLACED)
    }
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub(crate) enum NativeOperationError {
    Message(&'static str),
    Coded {
        name: &'static str,
        #[serde(rename = "errorCode")]
        code: &'static str,
        #[serde(rename = "httpStatus")]
        status: u16,
        #[serde(rename = "userMessage")]
        message: &'static str,
    },
}

impl From<&'static str> for NativeOperationError {
    fn from(code: &'static str) -> Self {
        let (status, message) = match code {
            "CHAT-3010" => (400, "引用的消息已不可用，请重新发送"),
            "COMMON-9006" => (409, "资料已更新，请重新读取"),
            "SHARED_ROLE_UNAVAILABLE" => (404, "此角色已不可用"),
            "SHARED_SEND_REJECTED" => (400, "消息未能发送，请检查图片或表情后重试"),
            "SHARED_VISION_REQUIRED" => (400, "请先在本机设置支持图片的个人模型连接。"),
            _ => return Self::Message(code),
        };
        Self::Coded {
            name: "ApiError",
            code,
            status,
            message,
        }
    }
}

#[tauri::command]
pub async fn local_role_operation(
    app: AppHandle,
    operation: String,
    body: Value,
    identity: RoleIdentity,
) -> Result<Value, NativeOperationError> {
    role_operation(app, operation, body, identity)
        .await
        .map_err(Into::into)
}

async fn role_operation(
    app: AppHandle,
    operation: String,
    body: Value,
    identity: RoleIdentity,
) -> Result<Value, &'static str> {
    if operation == "save_role" {
        return crate::local_chat::shared_game::edit_role(&app, identity, &body).await;
    }
    if matches!(
        operation.as_str(),
        "prepare_role_deletion" | "delete_role" | "cancel_role_deletion"
    ) {
        return crate::local_chat::shared_game::role_deletion(&app, identity, &operation, &body)
            .await;
    }
    if matches!(
        operation.as_str(),
        "relationship_cognition"
            | "relationship_cognition_history"
            | "correct_cognition"
            | "forget_cognition"
            | "confirm_cognition_hypothesis"
            | "undo_cognition_action"
    ) {
        return crate::local_chat::shared_game::cognition(&app, identity, &operation, &body).await;
    }
    if operation == "shared_developer" {
        return crate::local_chat::shared_game::developer(&app, identity, &body).await;
    }
    if operation == "export_card" {
        return crate::local_chat::shared_game::export_card(&app, identity, &body).await;
    }
    if operation == "role_config" {
        return crate::local_chat::shared_game::role_detail(&app, identity, &body).await;
    }
    if matches!(
        operation.as_str(),
        "add_role_reference" | "remove_role_reference"
    ) {
        return crate::local_chat::shared_role_reference::edit(app, identity, &operation, &body)
            .await;
    }
    if matches!(
        operation.as_str(),
        "upload_sticker"
            | "list_stickers"
            | "rename_sticker"
            | "delete_sticker"
            | "reorder_role_stickers"
    ) {
        return crate::local_chat::shared_media::stickers(&app, identity, &operation, &body).await;
    }
    if matches!(operation.as_str(), "preview_card" | "import_card") {
        return crate::local_chat::shared_game::card_import(&app, identity, &operation, &body)
            .await;
    }
    if operation == "enable_relationship_intimacy"
        || operation == "relationship_overview" && body["policy"] == true
    {
        return crate::local_chat::shared_game::relationship_policy(
            &app, identity, &operation, &body,
        )
        .await;
    }
    if operation == "read_media" {
        if let Some(reference) = body["key"]
            .as_str()
            .filter(|key| key.starts_with("t2-shared-reference:"))
        {
            return crate::local_chat::shared_role_reference::read(app, identity, reference).await;
        }
        if let Some(reference) = body["key"]
            .as_str()
            .filter(|key| key.starts_with("t2-shared-original:"))
        {
            return crate::local_chat::shared_game::read_original(&app, identity, reference).await;
        }
        if let Some(key) = body["key"].as_str() {
            return crate::local_chat::shared_media::read_media(&app, identity, key).await;
        }
    }
    if operation == "set_role_images" {
        return crate::local_chat::shared_game::save_role_images(&app, identity, &body).await;
    }
    if operation == "delete_role_images" {
        return Err("账号共享期间暂不可用");
    }
    tauri::async_runtime::spawn_blocking(move || {
        let session = native_session(&app);
        let current = identity.verified(&session, UNAVAILABLE)?;
        let scope = scope(&current)?;
        let stamp = SessionStamp::new(scope.clone(), current.generation);
        let db = database(&app, scope)?;
        let gate = session
            .while_current(&current, || gate(&app, &stamp))
            .map_err(|_| REPLACED)??;
        // AccountDb rechecks this generation at COMMIT. Media parsing and file
        // preparation can run while the current login still answers IPC.
        let assets = RoleAssets::new(&db, &gate, &stamp);
        let result =
            project_role_operation(&assets, &operation, &body).map_err(|error| match error {
                T2Error::LocalSessionChanged | T2Error::LocalAccountRestricted => REPLACED,
                T2Error::LocalPayloadTooLarge => "文件超过本机操作的大小限制",
                T2Error::LocalRoleConflict => "本机角色资料已更新，请重新读取",
                T2Error::NotFound(_) => "找不到本机角色资料",
                T2Error::InvalidDimensions { .. } => "图片尺寸不符合要求，请更换图片",
                T2Error::Validation(_) => "本机角色操作参数无效",
                _ => UNAVAILABLE,
            })?;
        session
            .verified_status_for(&current)
            .map_err(|_| REPLACED)?;
        Ok(result)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

fn project_role_operation(
    assets: &RoleAssets<'_>,
    operation: &str,
    body: &Value,
) -> DomainResult<Value> {
    let role_id = || {
        body["role_id"]
            .as_i64()
            .filter(|id| *id > 0)
            .ok_or_else(|| T2Error::Validation("invalid identifier".into()))
    };
    match operation {
        "relationship_debug" => assets.relationship_debug(role_id()?),
        "relationship_overview" => assets.relationship_overview(role_id()?, false),
        "lifecycle_preview" => assets.preview_lifecycle(role_id()?, body),
        "lifecycle_execute" => assets.execute_lifecycle(body),
        "advance_read_cursor" => assets.advance_read_cursor(body),
        "read_media" => Err(T2Error::Validation("invalid media key".into())),
        _ => Err(T2Error::Validation("unsupported role operation".into())),
    }
}

pub(crate) fn decode_role_file(body: &Value, max_bytes: usize) -> DomainResult<(&str, Vec<u8>)> {
    let invalid = || T2Error::Validation("invalid local file".into());
    let encoded = body["content"].as_str().ok_or_else(invalid)?;
    if encoded.len() > max_bytes.div_ceil(3) * 4 {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    let content = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if content.len() > max_bytes {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    Ok((body["name"].as_str().ok_or_else(invalid)?, content))
}

#[tauri::command]
pub async fn local_game_read(
    app: AppHandle,
    method: String,
    path: String,
    body: Option<Value>,
    expected_generation: u64,
    backend_scope: String,
    account_id: String,
    session_id: String,
) -> Result<Value, &'static str> {
    let identity = RoleIdentity {
        generation: expected_generation,
        backend_scope,
        account_id,
        session_id,
    };
    if method == "GET" && path == "/role/list" {
        return crate::local_chat::shared_game::list_roles(&app, identity).await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let query = match (method.as_str(), path.as_str(), body) {
            ("POST", "/chat/history", Some(body)) => {
                let query: HistoryQuery =
                    serde_json::from_value(body).map_err(|_| "无效的聊天查询")?;
                validate_history_query(&query).map_err(|_| "无效的聊天查询")?;
                query
            }
            _ => return Err("不支持此本机读取"),
        };
        let session = native_session(&app);
        let current = identity.verified(&session, UNAVAILABLE)?;
        let scope = scope(&current)?;
        let stamp = SessionStamp::new(scope.clone(), current.generation);
        let gate = session
            .while_current(&current, || gate(&app, &stamp))
            .map_err(|_| REPLACED)??;
        let db = database(&app, scope)?;
        let assets = RoleAssets::new(&db, &gate, &stamp);
        let data = assets.read_chat_history(&query).map_err(|_| UNAVAILABLE)?;
        session
            .verified_status_for(&current)
            .map_err(|_| REPLACED)?;
        Ok(json!({"code":200,"msg":"操作成功","data":data}))
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub async fn local_game_import(
    app: AppHandle,
    raw: String,
    expected_generation: u64,
    backend_scope: String,
    account_id: String,
    session_id: String,
) -> Result<(), &'static str> {
    if !cfg!(debug_assertions) {
        return Err("快照预览仅用于调试构建");
    }
    let identity = RoleIdentity {
        generation: expected_generation,
        backend_scope,
        account_id,
        session_id,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let session = native_session(&app);
        let current = identity.verified(&session, UNAVAILABLE)?;
        let snapshot = parse_snapshot(&raw, &identity.account_id).map_err(|_| "快照无效，未导入")?;
        let scope = scope(&current)?;
        let stamp = SessionStamp::new(scope.clone(), current.generation);
        let db = database(&app, scope)?;
        // Hold the current session through commit so a switch cannot publish a stale import.
        session
            .while_current(&current, || {
                let gate = gate(&app, &stamp)?;
                RoleAssets::new(&db, &gate, &stamp)
                    .import_debug_snapshot(snapshot)
                    .map_err(|_| UNAVAILABLE)?
                    .then_some(())
                    .ok_or("本机已有资料，快照未覆盖")
            })
            .map_err(|_| REPLACED)?
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn role_requests_accept_only_the_current_verified_identity() {
        use crate::native_session::{SessionScope, SessionTokens};

        let session = NativeSession::default();
        let scope = SessionScope {
            backend: "https://qa.invalid".into(),
            account_id: "qa".into(),
            session_id: "sid".into(),
        };
        let tokens = SessionTokens {
            session_id: scope.session_id.clone(),
            access_token: "fixture-access".into(),
            refresh_token: "fixture-refresh".into(),
        };
        let unverified = session
            .synchronize(0, scope.clone(), tokens.clone())
            .unwrap();
        let input = identity(&unverified);
        let request: RoleIdentity = serde_json::from_value(input.clone()).unwrap();
        assert!(matches!(
            request.verified(&session, UNAVAILABLE),
            Err(REPLACED)
        ));

        let current = session
            .synchronize_verified(
                unverified.generation,
                scope,
                tokens,
                Some(unverified.credential_revision),
            )
            .unwrap();
        assert_eq!(
            request
                .verified(&session, UNAVAILABLE)
                .unwrap()
                .scope
                .account_id,
            "qa"
        );
        for (key, value) in [
            ("generation", json!(current.generation + 1)),
            ("backendScope", json!("https://other.invalid")),
            ("accountId", json!("other")),
            ("sessionId", json!("other")),
        ] {
            let mut changed = input.clone();
            changed[key] = value;
            let request: RoleIdentity = serde_json::from_value(changed).unwrap();
            assert!(
                matches!(request.verified(&session, UNAVAILABLE), Err(REPLACED)),
                "{key}"
            );
        }
        session.invalidate(&current).unwrap();
        assert!(matches!(
            request.verified(&session, UNAVAILABLE),
            Err(REPLACED)
        ));
    }

    #[test]
    fn validates_snapshot_before_storage() {
        let base = json!({
            "version": 1, "owner_user_id": "first",
            "role": {"role_id": 1, "role_name": "合成角色"},
            "messages": [{"id": 8, "role": "user", "message": "合成消息", "timestamp": 1}]
        });
        assert!(parse_snapshot(&base.to_string(), "first").is_ok());
        assert!(parse_snapshot(&base.to_string(), "second").is_err());
        assert!(parse_snapshot("{", "first").is_err());
        let mut duplicate = base.clone();
        duplicate["messages"]
            .as_array_mut()
            .unwrap()
            .push(base["messages"][0].clone());
        assert!(parse_snapshot(&duplicate.to_string(), "first").is_err());
    }
}
