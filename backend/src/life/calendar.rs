use crate::runtime::clock::ClockSample;
use jiff::civil::Date;
use jiff::Span;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use t2_rules::planning::{preparation_targets, DEFAULT_DRAFT_TIME};

use super::schedule::{entries, scope};
use crate::{runtime::lease, DomainResult, T2Error};

pub const CALENDAR_LANE: &str = "monthly-calendar";

pub fn enqueue_due_calendars(
    tx: &Transaction<'_>,
    owner: &str,
    clock: ClockSample,
) -> DomainResult<()> {
    for role in super::active_life_roles(tx, owner)? {
        let active = scope(tx, owner, role)?;
        let local = clock.business.to_zoned(active.zone.clone()).datetime();
        let (months, _) = preparation_targets(local, DEFAULT_DRAFT_TIME);
        for month in months {
            enqueue_month_calendar(tx, owner, role, month, clock)?;
        }
    }
    Ok(())
}

pub fn ensure_current_month_calendar(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    month: Date,
    clock: ClockSample,
) -> DomainResult<Value> {
    let active = scope(tx, owner, role)?;
    let today = clock.business.to_zoned(active.zone.clone()).date();
    if today.first_of_month() != month {
        return Err(T2Error::Validation("只能补齐角色当前月份的月历".into()));
    }
    enqueue_month_calendar(tx, owner, role, month, clock)?;
    super::schedule::calendar_month(tx, owner, role, month, clock.business)
}

pub fn enqueue_month_calendar(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    month: Date,
    clock: ClockSample,
) -> DomainResult<()> {
    let active = scope(tx, owner, role)?;
    let today = clock.business.to_zoned(active.zone.clone()).date();
    let start = month.first_of_month();
    let end = start
        .checked_add(Span::new().months(1))
        .ok()
        .and_then(|day| day.yesterday().ok())
        .ok_or(T2Error::LocalRoleConflict)?;
    // Viewing historical months must not create retroactive plans.
    if end < today {
        return Ok(());
    }
    let epoch = role_epoch(tx, owner, role)?;
    let at = clock.real.as_millisecond() as f64 / 1000.0;
    let retry: Option<(i64, i64)> = tx.query_row(
        "UPDATE role_calendar_plan_run SET status='pending',next_retry_at=NULL,failure_reason=NULL,
            diagnostic_json=json_remove(coalesce(diagnostic_json,'{}'),'$.request_input'),updated_at=CURRENT_TIMESTAMP
         WHERE id=(SELECT id FROM role_calendar_plan_run WHERE user_id=?1 AND role_id=?2
           AND lineage_id IS ?3 AND timeline_id=?4 AND window_start=?5 AND window_end=?6
           AND timezone_name=?7 AND input_fingerprint=?8 AND invalidated_at IS NULL
           AND status='failed' AND attempt_count<3 AND next_retry_at<=?9
           ORDER BY generation_version DESC LIMIT 1)
         RETURNING id,attempt_count",
        params![owner,role,active.lineage,active.chapter,start.to_string(),end.to_string(),active.zone.iana_name(),epoch.to_string(),at],
        |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?;
    let row = if retry.is_some() {
        retry
    } else {
        tx.query_row(
            "INSERT INTO role_calendar_plan_run(user_id,role_id,lineage_id,timeline_id,window_start,
               window_end,generation_version,timezone_name,status,attempt_count,prompt_version,input_fingerprint,
               created_at,updated_at)
             SELECT ?1,?2,?3,?4,?5,?6,coalesce(max(generation_version),0)+1,?7,'pending',0,
               'native-calendar-v1',?8,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
             FROM role_calendar_plan_run WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3
               AND timeline_id=?4 AND window_start=?5
             HAVING NOT EXISTS(SELECT 1 FROM role_calendar_plan_run WHERE user_id=?1 AND role_id=?2
               AND lineage_id IS ?3 AND timeline_id=?4 AND window_start=?5 AND window_end=?6
               AND timezone_name=?7 AND invalidated_at IS NULL AND
               (status='ready' OR (status<>'superseded' AND prompt_version='native-calendar-v1' AND input_fingerprint=?8)))
             RETURNING id,attempt_count",
            params![owner,role,active.lineage,active.chapter,start.to_string(),end.to_string(),active.zone.iana_name(),epoch.to_string()],
            |r| Ok((r.get(0)?,r.get(1)?)),
        ).optional()?
    };
    if let Some((row, attempts)) = row {
        lease::enqueue(
            tx,
            owner,
            lease::Job {
                key: &format!("monthly-calendar:{row}:{attempts}"),
                lane: CALENDAR_LANE,
                payload: &json!({"row":row,"role_id":role,"role_epoch":epoch}),
                due: clock.real,
            },
        )?;
    }
    Ok(())
}

