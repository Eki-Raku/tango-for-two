use std::{future::Future, ops::ControlFlow, time::Duration};

use tokio::{
    sync::watch,
    time::{self, MissedTickBehavior},
};

use crate::{DomainResult, T2Error};

use super::instance::RuntimeInstance;

/// Run one awaited worker tick at a time while holding the data directory lock.
/// Slow ticks skip elapsed intervals. A shutdown waits for the current tick,
/// allowing its transaction to finish under the caller's account and lease fences.
pub async fn run<F, Tick>(
    _instance: RuntimeInstance,
    period: Duration,
    mut shutdown: watch::Receiver<bool>,
    mut tick: Tick,
) -> DomainResult<()>
where
    F: Future<Output = DomainResult<ControlFlow<()>>>,
    Tick: FnMut() -> F,
{
    if period.is_zero() {
        return Err(T2Error::Validation("invalid scheduler period".into()));
    }
    let mut timer = time::interval(period);
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        if *shutdown.borrow_and_update() {
            return Ok(());
        }
        tokio::select! {
            biased;
            changed = shutdown.changed() => {
                if changed.is_err() {
                    return Ok(());
                }
            }
            _ = timer.tick() => {
                if tick().await?.is_break() {
                    return Ok(());
                }
            },
        }
    }
}
