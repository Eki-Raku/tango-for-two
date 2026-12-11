use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{CreditCycle, Credits, OfficialRequestState, RequestId};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UsageTotals {
    pub calls: u64,
    pub credits: Credits,
    pub measured_tokens: u64,
    pub unknown_calls: u64,
    pub pending_calls: u64,
    #[serde(default)]
    pub pending_reconcile_calls: u64,
    #[serde(default)]
    pub unattributed_credits: Credits,
    pub token_unknown_calls: u64,
    pub byok_calls: u64,
    pub byok_tokens: u64,
}

impl UsageTotals {
    pub fn record_local_attempt(
        &mut self,
        state: OfficialRequestState,
        fact: Option<&LocalUsageFact>,
    ) {
        self.calls += 1;
        self.byok_calls += 1;
        if matches!(
            state,
            OfficialRequestState::AwaitingStatus | OfficialRequestState::Pending
        ) {
            self.pending_calls += 1;
        } else if let Some(tokens) = fact.and_then(|fact| fact.usage.total_tokens()) {
            self.measured_tokens = self.measured_tokens.saturating_add(tokens);
            self.byok_tokens = self.byok_tokens.saturating_add(tokens);
        } else {
            self.token_unknown_calls += 1;
            if fact.is_none_or(|fact| fact.outcome != AttemptOutcome::NotSent) {
                self.unknown_calls += 1;
            }
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UsageItem {
    pub role_id: Option<i64>,
    pub purpose: String,
    pub billing_source: BillingSource,
    pub fallback_calls: u64,
    pub fallback_credits: Credits,
    #[serde(flatten)]
    pub totals: UsageTotals,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AccountUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metering_version: Option<u64>,
    pub group: Value,
    /// Missing on legacy payloads and `Some(Value::Null)` when explicitly cleared.
    #[serde(
        default,
        deserialize_with = "deserialize_present_package",
        skip_serializing_if = "Option::is_none"
    )]
    pub platform_package: Option<Value>,
    pub cycle: CreditCycle,
    pub usage: UsageTotals,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totals: Option<UsageTotals>,
    pub items: Vec<UsageItem>,
    pub unattributed_calls: u64,
}

fn deserialize_present_package<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BillingSource {
    Platform,
    Custom,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttemptOutcome {
    Succeeded,
    Failed,
    Uncertain,
    NotSent,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(tag = "quality", content = "tokens", rename_all = "snake_case")]
pub enum UsageObservation {
    Unknown,
    Measured(TokenUsage),
}

impl UsageObservation {
    pub fn from_openai(response: &Value) -> Self {
        let usage = &response["usage"];
        Self::from_counts(
            count_alias(usage, "prompt_tokens", "input_tokens"),
            count_alias(usage, "completion_tokens", "output_tokens"),
            count(usage.get("total_tokens")),
        )
    }

    pub fn from_anthropic(response: &Value) -> Self {
        let usage = &response["usage"];
        Self::from_counts(
            count(usage.get("input_tokens")),
            count(usage.get("output_tokens")),
            count(usage.get("total_tokens")),
        )
    }

    pub fn from_counts(input: Option<u64>, output: Option<u64>, total: Option<u64>) -> Self {
        let valid = |value: &u64| *value <= i64::MAX as u64;
        let input = input.filter(valid);
        let output = output.filter(valid);
        let total = total.filter(valid);
        let sum = input.zip(output).map(|(input, output)| input + output);
        let total = total.or(sum).filter(valid);
        match total.filter(|total| sum.is_none_or(|sum| *total >= sum)) {
            Some(total) => Self::Measured(TokenUsage {
                input_tokens: input,
                output_tokens: output,
                total_tokens: total,
            }),
            None => Self::Unknown,
        }
    }

    pub fn total_tokens(self) -> Option<u64> {
        match self {
            Self::Unknown => None,
            Self::Measured(tokens) => Some(tokens.total_tokens),
        }
    }
}

fn count(value: Option<&Value>) -> Option<u64> {
    value?.as_u64().filter(|value| *value <= i64::MAX as u64)
}

fn count_alias(usage: &Value, name: &str, alias: &str) -> Option<u64> {
    count(usage.get(name).or_else(|| usage.get(alias)))
}

/// Personal-provider facts can be projected locally after an attempt ends.
/// They never modify the cloud account's credit cycle.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct LocalUsageFact {
    pub request_id: RequestId,
    pub outcome: AttemptOutcome,
    pub usage: UsageObservation,
}

impl LocalUsageFact {
    pub fn billing_source(&self) -> BillingSource {
        BillingSource::Custom
    }

    pub fn platform_credits(&self) -> Credits {
        Credits::ZERO
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn account_usage_accepts_legacy_and_current_platform_packages() {
        let mut snapshot = json!({
            "group": {"id": 42, "name": "测试用户组"},
            "cycle": {
                "id": "test-cycle", "group_id": 42, "configured": true,
                "starts_at": "2026-11-01T00:00:00Z", "ends_at": "2026-12-01T00:00:00Z",
                "grant": "1000", "settled": "0", "reserved": "0",
            },
            "usage": UsageTotals::default(),
            "items": [],
            "unattributed_calls": 0,
        });
        let legacy: AccountUsage = serde_json::from_value(snapshot.clone()).unwrap();
        assert_eq!(legacy.platform_package, None);
        assert_eq!(legacy.group, snapshot["group"]);
        assert_eq!(legacy.cycle.id, "test-cycle");
        assert!(serde_json::to_value(legacy)
            .unwrap()
            .get("platform_package")
            .is_none());

        snapshot["platform_package"] = Value::Null;
        let cleared: AccountUsage = serde_json::from_value(snapshot.clone()).unwrap();
        assert_eq!(cleared.platform_package, Some(Value::Null));
        assert_eq!(
            serde_json::to_value(cleared)
                .unwrap()
                .get("platform_package"),
            Some(&Value::Null)
        );

        let package = json!({
            "id": 7, "name": "测试套餐", "revision_id": 18,
            "routes": [{"purpose": "chat", "model": "test-model"}],
        });
        snapshot["platform_package"] = package.clone();
        let current: AccountUsage = serde_json::from_value(snapshot).unwrap();
        assert_eq!(current.platform_package.as_ref(), Some(&package));
        assert_eq!(
            serde_json::to_value(current).unwrap()["platform_package"],
            package
        );
    }
}
