use jiff::civil::Time;
use jiff::tz::TimeZone;
use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use super::schedule::scope;
use crate::{DomainResult, T2Error};

fn player_timezone(db: &Connection, owner: &str) -> DomainResult<jiff::tz::TimeZone> {
    let zone: Option<String> = db.query_row(
        "SELECT value FROM system_settings WHERE owner_user_id=?1 AND key='player_timezone' AND is_encrypted=0",
        [owner], |row| row.get(0),
    ).optional()?.flatten();
    Ok(zone
        .and_then(|name| TimeZone::get(&name).ok())
        .unwrap_or(jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区")))
}

pub fn contact_preferences(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let (intimacy, boundary): (bool, i64) = db
        .query_row(
            "SELECT allow_intimate_relationship,relationship_boundary_version FROM bond
         WHERE user_id=?1 AND character_id=?2 AND lineage_id IS ?3 ORDER BY id DESC LIMIT 1",
            params![owner, role, active.lineage],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .unwrap_or_default();
    let preferences = read_preferences(db, owner, role)?;
    Ok(serde_json::json!({
        "role_id":role,
        "enabled":preferences["enabled"].as_bool().unwrap_or(false),
        "frequency":preferences["frequency"].as_str().unwrap_or("standard"),
        "quiet_hours_enabled":preferences["quiet_hours_enabled"].as_bool().unwrap_or(false),
        "quiet_hours_start":preferences["quiet_hours_start"].as_str().unwrap_or("23:00"),
        "quiet_hours_end":preferences["quiet_hours_end"].as_str().unwrap_or("07:30"),
        "push_preview_level":"off",
        "relationship":{"allow_intimate_relationship":intimacy,"lineage_id":active.lineage,"boundary_version":boundary}
    }))
}

fn read_preferences(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    super::read_preference(db, owner, &format!("proactive_role_preferences:{role}"))
}

pub fn save_contact_preferences(
    tx: &rusqlite::Transaction<'_>,
    owner: &str,
    role: i64,
    payload: &Value,
) -> DomainResult<Value> {
    let active = scope(tx, owner, role)?;
    let invalid = || T2Error::Validation("invalid contact preferences".into());
    let time = |key: &str| {
        payload[key]
            .as_str()
            .filter(|value| value.len() == 5 && Time::strptime("%H:%M", value).is_ok())
            .ok_or_else(invalid)
    };
    let enabled = payload["enabled"].as_bool().ok_or_else(invalid)?;
    let quiet = payload["quiet_hours_enabled"]
        .as_bool()
        .ok_or_else(invalid)?;
    let frequency = payload["frequency"]
        .as_str()
        .filter(|value| matches!(*value, "standard" | "balanced" | "low"))
        .ok_or_else(invalid)?;
    let (start, end) = (time("quiet_hours_start")?, time("quiet_hours_end")?);
    if quiet && start == end {
        return Err(invalid());
    }
    if let Some(allow) = payload.get("allow_intimate_relationship") {
        if allow != &Value::Bool(true) {
            return Err(invalid());
        }
        let expected = payload["expected_boundary_version"]
            .as_i64()
            .ok_or_else(invalid)?;
        if payload["expected_lineage_id"].as_str() != active.lineage.as_deref()
            || tx.execute(
                "UPDATE bond SET allow_intimate_relationship=1,
                    relationship_boundary_version=relationship_boundary_version+1,updated_at=CURRENT_TIMESTAMP
                 WHERE user_id=?1 AND character_id=?2 AND lineage_id IS ?3
                  AND relationship_boundary_version=?4 AND allow_intimate_relationship=0",
                params![owner, role, active.lineage, expected],
            )? != 1
        {
            return Err(T2Error::LocalRoleConflict);
        }
    }
    let was_enabled = read_preferences(tx, owner, role)?["enabled"] == true;
    if was_enabled != enabled {
        if let Some(lineage) = active.lineage.as_deref() {
            tx.execute(
                "UPDATE system_settings SET value=json_set(value,'$.since',?3,'$.revision',?4),
                 updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND key=?2
                 AND is_encrypted=0 AND json_valid(value) AND json_type(value)='object'",
                params![
                    owner,
                    format!("sharing:{role}:{lineage}"),
                    Timestamp::now().as_millisecond() as f64 / 1000.0,
                    uuid::Uuid::new_v4().to_string()
                ],
            )?;
        }
    }
    let data = serde_json::json!({"enabled":enabled,"frequency":frequency,"quiet_hours_enabled":quiet,
        "quiet_hours_start":start,"quiet_hours_end":end});
    super::write_preference(tx, owner, &format!("proactive_role_preferences:{role}"), &data)?;
    tx.execute("UPDATE event_pool_event SET policy_not_before=NULL WHERE user_id=?1 AND role_id=?2 AND status='pending' AND policy_not_before IS NOT NULL",
              params![owner,role])?;
    contact_preferences(tx, owner, role)
}

pub(super) fn sharing_preference(
    db: &Connection,
    owner: &str,
    role: i64,
    lineage: Option<&str>,
) -> DomainResult<Value> {
    let Some(lineage) = lineage else {
        return Ok(Value::Null);
    };
    super::read_preference(db, owner, &format!("sharing:{role}:{lineage}"))
}

pub fn sharing_status(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let enabled =
        sharing_preference(db, owner, role, active.lineage.as_deref())?["enabled"] == true;
    let preferences = contact_preferences(db, owner, role)?;
    let proactive = preferences["enabled"] == true;
    Ok(
        serde_json::json!({"enabled":enabled,"lineage_id":active.lineage,
        "effective":enabled && proactive,"frequency":preferences["frequency"],
        "reason":if !enabled { Some("sharing_disabled") } else if !proactive { Some("proactive_disabled") } else { None }}),
    )
}

pub fn save_sharing(
    tx: &rusqlite::Transaction<'_>,
    owner: &str,
    role: i64,
    payload: &Value,
) -> DomainResult<Value> {
    let active = scope(tx, owner, role)?;
    let lineage = active
        .lineage
        .as_deref()
        .filter(|id| payload["lineage_id"].as_str() == Some(*id))
        .ok_or(T2Error::LocalRoleConflict)?;
    let enabled = payload["enabled"]
        .as_bool()
        .ok_or_else(|| T2Error::Validation("invalid sharing preference".into()))?;
    let existing = sharing_preference(tx, owner, role, Some(lineage))?;
    if (existing["enabled"] == true) != enabled {
        let data = serde_json::json!({"enabled":enabled,"since":enabled.then(|| Timestamp::now().as_millisecond() as f64 / 1000.0),
            "revision":uuid::Uuid::new_v4().to_string()});
        super::write_preference(tx, owner, &format!("sharing:{role}:{lineage}"), &data)?;
    }
    sharing_status(tx, owner, role)
}

pub fn submit_proactive_feedback(
    tx: &rusqlite::Transaction<'_>,
    owner: &str,
    payload: &Value,
    now: Timestamp,
) -> DomainResult<Value> {
    use crate::storage::memory_recall::{set_memory_control, RecallScope};

    let invalid = |msg: &str| T2Error::Validation(msg.into());
    let role_id = payload["role_id"]
        .as_i64()
        .filter(|&id| id > 0)
        .ok_or_else(|| invalid("invalid role"))?;
    let proactive_event_id = payload["proactive_event_id"]
        .as_i64()
        .filter(|&id| id > 0)
        .ok_or_else(|| invalid("invalid proactive event"))?;
    let chapter_id = payload["chapter_id"]
        .as_i64()
        .filter(|&id| id > 0)
        .ok_or_else(|| invalid("invalid chapter"))?;
    let action = payload["action"]
        .as_str()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| {
            matches!(
                s.as_str(),
                "less_like_this" | "suppress_source" | "reduce_today" | "pause"
            )
        })
        .ok_or_else(|| invalid("proactive feedback action is invalid"))?;

    let active = scope(tx, owner, role_id)?;
    if active.chapter != chapter_id {
        return Err(T2Error::LocalRoleConflict);
    }

    let event = tx
        .query_row(
            "SELECT character_id, lineage_id, chapter_id, history_id, source_memory_ids
             FROM proactive_event WHERE id=?1 AND user_id=?2",
            params![proactive_event_id, owner],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| T2Error::NotFound("proactive event".into()))?;
    if event.0 != role_id || event.1 != active.lineage || event.2 != Some(chapter_id) {
        return Err(T2Error::LocalRoleConflict);
    }
    let history_id = event
        .3
        .filter(|&id| id > 0)
        .ok_or(T2Error::LocalRoleConflict)?;
    let history_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_history WHERE id=?1 AND user_id=?2 AND role_id=?3 AND chapter_id=?4)",
        params![history_id, owner, role_id, chapter_id],
        |r| r.get(0),
    )?;
    if !history_exists {
        return Err(T2Error::LocalRoleConflict);
    }

    let now_ts = now.as_millisecond() as f64 / 1000.0;
    let is_temporary = matches!(action.as_str(), "less_like_this" | "reduce_today");
    let existing = tx
        .query_row(
            "SELECT id, status, applied_at, expires_at, audit_json
             FROM proactive_feedback_audit
             WHERE owner_user_id=?1 AND lineage_id IS ?2 AND proactive_event_id=?3 AND action=?4",
            params![owner, active.lineage, proactive_event_id, action],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?;
    if let Some((_, ref status, applied_at, expires_at, ref audit_raw)) = existing {
        let reusable =
            status == "applied" && (!is_temporary || expires_at.is_some_and(|exp| exp > now_ts));
        if reusable {
            let affected = audit_raw
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .and_then(|v| v["affected_source_count"].as_i64())
                .unwrap_or(0);
            return Ok(serde_json::json!({
                "role_id": role_id,
                "proactive_event_id": proactive_event_id,
                "chapter_id": chapter_id,
                "action": action,
                "status": "applied",
                "applied_at": applied_at,
                "expires_at": expires_at,
                "affected_source_count": affected,
            }));
        }
    }

    let pool_info = tx
        .query_row(
            "SELECT event_type, diagnostic_json FROM event_pool_event
             WHERE proactive_event_id=?1 AND user_id=?2 AND role_id=?3
             ORDER BY id DESC LIMIT 1",
            params![proactive_event_id, owner, role_id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()?;
    let event_type = pool_info
        .as_ref()
        .and_then(|(et, _)| et.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let mut raw_ids = Vec::new();
    if let Some(raw_mem) = event.4.as_deref() {
        if let Ok(ids) = serde_json::from_str::<Vec<i64>>(raw_mem) {
            raw_ids.extend(ids.into_iter().filter(|&id| id > 0));
        }
    }
    if raw_ids.is_empty() {
        if let Some(diag) = pool_info
            .as_ref()
            .and_then(|(_, raw)| raw.as_deref())
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        {
            if let Some(arr) = diag.get("source_memory_ids").and_then(Value::as_array) {
                raw_ids.extend(arr.iter().filter_map(Value::as_i64).filter(|&id| id > 0));
            } else if let Some(mid) = diag
                .get("memory_id")
                .and_then(Value::as_i64)
                .filter(|&id| id > 0)
            {
                raw_ids.push(mid);
            }
        }
    }
    let mut verified_ids = Vec::new();
    for id in raw_ids {
        if verified_ids.contains(&id) {
            continue;
        }
        let valid: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_record
             WHERE id=?1 AND user_id=?2 AND role_id=?3 AND lineage_id IS ?4
               AND is_archived=0 AND validity_status='active')",
            params![id, owner, role_id, active.lineage],
            |r| r.get(0),
        )?;
        if valid {
            verified_ids.push(id);
        }
    }

    match action.as_str() {
        "less_like_this" if event_type.is_none() => {
            return Err(invalid(
                "proactive feedback action unavailable: less_like_this",
            ));
        }
        "suppress_source" if verified_ids.len() != 1 => {
            return Err(invalid(
                "proactive feedback action unavailable: suppress_source",
            ));
        }
        _ => {}
    }

    let mut affected_source_count: i64 = 0;
    if action == "suppress_source" {
        let lineage = active
            .lineage
            .as_deref()
            .ok_or(T2Error::LocalRoleConflict)?;
        let source_id = verified_ids[0];
        set_memory_control(
            tx,
            RecallScope {
                owner,
                role_id,
                lineage_id: lineage,
            },
            source_id,
            &serde_json::json!({ "action": "prohibit_proactive", "enabled": true }),
        )?;
        affected_source_count = 1;
    } else if action == "pause" {
        let current = contact_preferences(tx, owner, role_id)?;
        save_contact_preferences(
            tx,
            owner,
            role_id,
            &serde_json::json!({
                "enabled": false,
                "frequency": current["frequency"],
                "quiet_hours_enabled": current["quiet_hours_enabled"],
                "quiet_hours_start": current["quiet_hours_start"],
                "quiet_hours_end": current["quiet_hours_end"],
            }),
        )?;
    }

    let expires_at = match action.as_str() {
        "less_like_this" => Some(now_ts + 24.0 * 3600.0),
        "reduce_today" => {
            let zone = player_timezone(tx, owner)?;
            let today = zone.to_datetime(now).date();
            let next_midnight = t2_rules::time::next_local_day_start(&zone, today)
                .ok_or(T2Error::LocalRoleConflict)?;
            Some(next_midnight.as_millisecond() as f64 / 1000.0)
        }
        _ => None,
    };
    let source_json = serde_json::json!(verified_ids).to_string();
    let audit_json =
        serde_json::json!({ "affected_source_count": affected_source_count }).to_string();
    let attempt_count = existing.as_ref().map(|row| row.0).is_some() as i64 + 1;
    if let Some((row_id, _, _, _, _)) = existing {
        tx.execute(
            "UPDATE proactive_feedback_audit
             SET role_id=?2, timeline_id=?3, history_id=?4, event_type=?5, source_memory_ids=?6,
                 status='applied', claim_token=NULL, claim_expires_at=NULL,
                 attempt_count=attempt_count+1, expires_at=?7, applied_at=?8, audit_json=?9,
                 updated_at=CURRENT_TIMESTAMP
             WHERE id=?1",
            params![
                row_id,
                role_id,
                chapter_id,
                history_id,
                event_type,
                source_json,
                expires_at,
                now_ts,
                audit_json
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO proactive_feedback_audit(
                owner_user_id, role_id, lineage_id, timeline_id, proactive_event_id, history_id,
                action, event_type, source_memory_ids, status, claim_token, claim_expires_at,
                attempt_count, expires_at, applied_at, audit_json, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'applied',NULL,NULL,?10,?11,?12,?13,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![
                owner,
                role_id,
                active.lineage,
                chapter_id,
                proactive_event_id,
                history_id,
                action,
                event_type,
                source_json,
                attempt_count,
                expires_at,
                now_ts,
                audit_json
            ],
        )?;
    }

    Ok(serde_json::json!({
        "role_id": role_id,
        "proactive_event_id": proactive_event_id,
        "chapter_id": chapter_id,
        "action": action,
        "status": "applied",
        "applied_at": now_ts,
        "expires_at": expires_at,
        "affected_source_count": affected_source_count,
    }))
}
