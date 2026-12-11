use super::*;
use crate::runtime::clock::ClockSample;
use t2_rules::planning::{preparation_targets, DEFAULT_DRAFT_TIME};

pub const SCHEDULE_LANE: &str = "daily-schedule";
pub use t2_rules::schedule::SCHEDULE_ACTIVITY_TYPES;

pub fn normalize_schedule_blocks(input: &Value) -> DomainResult<Vec<Value>> {
    t2_rules::schedule::normalize_schedule_blocks(input)
        .map_err(|_| T2Error::Validation("invalid generated schedule blocks".into()))
}

/// Prepare due schedules from a published calendar without waiting for a page read.
pub fn enqueue_published_schedules(
    tx: &Transaction<'_>,
    owner: &str,
    clock: ClockSample,
) -> DomainResult<()> {
    let mut query = tx.prepare(
        "SELECT DISTINCT c.role_id FROM chat_chapter c
         JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
         JOIN role_calendar_plan_run p ON p.user_id=c.user_id AND p.role_id=c.role_id
           AND p.timeline_id=c.id AND p.lineage_id IS c.lineage_id
         WHERE c.user_id=?1 AND c.status='active' AND c.active_marker='active'
           AND r.archived_at IS NULL AND p.status='ready'
           AND p.generated_at IS NOT NULL AND p.invalidated_at IS NULL",
    )?;
    let roles = query
        .query_map([owner], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for role in roles {
        let active = scope(tx, owner, role)?;
        let local = clock.business.to_zoned(active.zone.clone()).datetime();
        let (_, days) = preparation_targets(local, DEFAULT_DRAFT_TIME);
        for date in days {
            let schedule = enqueue_schedule(tx, owner, role, &active, date, clock)?;
            if date == local.date()
                && schedule["status"] == "ready"
                && schedule["source"] == "generated"
            {
                crate::life::event_plan::enqueue_event_plan(tx, owner, role, clock)?;
            }
        }
    }
    Ok(())
}

/// Queue today's work only after its monthly calendar has been published.
pub fn ensure_today_schedule(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    clock: ClockSample,
) -> DomainResult<Value> {
    let active = scope(tx, owner, role)?;
    let date = clock.business.to_zoned(active.zone.clone()).date();
    enqueue_schedule(tx, owner, role, &active, date, clock)
}

fn enqueue_schedule(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    active: &ScheduleScope,
    date: Date,
    clock: ClockSample,
) -> DomainResult<Value> {
    let day = date.to_string();
    let month = date.strftime("%Y-%m-01").to_string();
    let existing = schedule_for_date(tx, owner, role, active, date, clock.business)?;
    let at = clock.real.as_millisecond() as f64 / 1000.0;
    let retry = existing["status"] == "unavailable"
        && existing["next_retry_at"]
            .as_f64()
            .is_some_and(|retry_at| retry_at <= at);
    if !retry && existing["generation_version"] != 0 && existing["status"] != "superseded" {
        return Ok(existing);
    }
    let calendar: Option<i64> = tx
        .query_row(
            "SELECT id FROM role_calendar_plan_run WHERE user_id=?1 AND role_id=?2
         AND lineage_id IS ?3 AND timeline_id=?4 AND timezone_name=?5
         AND window_start=?6 AND window_end>=?7 AND status='ready'
         AND generated_at IS NOT NULL AND invalidated_at IS NULL
         ORDER BY generation_version DESC,id DESC LIMIT 1",
            params![
                owner,
                role,
                active.lineage,
                active.chapter,
                active.zone.iana_name(),
                month,
                day
            ],
            |row| row.get(0),
        )
        .optional()?;
    let Some(calendar) = calendar else {
        return Ok(existing);
    };
    let (row, attempts): (i64, i64) = if retry {
        tx.query_row(
            "UPDATE role_daily_schedule SET status='pending',next_retry_at=NULL,failure_reason=NULL,updated_at=CURRENT_TIMESTAMP
             WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3 AND timeline_id=?4
               AND schedule_date=?5 AND timezone_name=?6 AND generation_version=?7
               AND invalidated_at IS NULL AND status='unavailable' AND attempt_count<3 AND next_retry_at<=?8
             RETURNING id,attempt_count",
            params![owner,role,active.lineage,active.chapter,day,active.zone.iana_name(),existing["generation_version"].as_i64(),at],
            |row| Ok((row.get(0)?,row.get(1)?)),
        )?
    } else {
        tx.query_row(
        "INSERT INTO role_daily_schedule(user_id,role_id,lineage_id,timeline_id,schedule_date,
         generation_version,timezone_name,blocks_json,source,status,attempt_count,prompt_version,created_at,updated_at)
         SELECT ?1,?2,?3,?4,?5,coalesce(max(generation_version),0)+1,?6,'[]','missing','pending',0,
         'native-schedule-v1',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM role_daily_schedule
         WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3 AND timeline_id=?4 AND schedule_date=?5
         RETURNING id,attempt_count",
        params![owner,role,active.lineage,active.chapter,day,active.zone.iana_name()],
        |row| Ok((row.get(0)?,row.get(1)?)),
        )?
    };
    let epoch: i64 = tx.query_row(
        "SELECT coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?1 AND role_id=?2),0)",
        params![owner,role], |row| row.get(0),
    )?;
    crate::runtime::lease::enqueue(
        tx,
        owner,
        crate::runtime::lease::Job {
            key: &format!("daily-schedule:{row}:{attempts}"),
            lane: SCHEDULE_LANE,
            payload: &json!({"row":row,"role_id":role,"calendar":calendar,"role_epoch":epoch}),
            due: clock.real,
        },
    )?;
    schedule_for_date(tx, owner, role, active, date, clock.business)
}

