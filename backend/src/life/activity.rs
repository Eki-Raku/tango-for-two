use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};

use super::schedule::scope;
use crate::{
    storage::memory_recall::{compile_recall, RecallCandidate, RecallScope},
    DomainResult, T2Error,
};

mod interest;
mod planning;

use interest::{interest_enabled, interest_preference};
pub use interest::{interest_status, save_interest_preference};
pub(super) use planning::{planning_budget_paused, LIFE_PLAN_LANE};
pub use planning::{life_intensity_status, save_life_intensity};

struct Binding {
    chapter: i64,
    lineage: Option<String>,
    role_epoch: i64,
    boundary: i64,
}

fn binding(db: &Connection, owner: &str, role: i64) -> DomainResult<Binding> {
    let active = scope(db, owner, role)?;
    let (role_epoch, boundary) = db.query_row(
        "SELECT coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?1 AND role_id=?2),0),
                coalesce((SELECT relationship_boundary_version FROM bond WHERE user_id=?1 AND character_id=?2
                   AND lineage_id IS ?3 ORDER BY id DESC LIMIT 1),0)",
        params![owner, role, active.lineage],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Binding {
        chapter: active.chapter,
        lineage: active.lineage,
        role_epoch,
        boundary,
    })
}

fn timestamp(time: Timestamp) -> f64 {
    time.as_millisecond() as f64 / 1000.
}

fn continuation_source_current(
    db: &Connection,
    owner: &str,
    role: i64,
    node: i64,
    binding: &Binding,
) -> DomainResult<bool> {
    // A continuation derived from a changed or forgotten memory cannot become a new fact.
    let source: Option<(i64, String)> = db
        .query_row(
            "SELECT json_extract(diagnostic_json,'$.source_memory_id'),
                json_extract(diagnostic_json,'$.source_revision_id')
         FROM role_life_node WHERE id=?1 AND user_id=?2 AND role_id=?3 AND timeline_id=?4
           AND lineage_id IS ?5 AND invalidated_at IS NULL
           AND json_type(diagnostic_json,'$.source_revision_id')='text'",
            params![node, owner, role, binding.chapter, binding.lineage],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, revision_id)) = source else {
        return Ok(true);
    };
    let recall = RecallScope {
        owner,
        role_id: role,
        lineage_id: binding.lineage.as_deref().unwrap_or(""),
    };
    let facts = compile_recall(db, recall, &[RecallCandidate { id, revision_id }], 1)?;
    Ok(facts
        .iter()
        .any(|fact| fact.id == id && !fact.is_correction))
}

