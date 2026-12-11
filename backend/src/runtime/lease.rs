use jiff::SignedDuration;
use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::Value;
use uuid::Uuid;

use crate::{DomainResult, T2Error};

/// All timestamps are real UTC, independent of a simulated account clock.
pub struct Job<'a> {
    pub key: &'a str,
    pub lane: &'a str,
    pub payload: &'a Value,
    pub due: Timestamp,
}

#[derive(Clone)]
pub struct Claim {
    owner: String,
    token: String,
    pub key: String,
    pub payload: Value,
    pub attempt: i64,
}

pub fn enqueue(tx: &Transaction<'_>, owner: &str, job: Job<'_>) -> DomainResult<bool> {
    let payload = serde_json::to_string(job.payload)?;
    Ok(tx.execute(
        "INSERT INTO local_runtime_job(owner_user_id,job_key,lane,payload,next_run_at)
         VALUES (?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,job_key) DO NOTHING",
        params![owner, job.key, job.lane, payload, job.due.as_millisecond()],
    )? == 1)
}

pub fn claim(
    tx: &Transaction<'_>,
    owner: &str,
    lane: &str,
    now: Timestamp,
    ttl: SignedDuration,
) -> DomainResult<Option<Claim>> {
    let ttl_ms = i64::try_from(ttl.as_millis())
        .map_err(|_| T2Error::Validation("invalid runtime lease duration".into()))?;
    let now = now.as_millisecond();
    let expiry = now
        .checked_add(ttl_ms)
        .filter(|_| ttl_ms > 0)
        .ok_or_else(|| T2Error::Validation("invalid runtime lease duration".into()))?;
    let token = Uuid::new_v4().to_string();
    let row = tx
        .query_row(
            "UPDATE local_runtime_job
         SET lease_token=?4,lease_until=?5,attempt=attempt+1
         WHERE owner_user_id=?1 AND job_key=(
             SELECT job_key FROM local_runtime_job
             WHERE owner_user_id=?1 AND lane=?2 AND completed=0 AND next_run_at<=?3
               AND (lease_until IS NULL OR lease_until<=?3)
             ORDER BY next_run_at,job_key LIMIT 1)
         RETURNING job_key,payload,attempt",
            params![owner, lane, now, token, expiry],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()?;
    row.map(|(key, payload, attempt)| {
        Ok(Claim {
            owner: owner.to_owned(),
            token,
            key,
            payload: serde_json::from_str(&payload)?,
            attempt,
        })
    })
    .transpose()
}

impl Claim {
    pub fn verify(&self, conn: &Connection, owner: &str, now: Timestamp) -> DomainResult<()> {
        if owner == self.owner
            && conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM local_runtime_job WHERE owner_user_id=?1
             AND job_key=?2 AND lease_token=?3 AND lease_until>?4 AND completed=0)",
                params![owner, self.key, self.token, now.as_millisecond()],
                |row| row.get::<_, bool>(0),
            )?
        {
            Ok(())
        } else {
            Err(T2Error::LocalRoleConflict)
        }
    }

    /// Extend the current attempt only. An expired or replaced worker cannot
    /// reclaim authority through its heartbeat.
    pub fn renew(
        &self,
        tx: &Transaction<'_>,
        owner: &str,
        now: Timestamp,
        ttl: SignedDuration,
    ) -> DomainResult<()> {
        let expiry = now
            .checked_add(ttl)
            .ok()
            .filter(|expiry| expiry.as_millisecond() > now.as_millisecond())
            .ok_or_else(|| T2Error::Validation("invalid runtime lease duration".into()))?;
        if owner != self.owner
            || tx.execute(
                "UPDATE local_runtime_job SET lease_until=max(lease_until,?5)
             WHERE owner_user_id=?1 AND job_key=?2 AND lease_token=?3
                 AND lease_until>?4 AND completed=0",
                params![
                    owner,
                    self.key,
                    self.token,
                    now.as_millisecond(),
                    expiry.as_millisecond()
                ],
            )? != 1
        {
            return Err(T2Error::LocalRoleConflict);
        }
        Ok(())
    }

    /// Complete the job and apply its domain writes in the same account transaction.
    /// Propagate errors to the transaction owner so neither update commits in isolation.
    pub fn complete<T>(
        &self,
        tx: &Transaction<'_>,
        owner: &str,
        now: Timestamp,
        apply: impl FnOnce(&Transaction<'_>) -> DomainResult<T>,
    ) -> DomainResult<T> {
        self.finish(tx, owner, now, None)?;
        apply(tx)
    }

    pub fn retry(
        &self,
        tx: &Transaction<'_>,
        owner: &str,
        now: Timestamp,
        next_run_at: Timestamp,
    ) -> DomainResult<()> {
        self.finish(tx, owner, now, Some(next_run_at.as_millisecond()))
    }

    fn finish(
        &self,
        tx: &Transaction<'_>,
        owner: &str,
        now: Timestamp,
        next_run: Option<i64>,
    ) -> DomainResult<()> {
        if owner != self.owner || tx.execute(
            "UPDATE local_runtime_job SET completed=(?5 IS NULL),lease_token=NULL,lease_until=NULL,
                 next_run_at=coalesce(?5,next_run_at),payload=CASE
                   WHEN ?5 IS NOT NULL THEN payload
                   WHEN json_type(payload,'$.dedup_fingerprint')='text'
                     THEN json_object('dedup_fingerprint',json_extract(payload,'$.dedup_fingerprint'))
                   ELSE '{}' END
             WHERE owner_user_id=?1 AND job_key=?2 AND lease_token=?3 AND lease_until>?4 AND completed=0",
            params![owner, self.key, self.token, now.as_millisecond(), next_run],
        )? != 1 {
            return Err(T2Error::LocalRoleConflict);
        }
        Ok(())
    }
}