fn role_epoch(db: &Connection, owner: &str, role: i64) -> DomainResult<i64> {
    Ok(db.query_row(
        "SELECT coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?1 AND role_id=?2),0)",
        params![owner, role],
        |row| row.get(0),
    )?)
}

pub fn calendar_job_input(
    db: &Connection,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
) -> DomainResult<Value> {
    claim.verify(db, owner, clock.real)?;
    let role = claim.payload["role_id"]
        .as_i64()
        .ok_or(T2Error::LocalRoleConflict)?;
    let row = claim.payload["row"]
        .as_i64()
        .ok_or(T2Error::LocalRoleConflict)?;
    let active = scope(db, owner, role)?;
    if claim.payload["role_epoch"].as_i64() != Some(role_epoch(db, owner, role)?) {
        return Err(T2Error::LocalRoleConflict);
    }
    let (start, end, profile): (String, String, Value) = db.query_row(
        "SELECT p.window_start,p.window_end,json_object('role_name',r.role_name,
           'background',substr(c.role_background,1,1600),'world_setting',substr(c.world_setting,1,1200),
           'personality',substr(c.speech_pattern,1,800))
         FROM role_calendar_plan_run p JOIN role_character r ON r.owner_user_id=p.user_id AND r.role_id=p.role_id
         LEFT JOIN role_config c ON c.owner_user_id=r.owner_user_id AND c.role_id=r.role_id
         WHERE p.id=?1 AND p.user_id=?2 AND p.role_id=?3 AND p.lineage_id IS ?4 AND p.timeline_id=?5
           AND p.timezone_name=?6 AND p.status='pending' AND p.invalidated_at IS NULL",
        params![row,owner,role,active.lineage,active.chapter,active.zone.iana_name()],
        |r| Ok((r.get(0)?,r.get(1)?,super::schedule::sqlite_json(r,2)?)),
    ).optional()?.ok_or(T2Error::LocalRoleConflict)?;
    let parse = |s: &str| Date::strptime("%Y-%m-%d", s).map_err(|_| T2Error::LocalRoleConflict);
    let start = parse(&start)?;
    let end = parse(&end)?;
    let today = clock.business.to_zoned(active.zone.clone()).date();
    if end < today {
        return Err(T2Error::LocalRoleConflict);
    }
    let confirmed = entries(db, owner, role, &active, start, end, clock.business)?
        .into_iter()
        .filter(|entry| matches!(entry["status"].as_str(), Some("confirmed" | "completed")))
        .collect::<Vec<_>>();
    Ok(
        json!({"role":profile,"window_start":start.max(today).to_string(),"window_end":end.to_string(),
        "timezone_name":active.zone.iana_name(),"existing_confirmed_entries":confirmed}),
    )
}

pub use t2_rules::calendar::normalize_month_calendar;
use t2_rules::calendar::valid_local_entries;

fn input_digest(input: &Value) -> String {
    format!("{:x}", Sha256::digest(input.to_string()))
}

