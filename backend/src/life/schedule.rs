use jiff::civil::Date;
use jiff::civil::Time;
use jiff::tz::TimeZone;
use jiff::Span;
use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use t2_rules::{calendar::CalendarSource::Local, schedule::current_slot};

use crate::{DomainResult, T2Error};

pub(super) struct ScheduleScope {
    pub(super) chapter: i64,
    pub(super) lineage: Option<String>,
    pub(super) zone: TimeZone,
}

pub(super) fn scope(db: &Connection, owner: &str, role: i64) -> DomainResult<ScheduleScope> {
    read_scope(db, owner, role, false).map(|(scope, _)| scope)
}

pub(super) fn read_scope(
    db: &Connection,
    owner: &str,
    role: i64,
    include_archived: bool,
) -> DomainResult<(ScheduleScope, bool)> {
    let (chapter, lineage, role_zone, account_zone, archived): (
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        bool,
    ) = db
        .query_row(
            "SELECT c.id,c.lineage_id,cfg.role_timezone_name,u.timezone_name,r.archived_at IS NOT NULL FROM chat_chapter c
             JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
             LEFT JOIN role_config cfg ON cfg.owner_user_id=r.owner_user_id AND cfg.role_id=r.role_id
             LEFT JOIN user u ON u.user_id=c.user_id
             WHERE c.user_id=?1 AND c.role_id=?2 AND c.status='active' AND c.active_marker='active'
             AND (?3 OR r.archived_at IS NULL)",
            params![owner, role, include_archived],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?
        .ok_or(T2Error::LocalRoleConflict)?;
    let zone = role_zone
        .and_then(|name| TimeZone::get(&name).ok())
        .or_else(|| account_zone.and_then(|name| TimeZone::get(&name).ok()))
        .unwrap_or(jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区"));
    Ok((
        ScheduleScope {
            chapter,
            lineage,
            zone,
        },
        archived,
    ))
}

pub(super) fn sqlite_json(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<Value> {
    let text: String = row.get(column)?;
    serde_json::from_str(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

pub(super) fn schedule(
    db: &Connection,
    owner: &str,
    role: i64,
    scope: &ScheduleScope,
    day: Date,
    now: Timestamp,
) -> DomainResult<Option<Value>> {
    let local = now.to_zoned(scope.zone.clone());
    let day_key = day.to_string();
    Ok(db.query_row(
        "SELECT status,generation_version,attempt_count,next_retry_at,failure_class,failure_reason,
          error_code,provider,model,prompt_version,source,generated_at,blocks_json
         FROM role_daily_schedule WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3
           AND timeline_id=?4 AND schedule_date=?5 AND timezone_name=?6 AND invalidated_at IS NULL
         ORDER BY (status='ready' AND source='generated') DESC,generation_version DESC,id DESC LIMIT 1",
        params![owner, role, scope.lineage, scope.chapter, day_key, scope.zone.iana_name()],
        |r| {
            let status: String = r.get(0)?;
            let blocks_value = sqlite_json(r, 12)?;
            let source = r.get::<_,String>(10)?;
            let blocks = if status == "ready" && source == "generated" {
                blocks_value.as_array().cloned().unwrap_or_default()
            } else { Vec::new() };
            let index = (day == local.date() && status == "ready")
                .then(|| current_slot(&blocks, local.time())).flatten();
            Ok(json!({
                "role_id":role,"schedule_date":day_key,"timezone_name":scope.zone.iana_name(),"status":status,
                "generation_version":r.get::<_,i64>(1)?,"attempt_count":r.get::<_,i64>(2)?,
                "next_retry_at":r.get::<_,Option<f64>>(3)?,"failure_class":r.get::<_,Option<String>>(4)?,
                "failure_reason":r.get::<_,Option<String>>(5)?,"error_code":r.get::<_,Option<String>>(6)?,
                "provenance":{"provider":r.get::<_,Option<String>>(7)?,"model":r.get::<_,Option<String>>(8)?,
                    "prompt_version":r.get::<_,String>(9)?},
                "source":source,"generated_at":r.get::<_,Option<f64>>(11)?,
                "current_index":index,"current":index.map(|i| &blocks[i]),"blocks":blocks,
            }))
        },
    ).optional()?)
}

pub fn today_schedule(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
) -> DomainResult<Value> {
    let scope = scope(db, owner, role)?;
    let day = now.to_zoned(scope.zone.clone()).date();
    schedule_for_date(db, owner, role, &scope, day, now)
}

fn schedule_for_date(
    db: &Connection,
    owner: &str,
    role: i64,
    scope: &ScheduleScope,
    day: Date,
    now: Timestamp,
) -> DomainResult<Value> {
    Ok(schedule(db, owner, role, scope, day, now)?.unwrap_or_else(|| json!({
        "role_id":role,"schedule_date":day.to_string(),"timezone_name":scope.zone.iana_name(),"status":"unavailable",
        "generation_version":0,"attempt_count":0,"next_retry_at":null,"failure_class":null,"failure_reason":null,
        "error_code":null,"provenance":{"provider":null,"model":null,"prompt_version":""},
        "source":"missing","generated_at":null,"current_index":null,"current":null,"blocks":[],
    })))
}

/// Read the local facts backing the chat activity sheet without generating work.
pub fn companion_snapshot(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let local = now.to_zoned(active.zone.clone());
    let day = local.date();
    let schedule = schedule(db, owner, role, &active, day, now)?.unwrap_or_default();
    let block = &schedule["current"];
    let presence = if block["activity_type"] == "sleep" {
        "quiet"
    } else {
        match block["interruptibility"].as_str() {
            Some("free") => "available",
            Some("blocked" | "delayed") => "occupied",
            _ => "away",
        }
    };
    let activity = block["activity"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let until = activity.and_then(|_| {
        let end = block["end"].as_str()?;
        let target = if end == "24:00" {
            day.tomorrow().ok()?.at(0, 0, 0, 0)
        } else {
            day.to_datetime(Time::strptime("%H:%M", end).ok()?)
        };
        t2_rules::time::first_local_instant(&active.zone, target)
            .map(|time| time.strftime("%FT%T%.f%:z").to_string())
    });
    let relationship = db
        .query_row(
            "SELECT stage,id FROM bond WHERE user_id=?1 AND character_id=?2 AND lineage_id IS ?3
         ORDER BY id DESC LIMIT 1",
            params![owner, role, active.lineage],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()?;
    let mut provenance = Vec::new();
    if let Some((_, id)) = &relationship {
        provenance.push(json!({"field":"relationship_stage","source_type":"bond","source_id":id}));
    }
    Ok(json!({
        "role_id":role,"role_local_time":local.strftime("%FT%T%:z").to_string().replace("+00:00", "Z"),
        "presence_state":presence,"current_activity":activity.map(|text|text.chars().take(120).collect::<String>()),
        "current_activity_until":until,"current_concern":null,"latest_episode_summary":null,
        "next_life_anchor":null,"relationship_stage":relationship.as_ref().map_or("stranger", |(stage, _)|stage.as_str()),
        "freshness":{"status":"unknown","as_of":null,"age_seconds":null},"provenance":provenance,
        "life_activity":super::life_activity(db,owner,role)?,
        "life_planning_budget_paused":super::activity::planning_budget_paused(db,owner,role,now)?,
    }))
}

pub(super) fn entries(
    db: &Connection,
    owner: &str,
    role: i64,
    scope: &ScheduleScope,
    start: Date,
    end: Date,
    now: Timestamp,
) -> DomainResult<Vec<Value>> {
    let local = now.to_zoned(scope.zone.clone());
    let today = local.date().to_string();
    let time = local.strftime("%H:%M").to_string();
    let mut statement = db.prepare(
        "SELECT id,entry_key,entry_kind,title,start_date,end_date,start_time,end_time,activity_type,
          constraint_level,status,weekdays_json,details_json
         FROM role_calendar_entry WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3 AND timeline_id=?4
           AND start_date<=?6 AND end_date>=?5 AND timezone_name=?7 AND invalidated_at IS NULL
           AND visibility='shared' AND status<>'cancelled'
         ORDER BY start_date,start_time,id"
    )?;
    let rows = statement
        .query_map(
            params![
                owner,
                role,
                scope.lineage,
                scope.chapter,
                start.to_string(),
                end.to_string(),
                scope.zone.iana_name()
            ],
            |r| {
                let id: i64 = r.get(0)?;
                let entry_key: String = r.get(1)?;
                let details = sqlite_json(r, 12)?;
                let end_date: String = r.get(5)?;
                let end_time: Option<String> = r.get(7)?;
                let kind: String = r.get(2)?;
                let elapsed = end_date < today
                    || (end_date == today && end_time.as_ref().is_some_and(|end| end <= &time));
                let status: String = r.get(10)?;
                let status = if elapsed && kind == "calendar_event" {
                    "completed"
                } else if !elapsed && status == "completed" {
                    "confirmed"
                } else {
                    &status
                };
                Ok(json!({
                    "id":id,"entry_key":entry_key,"calendar_ref":format!("calendar:{id}"),
                    "entry_kind":kind,"title":r.get::<_,String>(3)?,
                    "start_date":r.get::<_,String>(4)?,"end_date":end_date,
                    "start_time":r.get::<_,Option<String>>(6)?,"end_time":end_time,
                    "activity_type":r.get::<_,String>(8)?,"constraint_level":r.get::<_,String>(9)?,
                    "status":status,"weekdays":sqlite_json(r,11)?,
                    "note":details["note"].as_str().unwrap_or(""),
                }))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn calendar_day(
    db: &Connection,
    owner: &str,
    role: i64,
    day: Date,
    now: Timestamp,
) -> DomainResult<Value> {
    let scope = scope(db, owner, role)?;
    let today = now.to_zoned(scope.zone.clone()).date();
    let entries = if (day.year(), day.month()) <= (today.year(), today.month()) {
        entries(db, owner, role, &scope, day, day, now)?
    } else {
        Vec::new()
    };
    let daily = if day <= today {
        schedule(db, owner, role, &scope, day, now)?
    } else {
        None
    };
    Ok(json!({
        "role_id":role,"date":day.to_string(),"timezone_name":scope.zone.iana_name(),
        "entries":Local.entries_on(&entries, day).collect::<Vec<_>>(),"schedule":daily,
    }))
}

pub fn calendar_month(
    db: &Connection,
    owner: &str,
    role: i64,
    month: Date,
    now: Timestamp,
) -> DomainResult<Value> {
    let scope = scope(db, owner, role)?;
    let today = now.to_zoned(scope.zone.clone()).date();
    let start = month.first_of_month();
    if start > today {
        return Ok(
            json!({ "role_id":role, "month":start.strftime("%Y-%m").to_string(),
            "today":today.to_string(), "timezone_name":scope.zone.iana_name(), "status":"missing",
            "generation_version":0, "current_phase":null, "days":[] }),
        );
    }
    let end = start
        .checked_add(Span::new().months(1))
        .ok()
        .and_then(|day| day.yesterday().ok())
        .ok_or_else(|| T2Error::Validation("invalid calendar month".into()))?;
    let entries = entries(db, owner, role, &scope, start, end, now)?;
    let days = Local.month_days(&entries, start);
    let (status, generation): (String, i64) = db.query_row(
        "SELECT status,generation_version FROM role_calendar_plan_run WHERE user_id=?1 AND role_id=?2
           AND lineage_id IS ?3 AND timeline_id=?4 AND window_start<=?6 AND window_end>=?5
           AND timezone_name=?7 AND invalidated_at IS NULL
         ORDER BY generation_version DESC,id DESC LIMIT 1",
        params![owner, role, scope.lineage, scope.chapter, start.to_string(), end.to_string(), scope.zone.iana_name()],
        |r| Ok((r.get(0)?,r.get(1)?)),
    ).optional()?.unwrap_or_else(|| ("missing".into(),0));
    let status = if status == "failed" {
        "unavailable"
    } else {
        &status
    };
    let current_phase = Local.entries_on(&entries, today)
        .find(|item| item["entry_kind"] == "life_phase");
    Ok(
        json!({"role_id":role,"month":start.strftime("%Y-%m").to_string(),"today":today.to_string(),
       "timezone_name":scope.zone.iana_name(),"status":status,"generation_version":generation,
       "current_phase":current_phase,"days":days}),
    )
}

#[cfg(test)]
mod tests;

mod generation;
#[cfg(test)]
use generation::respects_calendar;
pub use generation::{
    enqueue_published_schedules, ensure_today_schedule, normalize_schedule_blocks,
    schedule_job_input, settle_schedule_job, settle_schedule_unknown, SCHEDULE_ACTIVITY_TYPES,
    SCHEDULE_LANE,
};
