//! Durable local chat commands and generation worker. No provider credentials cross IPC.
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::Value;
use t2_core::{
    domain::billing::RequestId,
    providers::gateway::OfficialOutcome,
    storage::local_chat,
    storage::model_gateway::{self, GatewayDispatchError},
    AccountDb, AccountGate, DomainResult, SessionStamp, T2Error,
};
use tauri::{AppHandle, Emitter};

use crate::{
    local_game::{database, decode_role_file, gate, scope, RoleIdentity},
    native_auth::{native_session, refresh},
    native_session::{NativeSession, SessionSnapshot},
};

#[path = "local_capability.rs"]
mod local_capability;
#[path = "local_workshop.rs"]
mod local_workshop;

mod shared_activity;
mod shared_content;
pub(crate) mod shared_game;
pub(crate) mod shared_media;
mod shared_personal;
pub(crate) mod shared_role_reference;
mod worker;

use worker::start_worker;
pub(crate) use worker::{install_wakeup, wake_current};

const UNAVAILABLE: &str = "本机对话暂不可用";
const REPLACED: &str = "账号会话已变更";
// Idle observation is coarse; chat delivery retains its short tick.
const IDLE_WAKE_INTERVAL: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(crate) struct ChatWorker {
    running: Mutex<Option<u64>>,
    wakeup_installed: AtomicBool,
}

impl ChatWorker {
    fn claim_wakeup(&self) -> bool {
        !self.wakeup_installed.swap(true, Ordering::AcqRel)
    }

    #[cfg(desktop)]
    pub(crate) fn is_running(&self) -> bool {
        self.running
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }
}

#[derive(Clone)]
pub(crate) struct ChatAccount {
    app: AppHandle,
    session: Arc<NativeSession>,
    identity: SessionSnapshot,
    database: Arc<AccountDb>,
    gate: Arc<AccountGate>,
    stamp: SessionStamp,
}

impl ChatAccount {
    fn open(app: &AppHandle, identity: RoleIdentity) -> Result<Self, &'static str> {
        let session = native_session(app);
        let current = identity.verified(&session, UNAVAILABLE)?;
        let scope = scope(&current)?;
        let stamp = SessionStamp::new(scope.clone(), current.generation);
        let database = database(app, scope)?;
        let gate = session
            .while_current(&current, || gate(app, &stamp))
            .map_err(|_| REPLACED)??;
        Ok(Self {
            app: app.clone(),
            session,
            identity: current,
            database,
            gate,
            stamp,
        })
    }

    pub(crate) fn owner(&self) -> &str {
        &self.identity.scope.account_id
    }

    pub(crate) fn account_now(&self, conn: &rusqlite::Connection) -> jiff::Timestamp {
        t2_core::runtime::clock::BusinessClock::now_utc_for_account(conn, self.owner())
    }

    fn current(&self) -> DomainResult<SessionSnapshot> {
        self.session
            .verified_status_for(&self.identity)
            .map_err(|_| T2Error::LocalSessionChanged)?
            .1
            .ok_or(T2Error::LocalSessionChanged)
    }

    pub(crate) async fn dispatch_official(
        &self,
        request_id: &RequestId,
        payload: Option<&Value>,
        guard: impl Fn(&rusqlite::Connection, bool) -> DomainResult<()> + Sync,
    ) -> Result<OfficialOutcome, GatewayDispatchError> {
        let current = self.current()?;
        let access_token = current.tokens.access_token.clone();
        let guard = &guard;
        model_gateway::with_official_session(
            access_token,
            |token, lookup_only| async move {
                model_gateway::dispatch_official_checked(
                    &self.database,
                    &self.gate,
                    &self.stamp,
                    &token,
                    request_id,
                    if lookup_only { None } else { payload },
                    |conn| guard(conn, lookup_only),
                )
                .await
            },
            async {
                refresh(self.session.clone(), current)
                    .await
                    .ok()
                    .map(|current| current.tokens.access_token)
            },
        )
        .await
    }

    pub(crate) async fn blocking<T: Send + 'static>(
        &self,
        action: impl FnOnce(&Self) -> DomainResult<T> + Send + 'static,
    ) -> DomainResult<T> {
        let account = self.clone();
        tauri::async_runtime::spawn_blocking(move || action(&account))
            .await
            .map_err(|_| T2Error::LocalStorage("local operation unavailable"))?
    }

    pub(crate) fn read<T>(
        &self,
        action: impl FnOnce(&rusqlite::Connection) -> DomainResult<T>,
    ) -> DomainResult<T> {
        let result =
            t2_core::runtime::blocking_io(|| self.database.read(&self.gate, &self.stamp, action))?;
        self.current()?;
        Ok(result)
    }

    pub(crate) fn write<T>(
        &self,
        action: impl FnOnce(&rusqlite::Transaction<'_>) -> DomainResult<T>,
    ) -> DomainResult<T> {
        let (value, feed_changed) = t2_core::runtime::blocking_io(|| {
            self.session.while_current(&self.identity, || {
                self.database
                    .write_with_chat_feed_change(&self.gate, &self.stamp, action)
            })
        })
        .map_err(|_| T2Error::LocalSessionChanged)??;
        if feed_changed {
            let _ = self
                .app
                .emit("t2-local-chat-updated", self.identity.generation);
        }
        Ok(value)
    }


}

