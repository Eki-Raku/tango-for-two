//! Client projections for cloud-authoritative Credits and local BYOK usage facts.
mod credits;
mod gateway;
mod usage;

pub use credits::{CreditCycle, CreditError, Credits};
pub use gateway::{
    FallbackAuthorization, FallbackFailure, OfficialAction, OfficialRequestState, OfficialStatus,
    RequestId, RequestIdError,
};
pub use usage::{
    AccountUsage, AttemptOutcome, BillingSource, LocalUsageFact, TokenUsage, UsageItem,
    UsageObservation, UsageTotals,
};

#[cfg(test)]
mod tests;
