//! Daily event planning depends on an already published local schedule.
use crate::runtime::clock::ClockSample;
use jiff::Timestamp;
use rusqlite::{params, Connection, Transaction};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::schedule::{schedule, scope};
use crate::{
    runtime::lease,
    DomainResult, T2Error,
};

pub const EVENT_PLAN_LANE: &str = "daily-event-plan";
const POST_ACTIVITY_GRACE: jiff::SignedDuration = jiff::SignedDuration::from_mins(45);

fn plan_input(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
    day: Option<jiff::civil::Date>,
) -> DomainResult<Option<Value>> {
    let active = scope(db, owner, role)?;
    let day = day.unwrap_or_else(|| now.to_zoned(active.zone.clone()).date());
    let Some(schedule) = schedule(db, owner, role, &active, day, now)? else {
        return Ok(None);
    };
    if schedule["status"] != "ready" || schedule["source"] != "generated" {
        return Ok(None);
    }
    let epoch: i64 = db.query_row(
        "SELECT coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?1 AND role_id=?2),0)",
        params![owner,role], |r| r.get(0),
    )?;
    let blocks = schedule["blocks"]
        .as_array()
        .ok_or(T2Error::LocalRoleConflict)?;
    let identity = json!({
        "role_id":role,"chapter":active.chapter,"lineage":active.lineage,"role_epoch":epoch,
        "plan_date":schedule["schedule_date"],"timezone_name":active.zone.iana_name(),
        "generation_version":schedule["generation_version"],"blocks":blocks
    });
    let fingerprint = format!("{:x}", Sha256::digest(identity.to_string()));
    let shareable: Vec<_> = blocks
        .iter()
        .filter(|block| {
            matches!(block["interruptibility"].as_str(), Some("free" | "delayed"))
                && !matches!(
                    block["activity_type"].as_str(),
                    None | Some("unknown" | "sleep")
                )
        })
        .collect();
    if shareable.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        json!({"role_id":role,"plan_date":schedule["schedule_date"],
        "timezone_name":active.zone.iana_name(),"schedule_fingerprint":fingerprint,"blocks":shareable}),
    ))
}

pub(super) fn enqueue_event_plan(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    clock: ClockSample,
) -> DomainResult<()> {
    if let Some(input) = plan_input(tx, owner, role, clock.business, None)? {
        lease::enqueue(
            tx,
            owner,
            lease::Job {
                key: &format!(
                    "event-plan:{}",
                    input["schedule_fingerprint"].as_str().unwrap_or_default()
                ),
                lane: EVENT_PLAN_LANE,
                payload: &input,
                due: clock.real,
            },
        )?;
    }
    Ok(())
}

pub fn event_plan_job_input(
    db: &Connection,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
) -> DomainResult<Value> {
    claim.verify(db, owner, clock.real)?;
    let role = claim.payload["role_id"]
        .as_i64()
        .ok_or(T2Error::LocalRoleConflict)?;
    plan_input(db, owner, role, clock.business, None)?
        .filter(|input| *input == claim.payload)
        .ok_or(T2Error::LocalRoleConflict)
}

#[derive(serde::Deserialize)]
struct Candidate {
    block_index: usize,
    title: String,
    summary: String,
}

fn block_time(
    date: jiff::civil::Date,
    zone: &jiff::tz::TimeZone,
    time: &Value,
) -> Option<Timestamp> {
    use jiff::civil::Time;
    let time = time.as_str()?;
    let local = if time == "24:00" {
        date.tomorrow().ok()?.to_datetime(Time::MIN)
    } else {
        date.to_datetime(Time::strptime("%H:%M", time).ok()?)
    };
    t2_rules::time::first_local_instant(zone, local).map(|time| time.timestamp())
}