fn wire_error(error: T2Error) -> &'static str {
    match error {
        T2Error::LocalSessionChanged | T2Error::LocalAccountRestricted => REPLACED,
        T2Error::LocalRoleConflict => "COMMON-9006",
        T2Error::LocalPayloadTooLarge => "文件超过本机操作的大小限制",
        T2Error::LocalStorage(shared_personal::MISSING_KEY) => shared_personal::MISSING_KEY,
        T2Error::LocalStorage(shared_personal::KEY_IN_MESSAGE) => shared_personal::KEY_IN_MESSAGE,
        T2Error::LocalStorage(shared_personal::WRONG_DEVICE) => shared_personal::WRONG_DEVICE,
        T2Error::LocalStorage("CHAT-3010") => "CHAT-3010",
        T2Error::LocalStorage("SHARED_SEND_REJECTED") => "SHARED_SEND_REJECTED",
        T2Error::LocalStorage("头像任务正在处理，请稍后再试") => {
            "头像任务正在处理，请稍后再试"
        }
        T2Error::LocalStorage(shared_personal::VISION_REQUIRED) => shared_personal::VISION_REQUIRED,
        T2Error::Validation(ref message) if message == "个人模型连接不可用" => {
            shared_personal::MISSING_KEY
        }
        T2Error::Validation(ref message) if message == "请先在本机为聊天选择个人模型连接。" => {
            "请先在本机为聊天选择个人模型连接。"
        }
        T2Error::Validation(_) => "本机对话操作参数无效",
        T2Error::NotFound(_) => "找不到本机对话记录",
        _ => UNAVAILABLE,
    }
}

#[tauri::command]
pub async fn local_chat_operation(
    app: AppHandle,
    operation: String,
    payload: Value,
    identity: RoleIdentity,
) -> Result<Value, crate::local_game::NativeOperationError> {
    chat_operation(app, operation, payload, identity)
        .await
        .map_err(Into::into)
}

async fn chat_operation(
    app: AppHandle,
    operation: String,
    payload: Value,
    identity: RoleIdentity,
) -> Result<Value, &'static str> {
    if matches!(
        operation.as_str(),
        "generate_diary"
            | "consolidate_memory"
            | "memory_control"
            | "memory_provenance"
            | "memory_source_page"
            | "memory_source_messages"
            | "stop"
            | "embedding_retry"
            | "save_life_intensity"
            | "workshop_avatar_retry"
    ) {
        return Err("账号共享期间暂不可用");
    }
    let app_open = app.clone();
    let chat = tauri::async_runtime::spawn_blocking(move || ChatAccount::open(&app_open, identity))
        .await
        .map_err(|_| UNAVAILABLE)??;

    let result = match operation.as_str() {
        "task_report" => {
            let stale = shared_activity::refresh(&chat).await.is_err();
            chat.read(|db| {
                let mut report = local_chat::task_report(db, chat.owner(), &payload)?;
                report["cloud_sync_stale"] = Value::Bool(stale);
                Ok(report)
            })
        }
        "workshop_create" => shared_game::create_workshop(&chat, &payload).await,
        "workshop_recovery" => local_workshop::recover(&chat, &payload).await,
        "send" => {
            start_worker(app, chat.clone());
            shared_game::send_text(&chat, &payload).await
        }
        "upload_photo" => shared_media::upload_photo(&chat, &payload).await,
        "history" => shared_game::history(&chat, &payload).await,
        "retry_reply" => {
            start_worker(app, chat.clone());
            shared_game::retry_reply(&chat, &payload).await
        }
        "schedule_today"
        | "schedule_day"
        | "schedule_month"
        | "schedule_ensure"
        | "schedule_month_ensure"
        | "shared_background" => shared_content::schedule(&chat, &operation, &payload).await,
        "memory_dashboard"
        | "memory_history"
        | "correct_memory"
        | "forget_memory"
        | "read_diaries"
        | "read_diary_entry" => {
            shared_content::memory(&chat, &operation, &payload).await
        }
        "contact_preferences"
        | "save_contact_preferences"
        | "deep_recall_status"
        | "save_deep_recall"
        | "interest_status"
        | "save_interest"
        | "sharing_status"
        | "save_sharing" => shared_content::capability(&chat, &operation, &payload).await,
        "workshop_avatar_start"
        | "workshop_avatar_start_raw"
        | "workshop_avatar_status"
        | "workshop_avatar_cancel" => shared_game::avatar_operation(&chat, &operation, &payload).await,
        _ => return local_operation(app, chat, operation, payload).await,
    };
    result.map_err(wire_error)
}

