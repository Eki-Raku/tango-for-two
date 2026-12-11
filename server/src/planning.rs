use crate::postgres::{PgConnection, PgExecutor};
use jiff::civil::Date;
use jiff::civil::DateTime;
use jiff::civil::Time;
use jiff::SignedDuration;
use jiff::Span;
use jiff::Timestamp;
use jiff_sqlx::ToSqlx;
use serde_json::{json, Value};

use crate::store::{self, Job, JobScope, StoreError};
use t2_rules::calendar::CalendarSource::Shared;
use t2_rules::planning::{preparation_targets, DEFAULT_DRAFT_TIME};
use t2_rules::schedule::{contains_clock, normalize_shared_schedule};

pub fn normalize_day(input: &Value) -> Option<Vec<Value>> {
    normalize_shared_schedule(input).ok()
}

pub fn draft_time() -> Result<Time, &'static str> {
    match std::env::var("T2_GAME_DRAFT_TIME") {
        Ok(configured) => {
            Time::strptime("%H:%M", &configured).map_err(|_| "次日日程时间须为 HH:MM")
        }
        Err(_) => Ok(DEFAULT_DRAFT_TIME),
    }
}

pub fn month(day: Date) -> Date {
    day.first_of_month()
}

fn month_end(first: Date) -> Option<Date> {
    first
        .checked_add(Span::new().months(1))
        .ok()?
        .yesterday()
        .ok()
}

