//! 双端原生会话认证。只有主窗口的恢复命令可读取凭据。
use crate::native_session::{
    NativeSession, SessionError, SessionScope, SessionSnapshot, SessionTokens, StoredAuth,
    TrustedDevice,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};
use t2_core::providers::official_services::{self, Service};

pub(crate) mod exchange;

pub(crate) const CONFIGURED_BACKEND: &str = match option_env!("T2_NATIVE_BACKEND") {
    Some(backend) => backend,
    None => "",
};

pub(crate) async fn official_origin(scope: &str, service: Service) -> Result<String, SessionError> {
    if option_env!("T2_OFFICIAL_DIRECTORY").is_some() && !official_services::configured() {
        return Err(SessionError::Transient);
    }
    official_services::origin(scope, service).await.map_err(|_| SessionError::Transient)
}

pub(crate) fn account_origin(scope: &str) -> Result<String, SessionError> {
    tauri::async_runtime::block_on(official_origin(scope, Service::Account))
}

#[tauri::command]
pub async fn native_official_origin(service: String) -> Result<String, &'static str> {
    let service = match service.as_str() {
        "account" => Service::Account,
        "game" => Service::Game,
        "gateway" => Service::Gateway,
        "messages" => Service::Messages,
        _ => return Err("unknown_official_service"),
    };
    official_origin(CONFIGURED_BACKEND, service).await
        .map_err(|_| "official_service_directory_unavailable")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialInput {
    pub backend_scope: String,
    pub access_token: String,
    pub refresh_token: String,
    pub session_id: String,
}

impl CredentialInput {
    pub(crate) fn validate_configured(self) -> Result<(SessionScope, SessionTokens), SessionError> {
        let (scope, tokens) = self.validate()?;
        if scope.backend != CONFIGURED_BACKEND {
            return Err(SessionError::Invalid);
        }
        Ok((scope, tokens))
    }

    /// 校验HTTPS地址及两种令牌的账号/sid归属；签名与有效期仍由服务器验证。
    pub fn validate(self) -> Result<(SessionScope, SessionTokens), SessionError> {
        let backend = self.backend_scope.trim_end_matches('/').to_string();
        let url = reqwest::Url::parse(&backend).map_err(|_| SessionError::Invalid)?;
        if backend.len() > 2048
            || url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(SessionError::Invalid);
        }
        let access = claims(&self.access_token)?;
        let refresh = claims(&self.refresh_token)?;
        let account = access
            .get("user_id")
            .and_then(Value::as_str)
            .ok_or(SessionError::Invalid)?;
        if account.is_empty()
            || account.len() > 256
            || self.session_id.is_empty()
            || self.session_id.len() > 128
            || access.get("sid").and_then(Value::as_str) != Some(self.session_id.as_str())
            || refresh.get("sid").and_then(Value::as_str) != Some(self.session_id.as_str())
            || refresh.get("user_id").and_then(Value::as_str) != Some(account)
        {
            return Err(SessionError::Invalid);
        }
        let scope = SessionScope {
            backend,
            account_id: account.into(),
            session_id: self.session_id.clone(),
        };
        let tokens = SessionTokens {
            access_token: self.access_token,
            refresh_token: self.refresh_token,
            session_id: self.session_id,
        };
        Ok((scope, tokens))
    }
}

