use serde::{Deserialize, Serialize};
use std::sync::Mutex;

/// Navigation identity only; never store a token or message body here.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationTarget {
    pub scope: String,
    pub role_id: u64,
    pub chapter_id: u64,
    pub lineage_id: String,
    pub round_key: String,
}

impl NotificationTarget {
    pub fn valid(&self) -> bool {
        !self.scope.is_empty()
            && self.scope.len() <= 1024
            && self.role_id > 0
            && self.chapter_id > 0
            && !self.lineage_id.is_empty()
            && self.lineage_id.len() <= 128
            && !self.round_key.is_empty()
            && self.round_key.len() <= 128
    }

    pub fn identifier(&self) -> String {
        serde_json::to_string(self).expect("notification target is serializable")
    }
}

#[derive(Default)]
pub struct NotificationContext {
    pub scope: String,
    pub pending: Option<NotificationTarget>,
}

pub type NotificationState = Mutex<NotificationContext>;

// Android receives a compact, repeatable ID. The 31-bit projection can collide;
// retain the complete target for navigation and per-conversation bookkeeping.
#[cfg(any(not(any(target_os = "macos", target_os = "windows")), test))]
pub fn android_notification_id(key: &str) -> i32 {
    let hash = key.bytes().fold(2166136261u32, |hash, byte| {
        (hash ^ byte as u32).wrapping_mul(16777619)
    });
    (hash & 0x7fffffff) as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn notification_identity_preserves_conversation_and_round() {
        let target = NotificationTarget {
            scope: "account-a".into(),
            role_id: 1,
            chapter_id: 2,
            lineage_id: "world-a".into(),
            round_key: "reply:4".into(),
        };
        assert!(target.valid());
        let other = NotificationTarget {
            round_key: "proactive:4".into(),
            ..target.clone()
        };
        assert_ne!(target.identifier(), other.identifier());
        assert_ne!(
            android_notification_id(&target.identifier()),
            android_notification_id(&other.identifier())
        );
        assert_eq!(
            serde_json::from_str::<NotificationTarget>(&target.identifier()).unwrap(),
            target
        );
    }
}