/// Publish event candidates and close the plan lease in the account transaction.
pub fn settle_event_plan_job(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &lease::Claim,
    clock: ClockSample,
    response: Option<&Value>,
) -> DomainResult<()> {
    let input = match event_plan_job_input(tx, owner, claim, clock) {
        Ok(input) => Some(input),
        Err(T2Error::LocalRoleConflict) => None,
        Err(error) => return Err(error),
    };
    claim.complete(tx, owner, clock.real, |tx| {
        let Some((input, response)) = input.as_ref().zip(response) else {
            return Ok(());
        };
        let Some(candidates) = serde_json::from_value::<Vec<Candidate>>(response["events"].clone()).ok().filter(|items| items.len() <= 3) else {
            return Ok(());
        };
        let role = input["role_id"].as_i64().ok_or(T2Error::LocalRoleConflict)?;
        let active = scope(tx, owner, role)?;
        let date = clock.business.to_zoned(active.zone.clone()).date();
        let fingerprint = input["schedule_fingerprint"].as_str().ok_or(T2Error::LocalRoleConflict)?;
        let mut used = std::collections::HashSet::new();
        for candidate in candidates {
            let block = &input["blocks"][candidate.block_index];
            let (Some(start), Some(end)) = (
                block_time(date, &active.zone, &block["start"]),
                block_time(date, &active.zone, &block["end"]),
            ) else {
                continue;
            };
            let title = candidate.title.trim();
            let summary = candidate.summary.trim();
            if title.is_empty() || title.chars().count() > 120 || summary.is_empty()
                || summary.chars().count() > 260 || end <= start
                || clock.business > end + POST_ACTIVITY_GRACE || !used.insert(candidate.block_index)
            {
                continue;
            }
            tx.execute(
                "INSERT INTO event_pool_event(user_id,role_id,lineage_id,timeline_id,event_type,topic_category,
                 title,summary,plan_date,schedule_block_start,schedule_block_end,schedule_activity,
                 plan_run_id,event_key,schedule_fingerprint,priority,status,scheduled_window_start,
                 scheduled_window_end,not_before_ts,expires_at,source,claim_attempts,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,'schedule_episode','general_life',?5,?6,?7,?8,?9,?10,?11,?12,?13,
                    0,'pending',?14,?15,?14,?16,'generated',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![owner,role,active.lineage,active.chapter,title,summary,date,block["start"].as_str(),
                    block["end"].as_str(),block["activity"].as_str(),claim.key,
                    format!("{}:{}", claim.key, candidate.block_index),fingerprint,start.as_second(),end.as_second(),(end+POST_ACTIVITY_GRACE).as_second()],
            )?;
        }
        Ok(())
    })
}

/// Account-wide feed for native proactive deliveries, independently of reply jobs.
pub fn delivered_contacts_since(
    db: &Connection,
    owner: &str,
    after: i64,
    limit: i64,
) -> DomainResult<Value> {
    let mut rows = db.prepare(
        "SELECT p.id,p.character_id,p.chapter_id,p.lineage_id,h.id,h.message,h.timestamp
         FROM proactive_event p
         JOIN chat_history h ON h.id=p.history_id AND h.user_id=p.user_id AND h.role_id=p.character_id
           AND h.chapter_id=p.chapter_id AND h.proactive_event_id=p.id AND h.role='assistant'
         JOIN chat_chapter c ON c.id=p.chapter_id AND c.user_id=p.user_id AND c.role_id=p.character_id
           AND c.lineage_id IS p.lineage_id AND c.status='active' AND c.active_marker='active'
         JOIN role_character r ON r.owner_user_id=p.user_id AND r.role_id=p.character_id AND r.archived_at IS NULL
         WHERE p.user_id=?1 AND p.id>?2 AND p.status='fired' AND p.invalidated_at IS NULL
           AND h.channel='proactive' AND h.source_type='proactive_contact'
         ORDER BY p.id LIMIT ?3",
    )?;
    let events = rows.query_map(params![owner,after,limit.clamp(1,200)], |r| {
        let id = r.get::<_,i64>(0)?;
        Ok(json!({"event_id":id,"event_type":"proactive_message","data":{
            "proactive_event_id":id,"role_id":r.get::<_,i64>(1)?,"chapter_id":r.get::<_,i64>(2)?,
            "lineage_id":r.get::<_,Option<String>>(3)?,"history_id":r.get::<_,i64>(4)?,
            "message":r.get::<_,String>(5)?,"timestamp":r.get::<_,Option<f64>>(6)?,"source":"proactive_contact"
        }}))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!(events))
}
