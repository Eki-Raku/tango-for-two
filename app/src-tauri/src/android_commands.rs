//! 仅Android主窗口可调用的会话与实时入口，不提供任意HTTP代理。
use crate::android_delivery::PolicyInput;
use crate::android_http::{error_code, CredentialInput, NativeHttp, SessionView};
use crate::android_realtime::AndroidRealtime;
use crate::native_session::SessionError;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{ipc::Channel, AppHandle, Manager};

/// 返回不含凭据的当前身份版本，供页面异步同步使用比较条件。
#[tauri::command]
pub fn android_auth_status(app: AppHandle) -> Result<Value, &'static str> {
    let runtime = app.state::<Arc<AndroidRealtime>>();
    runtime.session.restore_verified().map_err(error_code)?;
    let (generation, scope, pending) = runtime.session.status().map_err(error_code)?;
    let identity = |scope: crate::native_session::SessionScope| json!({"backendScope":scope.backend,"accountId":scope.account_id,"sessionId":scope.session_id});
    Ok(
        json!({"generation":generation,"scope":scope.map(identity),"pendingClearScope":pending.map(identity)}),
    )
}

/// 同会话采用原生最新凭据；新登录必须匹配请求前读取的generation。
#[tauri::command]
pub fn android_auth_synchronize(
    app: AppHandle,
    generation: u64,
    credentials: CredentialInput,
) -> Result<SessionView, &'static str> {
    let runtime = app.state::<Arc<AndroidRealtime>>();
    let (scope, tokens) = credentials.validate_configured().map_err(error_code)?;
    let _mutation = runtime
        .mutation
        .lock()
        .map_err(|_| "native_auth_transient")?;
    let current = runtime
        .session
        .synchronize(generation, scope, tokens)
        .map_err(error_code)?;
    runtime
        .synchronize_auth(&app, current.generation)
        .map_err(error_code)?;
    runtime.wake();
    Ok(SessionView::from(current))
}

/// 页面与后台在同一原生锁内续期，旧刷新请求只得到已轮换的新对。
#[tauri::command]
pub async fn android_auth_refresh(
    app: AppHandle,
    generation: u64,
    backend_scope: String,
    session_id: String,
    refresh_token: String,
) -> Result<SessionView, &'static str> {
    let runtime = app.state::<Arc<AndroidRealtime>>().inner().clone();
    let mut expected = runtime
        .session
        .snapshot()
        .map_err(error_code)?
        .ok_or("native_auth_terminal")?;
    if expected.generation != generation
        || expected.scope.backend != backend_scope
        || expected.scope.session_id != session_id
    {
        return Err("native_session_replaced");
    }
    if refresh_token.is_empty() || refresh_token.len() > 16384 {
        return Err("native_auth_invalid");
    }
    expected.tokens.refresh_token = refresh_token;
    let terminal_generation = generation + 1;
    match NativeHttp::refresh(runtime.session.clone(), expected).await {
        Ok(snapshot) => Ok(SessionView::from(snapshot)),
        Err(error) => {
            if error == SessionError::Terminal {
                if let Ok(_mutation) = runtime.mutation.lock() {
                    let _ = runtime.auth_changed(&app, terminal_generation);
                }
            }
            Err(error_code(error))
        }
    }
}

/// 退出先使原生版本失效，旧退出回调不能关闭另一个登录会话。
#[tauri::command]
pub fn android_auth_invalidate(
    app: AppHandle,
    generation: u64,
    backend_scope: String,
    session_id: String,
) -> Result<(), &'static str> {
    let runtime = app.state::<Arc<AndroidRealtime>>();
    let _mutation = runtime
        .mutation
        .lock()
        .map_err(|_| "native_auth_transient")?;
    let Some(snapshot) = runtime.session.snapshot().map_err(error_code)? else {
        let cleared = runtime
            .session
            .retry_invalidation(generation, &backend_scope, &session_id);
        let cleanup = runtime.auth_changed(&app, generation);
        cleared.map_err(error_code)?;
        return cleanup.map_err(error_code);
    };
    if snapshot.generation != generation
        || snapshot.scope.backend != backend_scope
        || snapshot.scope.session_id != session_id
    {
        return Err("native_session_replaced");
    }
    let invalidated = runtime.session.invalidate(&snapshot);
    // 密文删除失败也先清旧流和系统消息；错误继续返回，不能宣称安全退出已完成。
    let cleanup = runtime.auth_changed(&app, snapshot.generation + 1);
    invalidated.map_err(error_code)?;
    cleanup.map_err(error_code)
}

/// 同一原生流向当前页面转发，页面不再创建第二条Android收信流。
#[tauri::command]
pub fn android_realtime_start(
    app: AppHandle,
    generation: u64,
    channel: Channel<Value>,
) -> Result<u64, &'static str> {
    app.state::<Arc<AndroidRealtime>>()
        .inner()
        .clone()
        .start(app.clone(), generation, channel)
        .map_err(error_code)
}

/// 只停止对应页面订阅，迟到清理不会取消新订阅。
#[tauri::command]
pub fn android_realtime_stop(app: AppHandle, connection_id: u64) -> Result<(), &'static str> {
    app.state::<Arc<AndroidRealtime>>()
        .stop(&app, connection_id)
        .map_err(error_code)
}

/// 本地隐私变动即时同步原生，旧策略响应无法覆盖新关闭操作。
#[tauri::command]
pub fn android_realtime_policy(
    app: AppHandle,
    generation: u64,
    policy: PolicyInput,
) -> Result<(), &'static str> {
    app.state::<Arc<AndroidRealtime>>()
        .update_policy(&app, generation, policy)
        .map_err(error_code)
}
