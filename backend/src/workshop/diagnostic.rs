use serde::Deserialize;
use serde_json::{json, Value};

use crate::providers::gateway::OfficialFailureDetail;

use super::generation::ParseReason;

pub(super) fn sanitize(value: &Value) -> Option<Value> {
    let mut diagnostic = json!(OfficialFailureDetail::from_receipt(value).unwrap_or_default());
    if let Ok(reason) = ParseReason::deserialize(&value["parse_reason"]) {
        diagnostic["parse_reason"] = json!(reason);
    }
    (diagnostic != json!({})).then_some(diagnostic)
}

pub(crate) struct TaskFailure<'a> {
    pub code: Option<&'a str>,
    pub diagnostic: Option<Value>,
}

impl<'a> TaskFailure<'a> {
    pub fn from_error(error: &'a Value) -> Self {
        Self {
            code: error["error_code"].as_str().filter(|code| {
                matches!(
                    *code,
                    "WS-2004"
                        | "WS-3001"
                        | "WS-3002"
                        | "WS-3003"
                        | "WS-3004"
                        | "WS-3005"
                        | "WS-3006"
                        | "WS-3007"
                        | "WS-3009"
                        | "WS-3010"
                        | "WS-3011"
                        | "WS-3012"
                )
            }),
            diagnostic: sanitize(&error["diagnostic"]),
        }
    }

    pub fn stage(&self) -> Option<&str> {
        self.diagnostic.as_ref()?.get("stage")?.as_str()
    }

    pub fn detail(&self) -> Option<String> {
        let mut parts = vec![self.code?.to_owned()];
        if let Some(diagnostic) = &self.diagnostic {
            if let Some(stage) = self.stage() {
                parts.push(stage.to_owned());
            }
            if let Some(status) = diagnostic["http_status"].as_u64() {
                parts.push(format!("HTTP {status}"));
            }
            if let Some(code) = diagnostic["provider_error_code"].as_str() {
                parts.push(code.to_owned());
            }
            if let Some(model) = diagnostic["model_name"].as_str() {
                parts.push(format!("model={model}"));
            }
            if let Some(reason) = diagnostic["parse_reason"].as_str() {
                parts.push(reason.to_owned());
            }
        }
        Some(parts.join(" · "))
    }
}
