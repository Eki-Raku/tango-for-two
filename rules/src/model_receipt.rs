use serde::Deserialize;
use serde_json::Value;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    #[serde(alias = "started")]
    Pending,
    Succeeded,
    Failed,
    Uncertain,
    // A 404 is resolved by the receipt endpoint, never by a status in its body.
    #[serde(skip)]
    NotFound,
}

impl Status {
    pub fn accepts_result(self, result: Option<&Value>) -> bool {
        self != Self::Succeeded || result.is_some_and(Value::is_object)
    }
}

pub fn is_missing_receipt(code: Option<u16>, data: &Value) -> bool {
    code == Some(404) && data["error_code"] == "COMMON-9001"
}

/// A pending cancellation gives no proof whether the avatar was dispatched.
pub fn avatar_cancel_phase(dispatched: Option<bool>) -> &'static str {
    match dispatched {
        Some(true) => "cancel_sent",
        Some(false) => "cancel_unsent",
        None => "cancel_sync",
    }
}