/// 只解析有界JWT载荷用于客户端归属比较，不把该解析当成认证成功。
fn claims(token: &str) -> Result<Value, SessionError> {
    if token.len() > 16384 {
        return Err(SessionError::Invalid);
    }
    let payload = token.split('.').nth(1).ok_or(SessionError::Invalid)?;
    let bytes = URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .map_err(|_| SessionError::Invalid)?;
    serde_json::from_slice(&bytes).map_err(|_| SessionError::Invalid)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionIdentity {
    backend_scope: String,
    account_id: String,
    session_id: String,
}

impl From<SessionScope> for SessionIdentity {
    fn from(scope: SessionScope) -> Self {
        Self {
            backend_scope: scope.backend,
            account_id: scope.account_id,
            session_id: scope.session_id,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedCredentials {
    #[serde(flatten)]
    identity: SessionIdentity,
    access_token: String,
    refresh_token: String,
    generation: u64,
    credential_revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedSessionStatus {
    generation: u64,
    scope: Option<SessionIdentity>,
    pending_clear_scope: Option<SessionIdentity>,
    credential_revision: Option<u64>,
    trusted_version: Option<String>,
}

fn verified_status(session: &NativeSession) -> Result<VerifiedSessionStatus, SessionError> {
    let mut view = verified_view(session.verified_status()?);
    view.trusted_version = session.trust_version()?;
    Ok(view)
}

fn verified_view(
    (generation, current, pending): (u64, Option<SessionSnapshot>, Option<SessionScope>),
) -> VerifiedSessionStatus {
    VerifiedSessionStatus {
        generation,
        credential_revision: current.as_ref().map(|value| value.credential_revision),
        scope: current.map(|value| value.scope.into()),
        pending_clear_scope: pending.map(Into::into),
        trusted_version: None,
    }
}

pub fn native_session(app: &AppHandle) -> Arc<NativeSession> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    return app.state::<Arc<NativeSession>>().inner().clone();

    #[cfg(target_os = "android")]
    return app
        .state::<Arc<crate::android_realtime::AndroidRealtime>>()
        .session
        .clone();
}

#[tauri::command]
pub async fn native_auth_status(app: AppHandle) -> Result<VerifiedSessionStatus, &'static str> {
    let session = native_session(&app);
    tauri::async_runtime::spawn_blocking(move || {
        session.restore_verified()?;
        crate::local_chat::wake_current(&app);
        verified_status(&session)
    })
    .await
    .map_err(|_| error_code(SessionError::Transient))?
    .map_err(error_code)
}

/// 仅主窗口可恢复已验证凭据，供 WebView 内存请求使用。
#[tauri::command]
pub async fn native_auth_restore_credentials(
    app: AppHandle,
) -> Result<Option<VerifiedCredentials>, &'static str> {
    let session = native_session(&app);
    tauri::async_runtime::spawn_blocking(move || {
        session.restore_verified()?;
        let (_, current, _) = session.verified_status()?;
        crate::local_chat::wake_current(&app);
        Ok(current.map(|snapshot| VerifiedCredentials {
            identity: snapshot.scope.into(),
            access_token: snapshot.tokens.access_token,
            refresh_token: snapshot.tokens.refresh_token,
            generation: snapshot.generation,
            credential_revision: snapshot.credential_revision,
        }))
    })
    .await
    .map_err(|_| error_code(SessionError::Transient))?
    .map_err(error_code)
}

fn client() -> Result<reqwest::blocking::Client, SessionError> {
    reqwest::blocking::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(12))
        .user_agent("Tango-for-Two/Native")
        .build()
        .map_err(|_| SessionError::Transient)
}

pub(crate) const AUTH_BODY_LIMIT: usize = 64 * 1024;

pub(crate) fn is_session_rejection(body: &Value) -> bool {
    matches!(
        body["data"]["error_code"].as_str(),
        Some("AUTH-1001" | "AUTH-1002" | "AUTH-1003" | "AUTH-1017" | "AUTH-1018")
    )
}

fn parse_auth_response(status: reqwest::StatusCode, bytes: &[u8]) -> Result<Value, SessionError> {
    if bytes.len() > AUTH_BODY_LIMIT {
        return Err(SessionError::Transient);
    }
    let payload: Value = serde_json::from_slice(bytes).map_err(|_| SessionError::Transient)?;
    if status.is_success() && payload["code"].as_u64() == Some(200) {
        Ok(payload)
    } else if (status.is_success() || matches!(status.as_u16(), 400 | 401 | 403))
        && is_session_rejection(&payload)
    {
        Err(SessionError::Terminal)
    } else {
        Err(SessionError::Transient)
    }
}

fn auth_response(response: reqwest::blocking::Response) -> Result<Value, SessionError> {
    let status = response.status();
    let mut bytes = Vec::new();
    response
        .take((AUTH_BODY_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| SessionError::Transient)?;
    parse_auth_response(status, &bytes)
}

fn verify_login(scope: &SessionScope, tokens: &SessionTokens) -> Result<Value, SessionError> {
    let response = client()?
        .get(format!("{}/api/auth/profile", account_origin(&scope.backend)?))
        .bearer_auth(&tokens.access_token)
        .send()
        .map_err(|_| SessionError::Transient)?;
    let response = auth_response(response)?;
    // 受保护的 profile 路由校验此 access token 的签名、sid 和会话状态。
    if response["data"]["user_id"].as_str() != Some(&scope.account_id) {
        return Err(SessionError::Invalid);
    }
    if response["data"]["account_status"].as_str() != Some("active")
        || response["data"]["is_active"].as_bool() != Some(true)
    {
        return Err(SessionError::Forbidden);
    }
    Ok(response["data"].clone())
}

/// 新登录必须在服务端验证。已验证的安全副本在断网时仍可维持原会话。
#[tauri::command]
pub async fn native_auth_synchronize(
    app: AppHandle,
    generation: u64,
    credentials: CredentialInput,
) -> Result<VerifiedSessionStatus, &'static str> {
    let session = native_session(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let (scope, tokens) = credentials.validate_configured()?;
        session.restore_verified()?;
        let current = session.snapshot()?;
        if session.generation()? != generation {
            return Err(SessionError::Replaced);
        }
        let current = current.filter(|value| value.scope == scope);
        #[cfg(target_os = "android")]
        // Android 的后台轮换由原生持有，页面版本不能覆盖原生最新对。
        let tokens = current
            .as_ref()
            .map(|value| value.tokens.clone())
            .unwrap_or(tokens);
        if let Some(current) = &current {
            let unchanged = current.server_verified
                && session.is_current(current)
                && current.tokens.access_token == tokens.access_token
                && current.tokens.refresh_token == tokens.refresh_token;
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            let unchanged = unchanged
                || (current.server_verified
                    && session.is_current(current)
                    && refresh_generation(&tokens.refresh_token)?
                        < refresh_generation(&current.tokens.refresh_token)?);
            if unchanged {
                return refresh_verification(&app, &session, current);
            }
        }
        if let Err(error) = verify_login(&scope, &tokens) {
            if error == SessionError::Forbidden {
                if let Some(current) = &current {
                    invalidate_forbidden(&app, &session, current)?;
                }
            }
            return Err(error);
        }

        #[cfg(target_os = "android")]
        let runtime = app.state::<Arc<crate::android_realtime::AndroidRealtime>>();
        #[cfg(target_os = "android")]
        let _mutation = runtime
            .mutation
            .lock()
            .map_err(|_| SessionError::Transient)?;
        let committed = session.synchronize_verified(
            generation,
            scope,
            tokens,
            current.as_ref().map(|value| value.credential_revision),
        )?;
        #[cfg(target_os = "android")]
        {
            runtime.synchronize_auth(&app, committed.generation)?;
            runtime.wake();
        }
        crate::local_chat::wake_current(&app);
        session.verified_status_for(&committed).map(verified_view)
    })
    .await
    .map_err(|_| error_code(SessionError::Transient))?
    .map_err(error_code)
}

