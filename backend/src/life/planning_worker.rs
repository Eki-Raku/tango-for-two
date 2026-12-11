use crate::runtime::clock::ClockSample;
use jiff::SignedDuration;
use rusqlite::{Connection, Transaction};
use serde_json::Value;

use crate::{runtime::lease, DomainResult};

use super::{CALENDAR_LANE, EVENT_PLAN_LANE, SCHEDULE_LANE};

pub struct PlanningClaim {
    pub claim: lease::Claim,
    pub lane: &'static str,
}

/// Startup recovery is owned by the worker. Each normal tick processes at most one claim.
pub fn claim_planning_round(
    tx: &Transaction<'_>,
    owner: &str,
    clock: ClockSample,
) -> DomainResult<Option<PlanningClaim>> {
    super::enqueue_due_calendars(tx, owner, clock)?;
    super::enqueue_published_schedules(tx, owner, clock)?;
    for lane in [SCHEDULE_LANE, CALENDAR_LANE, EVENT_PLAN_LANE] {
        if lane != CALENDAR_LANE {
            lease::observe_tick(tx, owner, lane, clock.real)?;
        }
        if let Some(claim) =
            lease::claim(tx, owner, lane, clock.real, SignedDuration::from_mins(3))?
        {
            return Ok(Some(PlanningClaim { claim, lane }));
        }
    }
    Ok(None)
}

impl PlanningClaim {
    pub fn input(&self, conn: &Connection, owner: &str, clock: ClockSample) -> DomainResult<Value> {
        match self.lane {
            CALENDAR_LANE => super::calendar_job_input(conn, owner, &self.claim, clock),
            EVENT_PLAN_LANE => super::event_plan_job_input(conn, owner, &self.claim, clock),
            _ => super::schedule_job_input(conn, owner, &self.claim, clock),
        }
    }

    pub fn bind_input(
        &self,
        tx: &Transaction<'_>,
        owner: &str,
        clock: ClockSample,
        input: &Value,
    ) -> DomainResult<()> {
        if self.lane == CALENDAR_LANE {
            super::bind_calendar_request(tx, owner, &self.claim, clock, input)
        } else {
            self.input(tx, owner, clock).map(|_| ())
        }
    }

    pub fn settle(
        &self,
        tx: &Transaction<'_>,
        owner: &str,
        clock: ClockSample,
        result: Option<&Value>,
        unknown: bool,
    ) -> DomainResult<()> {
        match self.lane {
            CALENDAR_LANE if unknown => {
                super::settle_calendar_unknown(tx, owner, &self.claim, clock)
            }
            CALENDAR_LANE => super::settle_calendar_job(tx, owner, &self.claim, clock, result),
            EVENT_PLAN_LANE => super::settle_event_plan_job(tx, owner, &self.claim, clock, result),
            _ if unknown => super::settle_schedule_unknown(tx, owner, &self.claim, clock),
            _ => {
                let blocks = result
                    .and_then(|value| super::normalize_schedule_blocks(&value["blocks"]).ok());
                super::settle_schedule_job(tx, owner, &self.claim, clock, blocks.as_deref())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::Timestamp;
    use serde_json::json;

    #[test]
    fn normal_rounds_claim_both_roles_across_committed_ticks() {
        let mut db = crate::storage::test_db();
        let start = Timestamp::new(1700000000, 0).unwrap();
        let owner = "isolated-planner";
        let tx = db.transaction().unwrap();
        super::super::resume_periodic_planning(&tx, owner, start).unwrap();
        for (key, role_id) in [("daily:1", 1), ("daily:2", 2)] {
            lease::enqueue(
                &tx,
                owner,
                lease::Job {
                    key,
                    lane: SCHEDULE_LANE,
                    payload: &json!({"role_id": role_id}),
                    due: start,
                },
            )
            .unwrap();
        }
        tx.commit().unwrap();
        for (index, key) in ["daily:1", "daily:2"].into_iter().enumerate() {
            let tx = db.transaction().unwrap();
            let tick = start + SignedDuration::from_secs(index as i64 + 1);
            let work = claim_planning_round(&tx, owner, ClockSample::at(tick))
                .unwrap()
                .unwrap();
            assert_eq!(work.lane, SCHEDULE_LANE);
            assert_eq!(work.claim.key, key);
            work.claim.complete(&tx, owner, tick, |_| Ok(())).unwrap();
            tx.commit().unwrap();
        }
    }

    #[test]
    fn changing_the_game_day_does_not_expire_a_real_lease_or_skip_backoff() {
        let mut db = crate::storage::test_db();
        let tx = db.transaction().unwrap();
        let real = Timestamp::new(1700000000, 0).unwrap();
        let owner = "isolated-planner";
        lease::enqueue(
            &tx,
            owner,
            lease::Job {
                key: "one-day-plan",
                lane: SCHEDULE_LANE,
                payload: &json!({"role_id":1}),
                due: real,
            },
        )
        .unwrap();
        let first = claim_planning_round(&tx, owner, ClockSample::at(real))
            .unwrap()
            .unwrap();
        let jumped = ClockSample {
            business: real + SignedDuration::from_hours(24),
            real: real + SignedDuration::from_secs(1),
        };
        assert!(claim_planning_round(&tx, owner, jumped).unwrap().is_none());
        first.claim.verify(&tx, owner, jumped.real).unwrap();

        let expired = ClockSample {
            real: real + SignedDuration::from_mins(3),
            ..jumped
        };
        let replacement = claim_planning_round(&tx, owner, expired).unwrap().unwrap();
        assert!(matches!(
            first.claim.complete(&tx, owner, expired.real, |_| Ok(())),
            Err(crate::T2Error::LocalRoleConflict)
        ));
        let next = expired.real + SignedDuration::from_secs(30);
        replacement
            .claim
            .retry(&tx, owner, expired.real, next)
            .unwrap();
        let before_retry = ClockSample {
            business: jumped.business + SignedDuration::from_hours(24),
            real: next - SignedDuration::from_secs(1),
        };
        assert!(claim_planning_round(&tx, owner, before_retry)
            .unwrap()
            .is_none());
        let after_retry = ClockSample {
            business: real - SignedDuration::from_hours(24),
            real: next,
        };
        assert_eq!(
            claim_planning_round(&tx, owner, after_retry)
                .unwrap()
                .unwrap()
                .claim
                .attempt,
            3
        );
    }
}