/// Read the current life facts. Future plans, blocked work and committed results
/// are separate fields. A committed result with no eligible memory has no text.
pub fn life_activity(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let lineage = active.lineage.as_deref().unwrap_or("");
    let interest = interest_enabled(db, owner, role, lineage)?;
    let row = db.query_row(
        "SELECT id,activity_key,title,description,status,diagnostic_json FROM role_life_activity
         WHERE user_id=?1 AND role_id=?2 AND timeline_id=?3 AND lineage_id IS ?4 AND invalidated_at IS NULL
           AND status='active' AND (?5 OR (coalesce(json_type(diagnostic_json,'$.interest_project'),'null')='null'
                AND coalesce(json_type(diagnostic_json,'$.interest_candidate'),'null') NOT IN ('object','true')))
         ORDER BY (coalesce(json_type(diagnostic_json,'$.interest_project'),'null')!='null') DESC,
                  (coalesce(json_type(diagnostic_json,'$.interest_candidate'),'null') IN ('object','true')) DESC, updated_at DESC,id DESC LIMIT 1",
        params![owner,role,active.chapter,active.lineage,interest],
        |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,
                r.get::<_,String>(4)?,r.get::<_,Option<String>>(5)?)),
    ).optional()?;
    let Some((id, key, title, description, status, diagnostic)) = row else {
        return Ok(Value::Null);
    };
    let diagnostic = diagnostic
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or_default();
    let kind = if diagnostic
        .get("interest_project")
        .is_some_and(|v| !v.is_null() && v != &json!(false))
    {
        "interest_project"
    } else if is_interest_candidate(&diagnostic["interest_candidate"]) {
        "interest_candidate"
    } else {
        "daily_life"
    };
    let current = db.query_row(
        "SELECT seq,title,detail,plan_date,plan_window_start,plan_window_end,status,failure_kind,id
         FROM role_life_node WHERE activity_id=?1 AND user_id=?2 AND role_id=?3 AND timeline_id=?4 AND lineage_id IS ?5
             AND invalidated_at IS NULL AND status IN ('pending','claimed') ORDER BY seq DESC LIMIT 1",
        params![id,owner,role,active.chapter,active.lineage],
        |r| Ok((r.get::<_,i64>(8)?, json!({
            "seq":r.get::<_,i64>(0)?,"title":r.get::<_,String>(1)?,"detail":r.get::<_,Option<String>>(2)?,
            "plan_date":r.get::<_,String>(3)?,"plan_window_start":r.get::<_,Option<String>>(4)?,
            "plan_window_end":r.get::<_,Option<String>>(5)?,"status":r.get::<_,String>(6)?,
            "failure_kind":r.get::<_,Option<String>>(7)?,
        }))),
    ).optional()?;
    let current = match current {
        Some((node, value))
            if continuation_source_current(db, owner, role, node, &binding(db, owner, role)?)? =>
        {
            Some(value)
        }
        _ => None,
    };
    let mut next = None;
    let mut latest = None;
    if let Some((mut result, memory, revision, next_step, has_successor)) = db.query_row(
        "SELECT n.seq,n.title,n.outcome,n.processed_local_date,n.processed_local_time,n.memory_id,
            n.next_node_title,n.next_plan_date,n.next_plan_window_start,n.next_plan_window_end,m.current_revision_id,
            EXISTS(SELECT 1 FROM role_life_node successor
              WHERE successor.activity_id=n.activity_id AND successor.user_id=n.user_id
                AND successor.role_id=n.role_id AND successor.timeline_id=n.timeline_id
                AND successor.lineage_id IS n.lineage_id AND successor.seq>n.seq)
         FROM role_life_node n LEFT JOIN memory_record m ON m.id=n.memory_id AND m.user_id=n.user_id AND m.role_id=n.role_id
         WHERE n.activity_id=?1 AND n.user_id=?2 AND n.role_id=?3 AND n.timeline_id=?4 AND n.lineage_id IS ?5
           AND n.invalidated_at IS NULL AND n.status='committed' ORDER BY n.seq DESC LIMIT 1",
        params![id,owner,role,active.chapter,active.lineage],
        |r| Ok((
            json!({"seq":r.get::<_,i64>(0)?,"title":r.get::<_,String>(1)?,"outcome":r.get::<_,Option<String>>(2)?,
                "processed_local_date":r.get::<_,Option<String>>(3)?,"processed_local_time":r.get::<_,Option<String>>(4)?}),
            r.get::<_,Option<i64>>(5)?, r.get::<_,Option<String>>(10)?,
            json!({"title":r.get::<_,Option<String>>(6)?,"plan_date":r.get::<_,Option<String>>(7)?,
                "window_start":r.get::<_,Option<String>>(8)?,"window_end":r.get::<_,Option<String>>(9)?}),
            r.get::<_,bool>(11)?,
        )),
    ).optional()? {
        let memory_facts = if let (Some(memory),Some(revision_id)) = (memory,revision) {
            compile_recall(db,RecallScope {owner,role_id:role,lineage_id:lineage},
                &[RecallCandidate {id:memory,revision_id}],1)?
                .into_iter().find(|fact|fact.id == memory && !fact.is_correction)
        } else { None };
        result["result_suppressed"] = json!(memory_facts.is_none());
        if let Some(fact) = memory_facts {
            result["summary"] = json!(fact.text);
            if current.is_none() && !has_successor && next_step["title"].is_string() {
                next = Some(next_step);
            }
        } else {
            result["outcome"] = Value::Null;
            result["summary"] = json!("");
        }
        latest = Some(result);
    }
    let blocked = current
        .as_ref()
        .and_then(|step| step["failure_kind"].as_str());
    Ok(
        json!({"activity_key":key,"title":title,"description":description,"status":status,"activity_kind":kind,
        "interest_enabled":interest,"current_step":current,"blocked_reason":blocked,"latest_result":latest,"next_step":next}),
    )
}

fn is_interest_candidate(value: &Value) -> bool {
    value.is_object() || value == true
}

#[cfg(test)]
mod tests;