fn refresh_verification(
    app: &AppHandle,
    session: &NativeSession,
    current: &SessionSnapshot,
) -> Result<VerifiedSessionStatus, SessionError> {
    match verify_login(&current.scope, &current.tokens) {
        Ok(_) => session.verified_status_for(current).map(verified_view),
        Err(SessionError::Transient) if current.server_verified => {
            session.verified_status_for(current).map(verified_view)
        }
        // 401 may be an expired access token; refresh is responsible for revocation.
        Err(SessionError::Terminal) => Err(SessionError::Terminal),
        Err(SessionError::Forbidden) => {
            invalidate_forbidden(app, session, current)?;
            Err(SessionError::Forbidden)
        }
        Err(error) => Err(error),
    }
}

fn invalidate_forbidden(
    app: &AppHandle,
    session: &NativeSession,
    current: &SessionSnapshot,
) -> Result<(), SessionError> {
    #[cfg(target_os = "android")]
    let runtime = app.state::<Arc<crate::android_realtime::AndroidRealtime>>();
    #[cfg(target_os = "android")]
    let _mutation = runtime
        .mutation
        .lock()
        .map_err(|_| SessionError::Transient)?;
    #[cfg(not(target_os = "android"))]
    let _ = app;
    let result = session.invalidate_revision(current);
    #[cfg(target_os = "android")]
    if !matches!(result, Err(SessionError::Replaced)) {
        let _ = runtime.auth_changed(app, current.generation + 1);
    }
    result
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn refresh_generation(token: &str) -> Result<u64, SessionError> {
    Ok(claims(token)?
        .get("gen")
        .and_then(Value::as_u64)
        .unwrap_or(0))
}

pub async fn refresh(
    session: Arc<NativeSession>,
    expected: SessionSnapshot,
) -> Result<SessionSnapshot, SessionError> {
    tauri::async_runtime::spawn_blocking(move || {
        session.refresh(&expected, |before| {
            let response = client()?
                .post(format!("{}/api/auth/refresh", account_origin(&before.scope.backend)?))
                .json(&json!({"refresh_token": before.tokens.refresh_token}))
                .send()
                .map_err(|_| SessionError::Transient)?;
            let payload = auth_response(response)?;
            let data = &payload["data"];
            let (scope, tokens) = CredentialInput {
                backend_scope: before.scope.backend.clone(),
                access_token: data["access_token"].as_str().unwrap_or("").into(),
                refresh_token: data["refresh_token"].as_str().unwrap_or("").into(),
                session_id: data["session_id"].as_str().unwrap_or("").into(),
            }
            .validate()
            .map_err(|_| SessionError::Transient)?;
            if scope != before.scope {
                return Err(SessionError::Transient);
            }
            Ok(tokens)
        })
    })
    .await
    .map_err(|_| SessionError::Transient)?
}

#[tauri::command]
pub async fn native_auth_refresh(
    app: AppHandle,
    generation: u64,
    backend_scope: String,
    session_id: String,
) -> Result<VerifiedSessionStatus, &'static str> {
    let session = native_session(&app);
    let snapshot =
        current_login(&session, generation, &backend_scope, &session_id).map_err(error_code)?;
    if !snapshot.server_verified {
        return Err(error_code(SessionError::Invalid));
    }
    match refresh(session.clone(), snapshot).await {
        Ok(current) => tauri::async_runtime::spawn_blocking(move || {
            refresh_verification(&app, &session, &current)
        })
        .await
        .map_err(|_| error_code(SessionError::Transient))?
        .map_err(error_code),
        Err(error) => {
            #[cfg(target_os = "android")]
            if error == SessionError::Terminal {
                let runtime = app.state::<Arc<crate::android_realtime::AndroidRealtime>>();
                if let Ok(_mutation) = runtime.mutation.lock() {
                    let _ = runtime.auth_changed(&app, generation + 1);
                };
            }
            Err(error_code(error))
        }
    }
}

