//! Android唯一系统通知提交者；策略未知不展示，旧账号与迟到策略均不能提交。
use crate::native_session::SessionSnapshot;
#[cfg(target_os = "android")]
use crate::native_session::{NativeSession, SessionError};
use crate::native_sse::NativeEvent;
use crate::notification_target::NotificationTarget;
#[cfg(target_os = "android")]
use crate::notification_target::{android_notification_id, NotificationState};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
#[cfg(target_os = "android")]
use tauri::{AppHandle, Manager};

/// 通知插件将无标签的普通消息发到 default 渠道。旧系统没有渠道。
pub(crate) fn is_message_notification(id: i32, tagged: bool, channel: Option<&str>) -> bool {
    id >= 0 && !tagged && channel.is_none_or(|channel| channel == "default")
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PreviewLevel {
    #[default]
    Off,
    GenericMessage,
    RoleOnly,
    FullPreview,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyInput {
    pub allowed: bool,
    pub preview_level: PreviewLevel,
    pub brand: String,
    pub role_names: HashMap<u64, String>,
}

impl Default for PolicyInput {
    fn default() -> Self {
        Self {
            allowed: false,
            preview_level: PreviewLevel::Off,
            brand: "Tango for Two".into(),
            role_names: HashMap::new(),
        }
    }
}

pub struct Candidate {
    pub target: NotificationTarget,
    pub history_id: Option<u64>,
    pub content: String,
    pub policy_revision: u64,
}

pub struct QueuedCandidate {
    pub generation: u64,
    pub connection_id: u64,
    pub candidate: Candidate,
}

#[derive(Default)]
pub struct NotificationQueue(VecDeque<QueuedCandidate>);

impl NotificationQueue {
    const CAPACITY: usize = 64;

    pub fn push(&mut self, item: QueuedCandidate) {
        if let Some(index) = self.0.iter().position(|pending| {
            pending.generation == item.generation
                && pending.connection_id == item.connection_id
                && pending.candidate.target == item.candidate.target
        }) {
            let pending = &self.0[index].candidate;
            if pending.policy_revision == item.candidate.policy_revision
                && pending.history_id >= item.candidate.history_id
            {
                return;
            }
            self.0.remove(index);
        }
        if self.0.len() == Self::CAPACITY {
            self.0.pop_front();
        }
        self.0.push_back(item);
    }

    pub fn drain(&mut self) -> VecDeque<QueuedCandidate> {
        std::mem::take(&mut self.0)
    }
}

#[derive(Default)]
pub struct DeliveryState {
    pub generation: u64,
    pub policy: PolicyInput,
    revision: u64,
    facts: HashSet<String>,
    fact_order: VecDeque<String>,
    rounds: HashMap<String, Option<u64>>,
    round_order: VecDeque<String>,
    #[cfg(target_os = "android")]
    remote_level: Option<PreviewLevel>,
}

#[cfg(target_os = "android")]
impl DeliveryState {
    pub fn accepts_candidate(&self, expected: &SessionSnapshot, revision: u64) -> bool {
        self.generation == expected.generation
            && self.revision == revision
            && self.policy.allowed
            && self.policy.preview_level != PreviewLevel::Off
    }

    /// 账号变更时清空旧事实与策略，默认不展示任何内容。
    pub fn reset(&mut self, app: &AppHandle, generation: u64) -> Result<(), SessionError> {
        self.revision += 1;
        self.generation = generation;
        self.policy = PolicyInput::default();
        self.remote_level = None;
        self.facts.clear();
        self.fact_order.clear();
        self.rounds.clear();
        self.round_order.clear();
        self.clear(app)
    }

    /// 本设备策略更改即时撤下旧消息；策略版本保护在途GET结果。
    pub fn apply_policy(
        &mut self,
        app: &AppHandle,
        policy: PolicyInput,
    ) -> Result<(), SessionError> {
        let changed = self.policy.allowed != policy.allowed
            || self.policy.preview_level != policy.preview_level;
        self.policy = policy;
        if changed {
            self.revision += 1;
            self.clear(app)?;
        }
        Ok(())
    }

    /// 平台侧仅按消息ID/tag清理，不经SDK正文JSON映射或cancelAll。
    pub fn clear(&mut self, _app: &AppHandle) -> Result<(), SessionError> {
        crate::android_credentials::clear_message_notifications()
    }

    /// 失败或未知策略撤下旧消息，但迟到查询不能影响新的本地策略或账号。
    pub fn query_failed(
        &mut self,
        app: &AppHandle,
        session: &NativeSession,
        expected: &SessionSnapshot,
        revision: u64,
    ) -> Result<(), SessionError> {
        if self.generation != expected.generation || self.revision != revision {
            return Ok(());
        }
        session.while_current(expected, || self.clear(app))?
    }
}

impl DeliveryState {
    /// 收到即记录事实；前台已消费或失败跳过的消息不在后来补发通知。
    pub fn observe(
        &mut self,
        expected: &SessionSnapshot,
        event: &NativeEvent,
        foreground: bool,
    ) -> Option<Candidate> {
        if self.generation != expected.generation {
            return None;
        }
        if event.event != "humanized_reply_part" && event.event != "proactive_message" {
            return None;
        }
        let envelope: Value = serde_json::from_str(&event.data).ok()?;
        if envelope
            .get("account_id")
            .and_then(Value::as_str)
            .is_some_and(|id| id != expected.scope.account_id)
        {
            return None;
        }
        let body = envelope.get("payload").unwrap_or(&envelope);
        let is_action = body["message_type"].as_str() == Some("action");
        let role_id = safe_id(&body["role_id"])?;
        let chapter_id = safe_id(&body["chapter_id"])?;
        let lineage = body["lineage_id"].as_str()?;
        if lineage.is_empty() || lineage.len() > 128 {
            return None;
        }
        let history_id = safe_id(&body["history_id"]);
        let proactive = event.event == "proactive_message"
            || matches!(
                body["source"].as_str(),
                Some("proactive" | "proactive_contact")
            )
            || body
                .get("proactive_event_id")
                .is_some_and(|value| !value.is_null());
        let job_id = if proactive {
            safe_id(&body["proactive_event_id"]).or_else(|| safe_id(&body["job_id"]))
        } else {
            safe_id(&body["job_id"])
        };
        let source = if proactive { "proactive" } else { "reply" };
        let round_key = if let Some(id) = job_id {
            format!("{source}:job:{id}")
        } else {
            format!("{source}:history:{}", history_id?)
        };
        let scope =
            serde_json::to_string(&(&expected.scope.backend, &expected.scope.account_id)).ok()?;
        let target = NotificationTarget {
            scope,
            role_id,
            chapter_id,
            lineage_id: lineage.into(),
            round_key,
        };
        if !target.valid() {
            return None;
        }
        let fact = if let Some(id) = history_id {
            format!("history:{role_id}:{chapter_id}:{lineage}:{id}")
        } else {
            format!(
                "event:{}",
                event
                    .id
                    .as_deref()
                    .filter(|id| !id.is_empty() && id.len() <= 128)?
            )
        };
        if !self.facts.insert(fact.clone()) {
            return None;
        }
        self.fact_order.push_back(fact);
        if self.fact_order.len() > 4096 {
            if let Some(oldest) = self.fact_order.pop_front() {
                self.facts.remove(&oldest);
            }
        }
        if foreground
            || !self.policy.allowed
            || self.policy.preview_level == PreviewLevel::Off
            || body["mobile_notification_suppressed"].as_bool() == Some(true)
        {
            return None;
        }
        let content = if is_action {
            "你有一条新消息"
        } else {
            body["message"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .or_else(|| {
                    body["content"]
                        .as_str()
                        .filter(|value| !value.trim().is_empty())
                })
                .unwrap_or("你有一条新消息")
        }
        .trim()
        .chars()
        .take(80)
        .collect::<String>();
        Some(Candidate {
            target,
            history_id,
            content,
            policy_revision: self.revision,
        })
    }

    /// 新消息提交前核当前世界的持久摘要；该只读接口不推进已读游标。
    pub fn visible(candidate: &Candidate, summary: &Value) -> bool {
        summary.as_array().is_some_and(|rows| {
            rows.iter().any(|row| {
                safe_id(&row["role_id"]) == Some(candidate.target.role_id)
                    && safe_id(&row["chapter_id"]) == Some(candidate.target.chapter_id)
                    && row["lineage_id"].as_str() == Some(candidate.target.lineage_id.as_str())
                    && candidate.history_id.is_some_and(|history| {
                        row["latest_visible_history_id"].as_u64().unwrap_or(0) >= history
                    })
            })
        })
    }

    fn accepts_update(&self, identity: &str, history_id: Option<u64>) -> bool {
        !matches!((self.rounds.get(identity), history_id),
            (Some(Some(previous)), Some(history)) if *previous >= history)
    }

    fn record_round(&mut self, identity: String, history_id: Option<u64>) {
        if !self.rounds.contains_key(&identity) {
            self.round_order.push_back(identity.clone());
        }
        self.rounds.insert(identity, history_id);
        if self.rounds.len() > 512 {
            if let Some(oldest) = self.round_order.pop_front() {
                self.rounds.remove(&oldest);
            }
        }
    }

    fn preview(
        &self,
        candidate: &Candidate,
        remote_level: PreviewLevel,
    ) -> Option<(PreviewLevel, String, String)> {
        if self.revision != candidate.policy_revision || !self.policy.allowed {
            return None;
        }
        let level = private_level(self.policy.preview_level, remote_level);
        let brand = self.policy.brand.trim();
        let brand = if brand.is_empty() {
            "Tango for Two"
        } else {
            brand
        };
        let role = self
            .policy
            .role_names
            .get(&candidate.target.role_id)
            .map(String::as_str)
            .unwrap_or(brand);
        let (title, body) = match level {
            PreviewLevel::Off => return None,
            PreviewLevel::GenericMessage => (brand.to_string(), "你有一条新消息".to_string()),
            PreviewLevel::RoleOnly => (role.to_string(), "发来一条消息".to_string()),
            PreviewLevel::FullPreview => (
                role.to_string(),
                candidate.content.chars().take(80).collect(),
            ),
        };
        Some((level, title, body))
    }
}

#[cfg(target_os = "android")]
impl DeliveryState {
    /// 在安卓界面线程一次完成复核和直接提交。调用方已锁定会话与前后台边界。
    pub fn commit(
        &mut self,
        app: &AppHandle,
        expected: &SessionSnapshot,
        candidate: Candidate,
        remote_level: PreviewLevel,
        submit: impl FnOnce(i32, &str, &str, &NotificationTarget) -> Result<bool, SessionError>,
    ) -> Result<bool, SessionError> {
        if !self.accepts_candidate(expected, candidate.policy_revision) {
            return Ok(false);
        }
        if remote_level == PreviewLevel::Off {
            self.clear(app)?;
            return Ok(false);
        }
        let Some((level, title, body)) = self.preview(&candidate, remote_level) else {
            return Ok(false);
        };
        let identity = candidate.target.identifier();
        if !self.accepts_update(&identity, candidate.history_id) {
            return Ok(false);
        }
        if self.remote_level.is_some_and(|previous| previous != level) {
            self.clear(app)?;
        }
        self.remote_level = Some(level);
        app.state::<NotificationState>()
            .lock()
            .map_err(|_| SessionError::Transient)?
            .scope = candidate.target.scope.clone();
        let shown = submit(
            android_notification_id(&identity),
            &title,
            &body,
            &candidate.target,
        )?;
        if shown {
            self.record_round(identity, candidate.history_id);
        }
        Ok(shown)
    }
}

/// 本地刚收紧而服务端查询仍旧时，采用两者中更少披露的档位。
fn private_level(local: PreviewLevel, remote: PreviewLevel) -> PreviewLevel {
    let rank = |level| match level {
        PreviewLevel::Off => 0,
        PreviewLevel::GenericMessage => 1,
        PreviewLevel::RoleOnly => 2,
        PreviewLevel::FullPreview => 3,
    };
    if rank(local) <= rank(remote) {
        local
    } else {
        remote
    }
}

/// 与页面Number.isSafeInteger保持相同的通知身份范围。
fn safe_id(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .filter(|id| *id > 0 && *id <= 9_007_199_254_740_991)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_session::{SessionScope, SessionTokens};
    use serde_json::json;

    #[test]
    fn privacy_cleanup_preserves_tagged_contacts_and_service_notifications() {
        assert!(is_message_notification(1, false, Some("default")));
        assert!(is_message_notification(12, false, None));
        assert!(!is_message_notification(
            1,
            true,
            Some("t2_online_contacts")
        ));
        assert!(!is_message_notification(1, true, Some("default")));
        assert!(!is_message_notification(-1, false, Some("default")));
        assert!(!is_message_notification(
            1,
            false,
            Some("t2_background_messages")
        ));
    }

    fn identity() -> SessionSnapshot {
        SessionSnapshot {
            scope: SessionScope {
                backend: "https://fixture.invalid".into(),
                account_id: "fixture".into(),
                session_id: "session".into(),
            },
            tokens: SessionTokens {
                access_token: String::new(),
                refresh_token: String::new(),
                session_id: "session".into(),
            },
            generation: 5,
            credential_revision: 1,
            server_verified: true,
        }
    }

    fn ready() -> DeliveryState {
        DeliveryState {
            generation: 5,
            policy: PolicyInput {
                allowed: true,
                preview_level: PreviewLevel::FullPreview,
                brand: "游戏".into(),
                role_names: [(1, "角色".into())].into(),
            },
            ..DeliveryState::default()
        }
    }

    fn message(account: &str, history: u64) -> NativeEvent {
        NativeEvent {
            event: "humanized_reply_part".into(), id: Some(format!("event-{history}")),
            data: json!({"account_id":account,"payload":{"role_id":1,"chapter_id":2,"lineage_id":"world","job_id":3,
                "history_id":history,"content":"私密正文".repeat(35)}}).to_string(),
        }
    }

    #[test]
    fn notification_queue_keeps_the_latest_segment_per_round_and_bounds_memory() {
        let mut queue = NotificationQueue::default();
        let mut delivery = ready();
        let account = identity();
        for history in [4, 6, 5] {
            let candidate = delivery
                .observe(&account, &message("fixture", history), false)
                .unwrap();
            queue.push(QueuedCandidate {
                generation: 5,
                connection_id: 7,
                candidate,
            });
        }
        let batch = queue.drain();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].candidate.history_id, Some(6));
        for history in 10..10 + NotificationQueue::CAPACITY as u64 + 1 {
            let mut candidate = delivery
                .observe(&account, &message("fixture", history), false)
                .unwrap();
            candidate.target.round_key = format!("reply:{history}");
            queue.push(QueuedCandidate {
                generation: 5,
                connection_id: 7,
                candidate,
            });
        }
        let batch = queue.drain();
        assert_eq!(batch.len(), NotificationQueue::CAPACITY);
        assert_eq!(batch.front().unwrap().candidate.history_id, Some(11));
        assert_eq!(
            batch.back().unwrap().candidate.history_id,
            Some(10 + NotificationQueue::CAPACITY as u64)
        );
        assert!(queue.drain().is_empty());
    }

    #[test]
    fn duplicate_history_and_foreground_events_cannot_reappear_as_notifications() {
        let mut delivery = ready();
        let account = identity();
        assert!(delivery
            .observe(&account, &message("other", 4), false)
            .is_none());
        assert!(delivery
            .observe(&account, &message("fixture", 4), true)
            .is_none());
        assert!(delivery
            .observe(&account, &message("fixture", 4), false)
            .is_none());
        let first = delivery
            .observe(&account, &message("fixture", 5), false)
            .unwrap();
        let mut duplicate = message("fixture", 5);
        duplicate.id = Some("different-envelope".into());
        assert!(delivery.observe(&account, &duplicate, false).is_none());
        let second = delivery
            .observe(&account, &message("fixture", 6), false)
            .unwrap();
        let round = first.target.identifier();
        assert_eq!(round, second.target.identifier());
        delivery.record_round(round.clone(), second.history_id);
        assert!(!delivery.accepts_update(&round, first.history_id));
        assert!(delivery.accepts_update(&round, Some(7)));
    }

    #[test]
    fn each_round_tracks_its_own_last_delivered_segment() {
        let target = NotificationTarget {
            scope: "fixture".into(),
            role_id: 1,
            chapter_id: 1,
            lineage_id: "fixture".into(),
            round_key: "reply:79488".into(),
        };
        let other = NotificationTarget {
            round_key: "reply:123912".into(),
            ..target.clone()
        };
        let keys = [target.identifier(), other.identifier()];
        for (first, second) in [(0, 1), (1, 0)] {
            let mut state = ready();
            state.record_round(keys[first].clone(), Some(12));
            assert!(!state.accepts_update(&keys[first], Some(11)));
            assert!(state.accepts_update(&keys[second], Some(11)));
            state.record_round(keys[second].clone(), Some(11));
            assert!(state.accepts_update(&keys[second], Some(12)));
            assert!(!state.accepts_update(&keys[first], Some(12)));
        }
    }

    #[test]
    fn preview_uses_most_private_policy_and_requires_current_conversation() {
        let mut delivery = ready();
        let candidate = delivery
            .observe(&identity(), &message("fixture", 5), false)
            .unwrap();
        assert!(!DeliveryState::visible(
            &candidate,
            &json!([{"role_id":1,"chapter_id":3,"lineage_id":"world","latest_visible_history_id":5}])
        ));
        assert!(DeliveryState::visible(
            &candidate,
            &json!([{"role_id":1,"chapter_id":2,"lineage_id":"world","latest_visible_history_id":5}])
        ));
        assert_eq!(
            delivery.preview(&candidate, PreviewLevel::GenericMessage),
            Some((
                PreviewLevel::GenericMessage,
                "游戏".into(),
                "你有一条新消息".into()
            ))
        );
        assert_eq!(
            delivery.preview(&candidate, PreviewLevel::RoleOnly),
            Some((PreviewLevel::RoleOnly, "角色".into(), "发来一条消息".into()))
        );
        assert_eq!(
            delivery
                .preview(&candidate, PreviewLevel::FullPreview)
                .unwrap()
                .2
                .chars()
                .count(),
            80
        );
        assert!(delivery.preview(&candidate, PreviewLevel::Off).is_none());
        delivery.policy.preview_level = PreviewLevel::GenericMessage;
        assert_eq!(
            delivery
                .preview(&candidate, PreviewLevel::FullPreview)
                .unwrap()
                .0,
            PreviewLevel::GenericMessage
        );
        delivery.revision += 1;
        assert!(delivery
            .preview(&candidate, PreviewLevel::FullPreview)
            .is_none());
    }
}