/// Load the exact calendar and role revision captured by the queued work.
pub fn schedule_job_input(
    db: &Connection,
    owner: &str,
    claim: &crate::runtime::lease::Claim,
    clock: ClockSample,
) -> DomainResult<Value> {
    claim.verify(db, owner, clock.real)?;
    let number = |key: &str| {
        claim.payload[key]
            .as_i64()
            .ok_or(T2Error::LocalRoleConflict)
    };
    let (role, row, calendar, epoch) = (
        number("role_id")?,
        number("row")?,
        number("calendar")?,
        number("role_epoch")?,
    );
    let active = scope(db, owner, role)?;
    let local = clock.business.to_zoned(active.zone.clone()).datetime();
    let (name, target): (String, String) = db.query_row(
        "SELECT r.role_name,s.schedule_date FROM role_daily_schedule s
         JOIN role_character r ON r.owner_user_id=s.user_id AND r.role_id=s.role_id
         JOIN role_calendar_plan_run c ON c.id=?7 AND c.user_id=s.user_id AND c.role_id=s.role_id
           AND c.timeline_id=s.timeline_id AND c.lineage_id IS s.lineage_id
           AND c.timezone_name=s.timezone_name AND s.schedule_date BETWEEN c.window_start AND c.window_end
           AND c.status='ready' AND c.generated_at IS NOT NULL AND c.invalidated_at IS NULL
         WHERE s.id=?1 AND s.user_id=?2 AND s.role_id=?3 AND s.timeline_id=?4 AND s.lineage_id IS ?5
           AND s.timezone_name=?6 AND s.invalidated_at IS NULL AND s.status='pending'
           AND coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?2 AND role_id=?3),0)=?8",
        params![row,owner,role,active.chapter,active.lineage,active.zone.iana_name(),calendar,epoch],
        |record|Ok((record.get(0)?,record.get(1)?)),
    ).optional()?.ok_or(T2Error::LocalRoleConflict)?;
    let day = Date::strptime("%Y-%m-%d", &target).map_err(|_| T2Error::LocalRoleConflict)?;
    let (_, due_days) = preparation_targets(local, DEFAULT_DRAFT_TIME);
    if !due_days.contains(&day) {
        return Err(T2Error::LocalRoleConflict);
    }
    let entries = entries(db, owner, role, &active, day, day, clock.business)?;
    let (blocked, allowed) = calendar_constraints(db, owner, role, &active, day)?;
    Ok(
        json!({"name":name,"date":day.to_string(),"timezone":active.zone.iana_name(),"calendar":Local.entries_on(&entries, day).collect::<Vec<_>>(),
               "blocked_activity_types":blocked,"allowed_activity_types":allowed}),
    )
}