fn current_login(
    session: &NativeSession,
    generation: u64,
    backend: &str,
    sid: &str,
) -> Result<SessionSnapshot, SessionError> {
    let snapshot = session.snapshot()?.ok_or(SessionError::Replaced)?;
    if snapshot.generation != generation
        || snapshot.scope.backend != backend
        || snapshot.scope.session_id != sid
    {
        return Err(SessionError::Replaced);
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn native_auth_invalidate(
    app: AppHandle,
    generation: u64,
    backend_scope: String,
    session_id: String,
) -> Result<(), &'static str> {
    let session = native_session(&app);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        let runtime = app.state::<Arc<crate::android_realtime::AndroidRealtime>>();
        #[cfg(target_os = "android")]
        let _mutation = runtime
            .mutation
            .lock()
            .map_err(|_| SessionError::Transient)?;

        if let Some(snapshot) = session.snapshot()? {
            if snapshot.generation != generation
                || snapshot.scope.backend != backend_scope
                || snapshot.scope.session_id != session_id
            {
                return Err(SessionError::Replaced);
            }
            let result = session.invalidate(&snapshot);
            #[cfg(target_os = "android")]
            let cleanup = runtime.auth_changed(&app, generation + 1);
            result?;
            #[cfg(target_os = "android")]
            cleanup?;
        } else {
            session.retry_invalidation(generation, &backend_scope, &session_id)?;
            #[cfg(target_os = "android")]
            runtime.auth_changed(&app, generation)?;
        }
        Ok(())
    })
    .await
    .map_err(|_| error_code(SessionError::Transient))?
    .map_err(error_code)
}

