use std::{fmt, str::FromStr};

use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Error)]
#[error("invalid gateway request id")]
pub struct RequestIdError;

/// The caller persists one ID per operation before the first network attempt.
#[derive(Clone, Debug, Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub struct RequestId(String);

impl RequestId {
    pub fn new() -> Self {
        Self(Uuid::new_v4().simple().to_string())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// An authorized fallback has a stable, independent ledger identity.
    pub fn platform_fallback(&self) -> Self {
        let hash = Sha256::digest(format!("t2:platform-fallback:v1:{}", self.0));
        Self(format!("{:x}", hash)[..32].to_owned())
    }
}

impl Default for RequestId {
    fn default() -> Self {
        Self::new()
    }
}

impl FromStr for RequestId {
    type Err = RequestIdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.len() == 32
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            Ok(Self(value.into()))
        } else {
            Err(RequestIdError)
        }
    }
}

impl fmt::Display for RequestId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for RequestId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfficialRequestState {
    Ready,
    AwaitingStatus,
    Pending,
    Succeeded,
    Failed,
    Uncertain,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OfficialAction {
    Submit,
    Lookup,
    None,
}

pub use t2_rules::model_receipt::Status as OfficialStatus;

impl OfficialRequestState {
    pub fn next_action(self) -> OfficialAction {
        match self {
            Self::Ready => OfficialAction::Submit,
            Self::AwaitingStatus | Self::Pending => OfficialAction::Lookup,
            Self::Succeeded | Self::Failed | Self::Uncertain => OfficialAction::None,
        }
    }

    /// Persist this transition before sending a POST, including after restarts.
    pub fn begin_submit(self) -> Option<Self> {
        (self == Self::Ready).then_some(Self::AwaitingStatus)
    }

    pub fn observe(self, status: OfficialStatus) -> Self {
        if matches!(
            self,
            Self::Ready | Self::Succeeded | Self::Failed | Self::Uncertain
        ) {
            return self;
        }
        match status {
            OfficialStatus::Pending => Self::Pending,
            OfficialStatus::Succeeded => Self::Succeeded,
            OfficialStatus::Failed => Self::Failed,
            OfficialStatus::NotFound => self,
            OfficialStatus::Uncertain => Self::Uncertain,
        }
    }
}

/// Frozen owner/purpose-scoped custom route authorization. The caller compares
/// against the current, still-authorized route before the separate platform attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct FallbackAuthorization {
    pub epoch: u64,
    pub connection_id: i64,
    pub connection_revision: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FallbackFailure {
    AuthFailed,
    AccessDenied,
    QuotaExhausted,
    RateLimited,
    Network,
    UpstreamTimeout,
    ImageResultUnknown,
    ImageProviderCooldown { eligible: bool },
    Ineligible,
}

impl FallbackAuthorization {
    pub fn permits(
        self,
        current: Option<Self>,
        failure: FallbackFailure,
        prior_platform_dispatch: bool,
    ) -> bool {
        !prior_platform_dispatch
            && self.epoch > 0
            && self.connection_id > 0
            && self.connection_revision > 0
            && current == Some(self)
            && !matches!(
                failure,
                FallbackFailure::Ineligible
                    | FallbackFailure::ImageProviderCooldown { eligible: false }
            )
    }
}