pub async fn calendar<'db>(
    db: impl PgExecutor<'db>,
    scope: &JobScope,
    first: Date,
) -> Result<Option<Value>, crate::postgres::Error> {
    // 月历和任务收据在同一行提交，失败或失败后撤权的任务不会产生半份月历。
    crate::postgres::query_scalar(
        "SELECT result->'entries' FROM game_job
         WHERE account_id=$1 AND role_id=$2 AND kind='schedule' AND state='succeeded'
           AND payload->>'month'=$3 AND result ? 'entries'
         ORDER BY finished_at, job_id LIMIT 1",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(first.to_string())
    .fetch_optional(db)
    .await
}

pub async fn day_plan<'db>(
    db: impl PgExecutor<'db>,
    scope: &JobScope,
    day: Date,
) -> Result<Option<Value>, crate::postgres::Error> {
    crate::postgres::query_scalar(
        "SELECT blocks FROM game_plan WHERE account_id=$1 AND role_id=$2 AND local_day=$3",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(day.to_sqlx())
    .fetch_optional(db)
    .await
}

pub fn active_block(block: &Value, local: DateTime) -> bool {
    let clock = local.strftime("%H:%M").to_string();
    contains_clock(block, &clock)
        && !matches!(
            block["activity_type"].as_str(),
            None | Some("unknown" | "sleep")
        )
}

pub async fn wake_after_plan(
    db: &mut PgConnection,
    scope: &JobScope,
) -> Result<(), crate::postgres::Error> {
    crate::postgres::query("UPDATE game_role SET next_life_at=least(next_life_at, now()) WHERE account_id=$1 AND role_id=$2")
        .bind(&scope.account_id).bind(scope.role_id).execute(&mut *db).await?;
    crate::postgres::query(
        "INSERT INTO game_timeline_version (account_id,role_id) VALUES ($1,$2)
         ON CONFLICT (account_id,role_id) DO UPDATE SET version=game_timeline_version.version+1",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn register_due(
    db: &mut PgConnection,
    scope: &JobScope,
    revision: i32,
    local: DateTime,
    draft_at: Time,
) -> Result<Option<Timestamp>, StoreError> {
    let (months, days) = preparation_targets(local, draft_at);
    let mut wake = None;
    for first in months {
        if calendar(&mut *db, scope, first).await?.is_none() {
            if let Some(next) = register_plan(db, scope, revision, "month", first).await? {
                wake = Some(wake.map_or(next, |known: Timestamp| known.min(next)));
            }
        }
    }
    for target in days {
        if day_plan(&mut *db, scope, target).await?.is_none()
            && calendar(&mut *db, scope, month(target)).await?.is_some()
        {
            if let Some(next) = register_plan(db, scope, revision, "local_day", target).await? {
                wake = Some(wake.map_or(next, |known| known.min(next)));
            }
        }
    }
    Ok(wake)
}

async fn register_plan(
    db: &mut PgConnection,
    scope: &JobScope,
    revision: i32,
    date_field: &str,
    target: Date,
) -> Result<Option<Timestamp>, StoreError> {
    const MAX_PLAN_ATTEMPTS: i64 = 3;
    let now = crate::postgres::query_scalar::<_, jiff_sqlx::Timestamp>("SELECT now()")
        .fetch_one(&mut *db)
        .await?
        .to_jiff();
    let latest: Option<(i64, String, Option<String>, Option<jiff_sqlx::Timestamp>)> = crate::postgres::query_as(
        "SELECT count(*) OVER(), state, result->>'reason', finished_at FROM game_job
         WHERE account_id=$1 AND role_id=$2 AND kind='schedule' AND grant_revision=$3 AND payload->>($4::text)=$5
         ORDER BY created_at DESC, job_id DESC LIMIT 1",
    )
    .bind(&scope.account_id).bind(scope.role_id).bind(revision).bind(date_field).bind(target.to_string())
    .fetch_optional(&mut *db).await?;
    let attempt = match latest {
        None => 1,
        Some((_, state, _, _)) if matches!(state.as_str(), "queued" | "leased") => {
            return Ok(Some(now + SignedDuration::from_secs(45)));
        }
        Some((count, state, Some(reason), Some(finished)))
            if state == "failed"
                && count < MAX_PLAN_ATTEMPTS
                && matches!(
                    reason.as_str(),
                    "invalid_model_reply" | "model_rejected" | "job_expired" | "attempt_limit"
                ) =>
        {
            let eligible = finished.to_jiff() + SignedDuration::from_secs(30 * count);
            if now < eligible {
                return Ok(Some(eligible));
            }
            count + 1
        }
        _ => return Ok(None),
    };
    let request = super::background::occurrence_id(
        scope,
        &format!("plan:{date_field}:{target}:{attempt}"),
        revision,
    );
    store::enqueue(
        db,
        scope,
        "schedule",
        request,
        &json!({(date_field):target}),
    )
    .await?;
    Ok(Some(now + SignedDuration::from_secs(45)))
}

pub fn payload_date(payload: &Value, key: &str) -> Option<Date> {
    Date::strptime("%Y-%m-%d", payload[key].as_str()?).ok()
}

pub async fn prepare(
    db: &mut PgConnection,
    job: &Job,
    local: DateTime,
) -> Result<Option<Value>, StoreError> {
    let today = local.date();
    if let Some(first) = payload_date(&job.payload, "month") {
        let current = month(today);
        if first < current
            || first
                > current
                    .checked_add(Span::new().months(1))
                    .ok()
                    .unwrap_or(current)
        {
            return Ok(None);
        }
        let Some(end) = month_end(first) else {
            return Ok(None);
        };
        let previous = match first.checked_sub(Span::new().months(1)).ok() {
            Some(previous) => calendar(&mut *db, &job.scope, previous).await?,
            None => None,
        };
        return Ok(Some(json!({
            "window_start": first.max(today), "window_end":end,
            "previous_calendar":previous,
        })));
    }
    let Some(day) = payload_date(&job.payload, "local_day") else {
        return Ok(None);
    };
    if day < today || day > today.tomorrow().ok().unwrap_or(today) {
        return Ok(None);
    }
    let Some(calendar) = calendar(&mut *db, &job.scope, month(day)).await? else {
        return Ok(None);
    };
    let entries: Vec<_> = Shared.entries_on(calendar.as_array().map_or(&[], Vec::as_slice), day)
        .collect();
    Ok(Some(json!({
        "day":day, "remaining_from":if day == today { local.strftime("%H:%M").to_string() } else { "00:00".to_owned() },
        "monthly_entries": entries,
    })))
}

pub fn visible_on(today: Date, requested_month: Date, requested_day: Date) -> bool {
    requested_month <= month(today) && requested_day <= today
}

#[cfg(test)]
mod tests {
    use super::{normalize_day, preparation_targets, visible_on};
    use jiff::civil::Date;
    use jiff::civil::Time;
    use serde_json::json;

    #[test]
    fn unrecognized_activity_is_not_published_as_an_unexecutable_plan() {
        let invalid = json!([{"start":"21:15","end":"21:45","activity":"折纸","activity_type":"interest","interruptibility":"free"}]);
        assert!(normalize_day(&invalid).is_none());
        let mut valid = invalid;
        valid[0]["activity_type"] = json!("personal");
        let blocks = normalize_day(&valid).unwrap();
        assert_eq!(blocks[0]["activity_type"], "unknown");
        assert_eq!(blocks[1]["activity_type"], "personal");
    }

    #[test]
    fn december_targets_are_queued_in_local_time_without_early_publication() {
        let dec = Date::new(2026, 12, 31).unwrap();
        let jan = Date::new(2027, 1, 1).unwrap();
        let evening = Time::constant(21, 0, 0, 0);
        let (months, days) = preparation_targets(dec.at(20, 59, 59, 0), evening);
        assert_eq!(months, [dec.first_of_month(), jan]);
        assert_eq!(days, [dec]);
        let (_, days) = preparation_targets(dec.to_datetime(evening), evening);
        assert_eq!(days, [dec, jan]);
        assert!(!visible_on(dec, jan, dec));
        assert!(!visible_on(dec, dec.first_of_month(), jan));
        assert!(visible_on(jan, jan, jan));
    }
}

#[cfg(test)]
mod day_input_tests;