pub fn error_code(error: SessionError) -> &'static str {
    match error {
        SessionError::Replaced => "native_session_replaced",
        SessionError::Terminal => "native_auth_terminal",
        SessionError::Transient => "native_auth_transient",
        SessionError::Invalid => "native_auth_invalid",
        SessionError::Forbidden => "native_realtime_forbidden",
    }
}

pub(crate) fn encode_stored_auth(
    snapshot: Option<&SessionSnapshot>,
    trust: Option<&TrustedDevice>,
) -> Result<Vec<u8>, SessionError> {
    let session = snapshot.map(|snapshot| {
        json!({
            "backendScope": snapshot.scope.backend,
            "accountId": snapshot.scope.account_id,
            "sessionId": snapshot.scope.session_id,
            "accessToken": snapshot.tokens.access_token,
            "refreshToken": snapshot.tokens.refresh_token,
            "credentialRevision": snapshot.credential_revision,
            "serverVerified": snapshot.server_verified,
        })
    });
    serde_json::to_vec(&json!({ "version": 2, "session": session, "trust": trust }))
        .map_err(|_| SessionError::Invalid)
}

pub(crate) fn decode_stored_auth(bytes: &[u8]) -> Result<StoredAuth, SessionError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct StoredSession {
        account_id: String,
        credential_revision: u64,
        server_verified: bool,
        #[serde(flatten)]
        credentials: CredentialInput,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Record {
        version: u64,
        session: Option<StoredSession>,
        trust: Option<TrustedDevice>,
    }

    if bytes.len() > 65_000 {
        return Err(SessionError::Invalid);
    }
    let record: Record = serde_json::from_slice(bytes).map_err(|_| SessionError::Invalid)?;
    if record.version != 2 || record.trust.as_ref().is_some_and(|trust| !trust.valid()) {
        return Err(SessionError::Invalid);
    }
    let session = record
        .session
        .map(|record| {
            let (scope, tokens) = record.credentials.validate()?;
            if record.account_id != scope.account_id || record.credential_revision == 0 {
                return Err(SessionError::Invalid);
            }
            Ok(SessionSnapshot {
                scope,
                tokens,
                generation: 0,
                credential_revision: record.credential_revision,
                server_verified: record.server_verified,
            })
        })
        .transpose()?;
    Ok(StoredAuth {
        session,
        trust: record.trust,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    #[test]
    fn only_authoritative_session_rejection_is_terminal() {
        for status in [
            StatusCode::BAD_REQUEST,
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
        ] {
            assert_eq!(
                parse_auth_response(status, b"<h1>Gateway</h1>"),
                Err(SessionError::Transient)
            );
            assert_eq!(
                parse_auth_response(status, br#"{"data":{"error_code":"AUTH-1006"}}"#),
                Err(SessionError::Transient)
            );
            assert_eq!(
                parse_auth_response(status, br#"{"data":{"error_code":"AUTH-1003"}}"#),
                Err(SessionError::Terminal)
            );
        }
        assert_eq!(
            parse_auth_response(
                StatusCode::SERVICE_UNAVAILABLE,
                br#"{"data":{"error_code":"AUTH-1003"}}"#
            ),
            Err(SessionError::Transient)
        );
        assert!(parse_auth_response(StatusCode::OK, br#"{"code":200,"data":{}}"#).is_ok());
    }
}