/// Freeze the digest before registering the request, so a recovered request
/// can only publish against the same calendar context.
pub fn bind_calendar_request(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
    input: &Value,
) -> DomainResult<()> {
    if calendar_job_input(tx, owner, claim, clock)? != *input {
        return Err(T2Error::LocalRoleConflict);
    }
    let changed = tx.execute(
        "UPDATE role_calendar_plan_run SET diagnostic_json=json_set(coalesce(diagnostic_json,'{}'),'$.request_input',?3)
         WHERE user_id=?1 AND id=?2 AND status='pending'
         AND (json_extract(diagnostic_json,'$.request_input') IS NULL
              OR json_extract(diagnostic_json,'$.request_input')=?3)",
        params![owner,claim.payload["row"].as_i64(),input_digest(input)],
    )?;
    if changed != 1 {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(())
}

pub fn settle_calendar_job(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
    response: Option<&Value>,
) -> DomainResult<()> {
    settle_calendar(tx, owner, claim, clock, response, false)
}

pub fn settle_calendar_unknown(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
) -> DomainResult<()> {
    settle_calendar(tx, owner, claim, clock, None, true)
}

fn settle_calendar(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
    response: Option<&Value>,
    unknown: bool,
) -> DomainResult<()> {
    let row = claim.payload["row"]
        .as_i64()
        .ok_or(T2Error::LocalRoleConflict)?;
    let input = match calendar_job_input(tx, owner, claim, clock) {
        Ok(input) => {
            let digest: Option<String> = tx.query_row(
                "SELECT json_extract(diagnostic_json,'$.request_input') FROM role_calendar_plan_run
                 WHERE user_id=?1 AND id=?2",
                params![owner, row],
                |r| r.get(0),
            )?;
            ((digest.is_none() && response.is_none())
                || digest.as_deref() == Some(&input_digest(&input)))
            .then_some(input)
        }
        Err(T2Error::LocalRoleConflict) => None,
        Err(error) => return Err(error),
    };
    let entries = input
        .as_ref()
        .zip(response)
        .and_then(|(input, response)| valid_local_entries(response, input));
    let (status, reason) = match (&input, &entries) {
        (_, Some(_)) => ("ready", None),
        (None, _) => ("superseded", Some("scope_changed")),
        _ if unknown => ("failed", Some("receipt_unknown")),
        _ => ("failed", Some("invalid_or_missing_result")),
    };
    claim.complete(tx, owner, clock.real, |tx| {
        let generated = entries.as_ref().map(|_| clock.real.as_millisecond() as f64 / 1000.0);
        if let Some(entries) = entries {
            for entry in entries {
                tx.execute(
                    "INSERT INTO role_calendar_entry(user_id,role_id,lineage_id,timeline_id,plan_run_id,
                     entry_key,entry_kind,title,start_date,end_date,start_time,end_time,weekdays_json,
                     timezone_name,activity_type,constraint_level,status,visibility,source_type,details_json,
                     generated_at,created_at,updated_at)
                     SELECT user_id,role_id,lineage_id,timeline_id,id,?3,?4,?5,?6,?7,?8,?9,?10,
                        timezone_name,?11,?12,?13,'shared','planner',?14,?15,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
                     FROM role_calendar_plan_run p WHERE p.user_id=?1 AND p.id=?2
                       AND NOT EXISTS(SELECT 1 FROM role_calendar_entry e WHERE e.user_id=p.user_id
                         AND e.role_id=p.role_id AND e.lineage_id IS p.lineage_id AND e.timeline_id=p.timeline_id
                         AND (e.entry_key=?3 OR (e.invalidated_at IS NULL AND e.status IN ('confirmed','completed')
                            AND e.entry_kind=?4 AND e.title=?5 AND e.start_date<=?7 AND e.end_date>=?6)))",
                    params![owner,row,entry.entry_key,entry.entry_kind,entry.title,entry.start_date,
                        entry.end_date,entry.start_time,entry.end_time,json!(entry.weekdays).to_string(),
                        entry.activity_type,entry.constraint_level,entry.status,json!(entry.details).to_string(),generated],
                )?;
            }
        }
        tx.execute(
            "UPDATE role_calendar_plan_run SET status=?3,attempt_count=attempt_count+1,generated_at=?4,
             failure_reason=?5,next_retry_at=CASE WHEN ?6 AND attempt_count<2 THEN ?7+300*(attempt_count+1) END,
             updated_at=CURRENT_TIMESTAMP WHERE user_id=?1 AND id=?2
             AND status='pending' AND invalidated_at IS NULL",
            params![owner,row,status,generated,reason,status == "failed" && !unknown,clock.real.as_second()],
        )?;
        Ok(())
    })
}
