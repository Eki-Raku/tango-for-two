use super::*;
use sha2::{Digest, Sha256};

pub(in crate::life) const LIFE_PLAN_LANE: &str = "life-plan";

fn plan_fingerprint(input: &Value) -> String {
    format!("{:x}", Sha256::digest(input.to_string()))
}

fn life_plan_context(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let day = now.to_zoned(active.zone.clone()).date();
    let start = t2_rules::time::local_day_start(&active.zone, day)
        .ok_or(T2Error::LocalRoleConflict)?
        .timestamp();
    let entries = crate::life::schedule::entries(db, owner, role, &active, day, day, start)?;
    let schedule = crate::life::today_schedule(db, owner, role, now)?;
    Ok(json!({"calendar":entries,"schedule":schedule["blocks"]}))
}

fn planning_input(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
) -> DomainResult<Option<Value>> {
    let active = scope(db, owner, role)?;
    let state = binding(db, owner, role)?;
    let local = now.to_zoned(active.zone.clone());
    let day = local.date().to_string();
    let (name, occupied): (String, bool) = db.query_row(
        "SELECT r.role_name,EXISTS(SELECT 1 FROM role_life_activity a
         WHERE a.user_id=r.owner_user_id AND a.role_id=r.role_id AND a.timeline_id=?3 AND a.lineage_id IS ?4
           AND a.status='active' AND a.invalidated_at IS NULL)
         FROM role_character r WHERE r.owner_user_id=?1 AND r.role_id=?2 AND r.archived_at IS NULL",
        params![owner, role, active.chapter, active.lineage],
        |r| Ok((r.get(0)?,r.get(1)?)),
    )?;
    if occupied {
        return Ok(None);
    }
    let context = life_plan_context(db, owner, role, now)?;
    let planning_context = format!("{:x}", Sha256::digest(context.to_string()));
    let interest = interest_preference(db, owner, role, active.lineage.as_deref().unwrap_or(""))?;
    Ok(Some(json!({
        "role_id":role,"name":name,"chapter":state.chapter,"lineage":state.lineage,
        "epoch":state.role_epoch,"boundary":state.boundary,"date":day,"timezone":active.zone.iana_name(),
        "interest_enabled":interest["enabled"],"interest_revision":interest["revision"],
        "planning_context":planning_context,
    })))
}

pub fn life_intensity_status(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let lineage = active.lineage.as_deref().unwrap_or("");
    let local = now.to_zoned(active.zone.clone());
    let day = local.date();
    let intensity: Option<String> = db.query_row(
        "SELECT json_extract(value,'$.intensity') FROM system_settings WHERE owner_user_id=?1 AND key=?2
         AND is_encrypted=0 AND json_valid(value)",params![owner,format!("life-intensity:{role}:{lineage}")],
         |r|r.get(0),
    ).optional()?.flatten();
    let (mode, limit) = match intensity.as_deref() {
        Some("standard") => ("standard", 8),
        Some("rich") => ("rich", 12),
        _ => ("basic", 2),
    };
    let (used, latest): (i64, Option<f64>) = db.query_row(
        "SELECT count(*),max(generated_at) FROM role_life_generation
         WHERE user_id=?1 AND role_id=?2 AND local_date=?3",
        params![owner, role, day],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let midnight = t2_rules::time::next_local_day_start(&active.zone, day)
        .map(|time| time.as_second() as f64);
    let (reason, next) = if used >= limit {
        ("daily_generation_limit", midnight)
    } else if let Some(until) = latest
        .map(|value| value + 7200.0)
        .filter(|until| mode == "standard" && used >= 2 && *until > timestamp(now))
    {
        (
            "generation_interval",
            Some(midnight.map_or(until, |edge| edge.min(until))),
        )
    } else {
        ("waiting", None)
    };
    Ok(
        json!({"intensity":mode,"lineage_id":active.lineage,"used":used,"limit":limit,
        "local_date":day.to_string(),"reason":reason,"next_eligible_at":next,
        "timezone_name":active.zone.iana_name(),"last_outcome":null}),
    )
}

pub fn save_life_intensity(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    payload: &Value,
    now: Timestamp,
) -> DomainResult<Value> {
    let active = scope(tx, owner, role)?;
    let lineage = active
        .lineage
        .as_deref()
        .filter(|id| payload["lineage_id"].as_str() == Some(*id))
        .ok_or(T2Error::LocalRoleConflict)?;
    let intensity = payload["intensity"]
        .as_str()
        .filter(|value| matches!(*value, "basic" | "standard" | "rich"))
        .ok_or_else(|| T2Error::Validation("invalid life intensity".into()))?;
    crate::life::write_preference(
        tx, owner, &format!("life-intensity:{role}:{lineage}"), &json!({"intensity":intensity}),
    )?;
    life_intensity_status(tx, owner, role, now)
}

// Rebuild the saved fingerprint to show a paused plan only for its original
// date, role and context. This reads existing work without dispatching it.
pub(in crate::life) fn planning_budget_paused(
    db: &Connection,
    owner: &str,
    role: i64,
    now: Timestamp,
) -> DomainResult<bool> {
    let Some(input) = planning_input(db, owner, role, now)? else {
        return Ok(false);
    };
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_runtime_job WHERE owner_user_id=?1
         AND lane=?2 AND completed=0 AND json_type(payload,'$.budget_retry')='integer'
         AND json_extract(payload,'$.dedup_fingerprint')=?3)",
        params![owner, LIFE_PLAN_LANE, plan_fingerprint(&input)],
        |row| row.get(0),
    )?)
}