async fn local_operation(
    app: AppHandle,
    chat: ChatAccount,
    operation: String,
    payload: Value,
) -> Result<Value, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let owner = chat.owner();
        let outcome = match operation.as_str() {
            "typing" => chat.write(|tx| local_chat::input_typing(tx, owner, &payload, now())),
            "history_search" => chat.read(|conn| local_chat::search_history(conn, owner, &payload)),
            "history_days" => chat.read(|conn| local_chat::history_days(conn, owner, &payload)),
            "active_reply" => chat.read(|conn| local_chat::active_reply(conn, owner, &payload)),
            "unread_summary" => chat.read(|conn| local_chat::unread_summary(conn, owner)),
            "embedding_memories" => chat.read(|conn| {
                let role_id = payload["role_id"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or_else(|| T2Error::Validation("invalid role".into()))?;
                let task_id = payload["task_id"]
                    .as_str()
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| T2Error::Validation("invalid task id".into()))?;
                let offset = payload["offset"].as_i64().unwrap_or(0);
                let limit = payload["limit"].as_i64().unwrap_or(50);
                t2_core::storage::task_center::embedding_memories(
                    conn, owner, role_id, task_id, offset, limit,
                )
            }),
            "life_snapshot" => chat.read(|conn| {
                let role = payload["role_id"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or_else(|| T2Error::Validation("invalid life snapshot role".into()))?;
                t2_core::life::companion_snapshot(conn, owner, role, chat.account_now(conn))
            }),
            "capability_cost_reference" => chat.read(|conn| {
                let role = payload["role_id"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or_else(|| T2Error::Validation("invalid capability role".into()))?;
                local_capability::cost_reference(conn, owner, role, chat.account_now(conn))
            }),
            "proactive_feedback" => chat.write(|tx| {
                let now = chat.account_now(tx);
                t2_core::life::submit_proactive_feedback(tx, owner, &payload, now)
            }),
            name if name.starts_with("workshop_") => {
                local_workshop::operation(&chat, name, &payload)
            }
            "life_intensity" => chat.read(|conn| {
                let role = payload["role_id"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or_else(|| T2Error::Validation("invalid intensity role".into()))?;
                t2_core::life::life_intensity_status(conn, owner, role, chat.account_now(conn))
            }),
            "delete_failed" => {
                chat.write(|tx| local_chat::delete_failed(tx, owner, &payload, now()))
            }
            _ => return Err("不支持的本机对话操作"),
        }
        .map_err(wire_error)?;
        chat.current().map_err(wire_error)?;
        if matches!(operation.as_str(), "proactive_feedback" | "delete_failed")
            || operation.starts_with("workshop_") && operation != "workshop_task"
        {
            start_worker(app, chat);
        }
        Ok(outcome)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub async fn local_chat_events_since(
    app: AppHandle,
    payload: Value,
    identity: RoleIdentity,
) -> Result<Value, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let chat = ChatAccount::open(&app, identity)?;
        let result = chat
            .read(|conn| {
                if payload["tail"].as_bool() == Some(true) {
                    local_chat::event_feed_tail(conn, chat.owner())
                } else if let Some(feed) = payload["feed"].as_object() {
                    local_chat::event_feed(
                        conn,
                        chat.owner(),
                        feed.get("chat").and_then(Value::as_i64).unwrap_or(0),
                        feed.get("proactive").and_then(Value::as_i64).unwrap_or(0),
                    )
                } else if payload["proactive"].as_bool() == Some(true) {
                    t2_core::life::delivered_contacts_since(
                        conn,
                        chat.owner(),
                        payload["after_event_id"].as_i64().unwrap_or(0),
                        payload["limit"].as_i64().unwrap_or(100),
                    )
                } else {
                    local_chat::events_since(conn, chat.owner(), &payload)
                }
            })
            .map_err(wire_error)?;
        if payload["tail"].as_bool() == Some(true) {
            start_worker(app, chat);
        }
        Ok(result)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

#[cfg(test)]
mod wakeup_tests {
    use super::ChatWorker;
    use std::sync::{Arc, Barrier};

    #[test]
    fn concurrent_installation_admits_exactly_one_native_timer() {
        let worker = Arc::new(ChatWorker::default());
        let barrier = Arc::new(Barrier::new(2));
        let other_worker = worker.clone();
        let other_barrier = barrier.clone();
        let other = std::thread::spawn(move || {
            other_barrier.wait();
            other_worker.claim_wakeup()
        });
        barrier.wait();
        let first = worker.claim_wakeup();
        assert_ne!(first, other.join().unwrap());
        assert!(!worker.claim_wakeup());
    }

    #[test]
    fn reply_parts_keeps_non_empty_text_when_sticker_id_is_present() {
        let response = serde_json::json!({
            "choices": [{
                "message": {
                    "content": "{\"messages\":[{\"type\":\"text\",\"content\":\"早安呀\",\"sticker_id\":7},{\"type\":\"text\",\"content\":\"\",\"sticker_id\":8},{\"type\":\"action\",\"content\":\"挥挥手\"}]}"
                }
            }]
        });
        let parts = t2_core::domain::chat_reply::reply_parts(&response);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].text, "早安呀");
        assert_eq!(parts[0].message_type, "text");
        assert_eq!(parts[1].text, "挥挥手");
        assert_eq!(parts[1].message_type, "action");
    }
}