/// Persist the lane's most recent successfully processed UTC tick.
/// Call from the same transaction as that tick's durable scheduling changes.
pub fn observe_tick(
    tx: &Transaction<'_>,
    owner: &str,
    lane: &str,
    observed: Timestamp,
) -> DomainResult<()> {
    tx.execute(
        "INSERT INTO local_runtime_observation(owner_user_id,lane,observed_at) VALUES (?1,?2,?3)
         ON CONFLICT(owner_user_id,lane) DO UPDATE SET observed_at=max(observed_at,excluded.observed_at)",
        params![owner, lane, observed.as_millisecond()],
    )?;
    Ok(())
}

/// Resume a lane whose periodic opportunities must expire during downtime.
/// Explicit retry and recovery of acquired work stay eligible. Call once per
/// runtime start, before the lane claims work.
pub fn resume_periodic_lane(
    tx: &Transaction<'_>,
    owner: &str,
    lane: &str,
    resumed: Timestamp,
) -> DomainResult<(Option<super::clock::OfflineGap>, usize)> {
    let prior = tx
        .query_row(
            "SELECT observed_at FROM local_runtime_observation WHERE owner_user_id=?1 AND lane=?2",
            params![owner, lane],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    let gap = prior
        .and_then(|value| Timestamp::from_millisecond(value).ok())
        .and_then(|last| super::clock::OfflineGap::between(last, resumed));
    let skipped = match gap {
        // A tick can observe several due jobs but claim only one. Any
        // unclaimed opportunity already overdue at restart must also expire.
        Some(_) => tx.execute(
            "UPDATE local_runtime_job SET completed=1,payload='{}' WHERE owner_user_id=?1 AND lane=?2
               AND completed=0 AND attempt=0 AND next_run_at<?3",
            params![owner, lane, resumed.as_millisecond()],
        )?,
        None => 0,
    };
    observe_tick(tx, owner, lane, resumed)?;
    Ok((gap, skipped))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn expired_claim_cannot_apply_and_replacement_completes_once() {
        let mut db = crate::storage::test_db();
        let due = Timestamp::new(100, 0).unwrap();
        let ttl = SignedDuration::from_secs(30);
        let tx = db.transaction().unwrap();
        assert!(enqueue(
            &tx,
            "owner",
            Job {
                key: "one",
                lane: "life",
                payload: &json!({}),
                due
            }
        )
        .unwrap());
        let old = claim(&tx, "owner", "life", due, ttl).unwrap().unwrap();
        assert!(claim(&tx, "owner", "life", due, ttl).unwrap().is_none());
        tx.commit().unwrap();

        let tx = db.transaction().unwrap();
        let current = claim(&tx, "owner", "life", due + ttl, ttl)
            .unwrap()
            .unwrap();
        assert_eq!(current.attempt, 2);
        assert!(old
            .complete::<()>(&tx, "owner", due + ttl, |_| panic!("stale write"))
            .is_err());
        current
            .complete(&tx, "owner", due + ttl, |_| Ok(()))
            .unwrap();
        assert!(claim(&tx, "owner", "life", due + ttl + ttl, ttl)
            .unwrap()
            .is_none());
        tx.commit().unwrap();
    }
    #[test]
    fn heartbeat_prevents_early_takeover_and_cannot_revive_an_expired_claim() {
        let mut db = crate::storage::test_db();
        let now = Timestamp::new(100, 0).unwrap();
        let ttl = SignedDuration::from_secs(10);
        let heartbeat = now + SignedDuration::from_secs(5);
        let tx = db.transaction().unwrap();
        enqueue(
            &tx,
            "a",
            Job {
                key: "job",
                lane: "life",
                payload: &json!({}),
                due: now,
            },
        )
        .unwrap();
        let first = claim(&tx, "a", "life", now, ttl).unwrap().unwrap();
        first.renew(&tx, "a", heartbeat, ttl).unwrap();
        assert!(claim(&tx, "a", "life", now + ttl, ttl).unwrap().is_none());
        let expiry = heartbeat + ttl;
        let second = claim(&tx, "a", "life", expiry, ttl).unwrap().unwrap();
        assert_eq!(second.attempt, 2);
        assert!(matches!(
            first.renew(&tx, "a", expiry, ttl),
            Err(T2Error::LocalRoleConflict)
        ));
        tx.commit().unwrap();
    }

    #[test]
    fn resume_skips_overdue_unclaimed_periodic_work() {
        let mut db = crate::storage::test_db();
        let before = Timestamp::new(100, 0).unwrap();
        let during = before + SignedDuration::from_secs(30);
        let resumed = before + SignedDuration::from_secs(60);
        let tx = db.transaction().unwrap();
        observe_tick(&tx, "owner", "life", before).unwrap();
        for (key, due) in [("retry", before), ("missed", during), ("current", resumed)] {
            enqueue(
                &tx,
                "owner",
                Job {
                    key,
                    lane: "life",
                    payload: &json!({}),
                    due,
                },
            )
            .unwrap();
        }
        let active = claim(&tx, "owner", "life", before, SignedDuration::from_secs(10))
            .unwrap()
            .unwrap();
        active.retry(&tx, "owner", before, during).unwrap();
        enqueue(
            &tx,
            "owner",
            Job {
                key: "already-due",
                lane: "life",
                payload: &json!({}),
                due: before,
            },
        )
        .unwrap();
        tx.commit().unwrap();
        let tx = db.transaction().unwrap();
        let (gap, skipped) = resume_periodic_lane(&tx, "owner", "life", resumed).unwrap();
        assert!(gap.unwrap().missed(during));
        assert_eq!(skipped, 2);
        let first = claim(&tx, "owner", "life", resumed, SignedDuration::from_secs(10))
            .unwrap()
            .unwrap();
        assert_eq!(first.key, "retry");
        let second = claim(&tx, "owner", "life", resumed, SignedDuration::from_secs(10))
            .unwrap()
            .unwrap();
        assert_eq!(second.key, "current");
        tx.commit().unwrap();
    }
}
