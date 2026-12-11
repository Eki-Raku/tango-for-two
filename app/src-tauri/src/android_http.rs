//! Android原生HTTPS传输；只复用既有认证、事件流、偏好和presence接口。
pub use crate::native_auth::{error_code, CredentialInput};
use crate::native_auth::{is_session_rejection, AUTH_BODY_LIMIT};
use crate::native_session::{NativeSession, SessionError, SessionSnapshot};
use reqwest::{Client, Method, Response};
use serde::Serialize;
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use t2_core::providers::official_services::Service;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub backend_scope: String,
    pub account_id: String,
    pub session_id: String,
    pub access_token: String,
    pub refresh_token: String,
    pub generation: u64,
    pub credential_revision: u64,
}

impl From<SessionSnapshot> for SessionView {
    /// 仅通过受限Tauri IPC返回当前凭据，禁止进入通知目标、日志或普通偏好文件。
    fn from(snapshot: SessionSnapshot) -> Self {
        Self {
            backend_scope: snapshot.scope.backend,
            account_id: snapshot.scope.account_id,
            session_id: snapshot.scope.session_id,
            access_token: snapshot.tokens.access_token,
            refresh_token: snapshot.tokens.refresh_token,
            generation: snapshot.generation,
            credential_revision: snapshot.credential_revision,
        }
    }
}

pub struct NativeHttp {
    stream: Client,
    api: Client,
}

async fn is_auth_rejection(mut response: Response) -> bool {
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if chunk.len() <= AUTH_BODY_LIMIT - body.len() => {
                body.extend_from_slice(&chunk);
            }
            Ok(None) => {
                return serde_json::from_slice(&body).is_ok_and(|body| is_session_rejection(&body));
            }
            _ => return false,
        }
    }
}

impl NativeHttp {
    /// 保留系统TLS验证，不跟随重定向；流按读超时退出，普通请求总时限12秒。
    pub fn new() -> Result<Self, SessionError> {
        let stream = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(35))
            .user_agent("Tango-for-Two/Android")
            .build()
            .map_err(|_| SessionError::Transient)?;
        let api = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(12))
            .user_agent("Tango-for-Two/Android")
            .build()
            .map_err(|_| SessionError::Transient)?;
        Ok(Self { stream, api })
    }

    /// 续期只进入共用单飞锁；阻塞网络运行于独立线程，不占UI或Tokio事件线程。
    pub async fn refresh(
        session: Arc<NativeSession>,
        expected: SessionSnapshot,
    ) -> Result<SessionSnapshot, SessionError> {
        crate::native_auth::refresh(session, expected).await
    }

    /// 复用服务端逐帧会话复查；401只进行一次共用续期，禁止偷偷换会话。
    pub async fn open_stream(
        &self,
        session: Arc<NativeSession>,
        expected: SessionSnapshot,
    ) -> Result<(SessionSnapshot, Response), SessionError> {
        let mut current = expected;
        for attempt in 0..2 {
            if !session.is_current(&current) {
                return Err(SessionError::Replaced);
            }
            let origin = crate::native_auth::official_origin(&current.scope.backend, Service::Messages).await?;
            let response = self
                .stream
                .get(format!("{origin}/api/events/stream"))
                .header("Accept", "text/event-stream")
                .header("Cache-Control", "no-cache")
                .bearer_auth(&current.tokens.access_token)
                .send()
                .await
                .map_err(|_| SessionError::Transient)?;
            if response.status().as_u16() == 401 {
                if attempt == 0 && is_auth_rejection(response).await {
                    current = Self::refresh(session.clone(), current).await?;
                    continue;
                }
                return Err(SessionError::Transient);
            }
            crate::native_sse::stream_status(response.status().as_u16())?;
            let content_type = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if !content_type.starts_with("text/event-stream") {
                return Err(SessionError::Transient);
            }
            if !session.is_current(&current) {
                return Err(SessionError::Replaced);
            }
            return Ok((current, response));
        }
        Err(SessionError::Transient)
    }

    /// 使用固定业务接口读取当前偏好或维护presence，不提供页面任意URL代理。
    pub async fn json(
        &self,
        session: Arc<NativeSession>,
        expected: SessionSnapshot,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, SessionError> {
        let mut current = expected;
        for attempt in 0..2 {
            if !session.is_current(&current) {
                return Err(SessionError::Replaced);
            }
            let origin = crate::native_auth::official_origin(&current.scope.backend, Service::Messages).await?;
            let mut request = self
                .api
                .request(
                    method.clone(),
                    format!("{origin}/api{path}"),
                )
                .bearer_auth(&current.tokens.access_token);
            if let Some(body) = &body {
                request = request.json(body);
            }
            let response = request.send().await.map_err(|_| SessionError::Transient)?;
            if response.status().as_u16() == 401 {
                if attempt == 0 && is_auth_rejection(response).await {
                    current = Self::refresh(session.clone(), current).await?;
                    continue;
                }
                return Err(SessionError::Transient);
            }
            if !response.status().is_success() {
                return Err(SessionError::Transient);
            }
            let payload: Value = response.json().await.map_err(|_| SessionError::Transient)?;
            if payload["code"].as_u64() != Some(200) {
                return Err(SessionError::Transient);
            }
            if !session.is_current(&current) {
                return Err(SessionError::Replaced);
            }
            return Ok(payload["data"].clone());
        }
        Err(SessionError::Transient)
    }

    /// 断流清理仅使用捕获的旧会话，不续期，不读取或借用新账号令牌。
    pub async fn remove_presence(&self, expected: &SessionSnapshot) {
        let Ok(origin) = crate::native_auth::official_origin(&expected.scope.backend, Service::Messages).await else {
            return;
        };
        let _ = self
            .api
            .delete(format!("{origin}/api/notifications/presence"))
            .bearer_auth(&expected.tokens.access_token)
            .send()
            .await;
    }
}