fn calendar_constraints(
    db: &Connection,
    owner: &str,
    role: i64,
    scope: &ScheduleScope,
    day: Date,
) -> DomainResult<(
    std::collections::BTreeSet<String>,
    std::collections::BTreeSet<String>,
)> {
    let mut statement = db.prepare(
        "SELECT entry_kind,activity_type,constraint_level,status,details_json
         FROM role_calendar_entry WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3
           AND timeline_id=?4 AND timezone_name=?5 AND ?6 BETWEEN start_date AND end_date
           AND invalidated_at IS NULL AND status<>'cancelled' AND entry_kind IN ('life_phase','calendar_event')",
    )?;
    let rows = statement.query_map(
        params![
            owner,
            role,
            scope.lineage,
            scope.chapter,
            scope.zone.iana_name(),
            day.to_string()
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                sqlite_json(row, 4)?,
            ))
        },
    )?;
    let mut blocked = std::collections::BTreeSet::new();
    let mut allowed = std::collections::BTreeSet::new();
    for row in rows {
        let (kind, activity, level, status, details) = row?;
        let (target, key) = match kind.as_str() {
            "life_phase" if level == "hard" => (&mut blocked, "blocked_activity_types"),
            "calendar_event" => {
                if level == "hard" && status == "confirmed" {
                    allowed.insert(activity);
                }
                (&mut allowed, "allowed_activity_types")
            }
            _ => continue,
        };
        target.extend(
            details[key]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_owned),
        );
    }
    Ok((blocked, allowed))
}

pub(super) fn respects_calendar(blocks: &[Value], input: &Value) -> bool {
    let contains = |key: &str, kind: &Value| {
        input[key]
            .as_array()
            .is_some_and(|items| items.contains(kind))
    };
    !blocks.is_empty()
        && blocks.iter().all(|block| {
            let kind = &block["activity_type"];
            if kind == "unknown" {
                return input["blocked_activity_types"]
                    .as_array()
                    .is_none_or(Vec::is_empty);
            }
            !contains("blocked_activity_types", kind) || contains("allowed_activity_types", kind)
        })
}

pub fn settle_schedule_job(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &crate::runtime::lease::Claim,
    clock: ClockSample,
    result: Option<&[Value]>,
) -> DomainResult<()> {
    settle_schedule(tx, owner, claim, clock, result, false)
}

pub fn settle_schedule_unknown(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &crate::runtime::lease::Claim,
    clock: ClockSample,
) -> DomainResult<()> {
    settle_schedule(tx, owner, claim, clock, None, true)
}

fn settle_schedule(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &crate::runtime::lease::Claim,
    clock: ClockSample,
    result: Option<&[Value]>,
    unknown: bool,
) -> DomainResult<()> {
    let current = match schedule_job_input(tx, owner, claim, clock) {
        Ok(input) => Some(input),
        Err(T2Error::LocalRoleConflict) => None,
        Err(error) => return Err(error),
    };
    let (status, source, reason) = match (&current, result) {
        (None, _) => ("superseded", "missing", Some("scope_changed")),
        (Some(input), Some(blocks)) if respects_calendar(blocks, input) => {
            ("ready", "generated", None)
        }
        (Some(_), Some(_)) => ("unavailable", "missing", Some("calendar_constraints")),
        (Some(_), None) if unknown => ("unavailable", "missing", Some("receipt_unknown")),
        (Some(_), None) => ("unavailable", "missing", Some("generation_failed")),
    };
    claim.complete(tx, owner, clock.real, |tx| {
        tx.execute(
            "UPDATE role_daily_schedule SET status=?3,source=?4,blocks_json=?5,failure_reason=?6,
             generated_at=?7,attempt_count=attempt_count+1,
             next_retry_at=CASE WHEN ?8 AND attempt_count<2 THEN ?9+300*(attempt_count+1) END,
             updated_at=CURRENT_TIMESTAMP
             WHERE user_id=?1 AND id=?2 AND status='pending'",
            params![
                owner,
                claim.payload["row"].as_i64(),
                status,
                source,
                serde_json::to_string(if status == "ready" {
                    result.unwrap_or_default()
                } else {
                    &[]
                })?,
                reason,
                (status == "ready").then(|| clock.real.as_second() as f64),
                status == "unavailable" && !unknown,
                clock.real.as_second()
            ],
        )?;
        if let Some(input) = current.as_ref().filter(|_| status == "ready") {
            let role = claim.payload["role_id"]
                .as_i64()
                .ok_or(T2Error::LocalRoleConflict)?;
            let active = scope(tx, owner, role)?;
            let today = clock.business.to_zoned(active.zone.clone()).date();
            if input["date"] == today.to_string() {
                crate::life::event_plan::enqueue_event_plan(tx, owner, role, clock)?;
            }
        }
        Ok(())
    })
}
