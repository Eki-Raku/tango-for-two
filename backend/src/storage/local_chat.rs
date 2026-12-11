//! SQLite is authoritative for accepted messages and published reply parts.
use std::collections::BTreeMap;

use jiff::Timestamp;

use jiff::civil::Date;

use jiff::tz::TimeZone;
use rusqlite::{
    params, params_from_iter, types::Value as SqlValue, Connection, OptionalExtension, Transaction,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{domain::billing::RequestId, DomainResult, T2Error};

const BAD: T2Error = T2Error::LocalStorage("invalid local chat data");
const STALE: T2Error = T2Error::LocalRoleConflict;

#[derive(Clone)]
struct Scope {
    role: i64,
    chapter: i64,
    lineage: Option<String>,
    boundary: i64,
    chapter_version: Option<f64>,
    role_task_epoch: i64,
}

pub struct GenerationClaim {
    pub job_id: i64,
    pub request_id: RequestId,
    pub role_id: i64,
    pub chapter_id: i64,
    pub lineage_id: Option<String>,
    pub input: Value,
    pub revision: i64,
    pub started_at: f64,
}

pub use t2_rules::chat_reply::ReplyPart;

fn invalid() -> T2Error {
    T2Error::Validation("invalid chat request".into())
}
fn id(input: &Value, key: &str) -> DomainResult<i64> {
    optional_id(input, key)?
        .filter(|value| *value > 0)
        .ok_or_else(invalid)
}
fn optional_id(input: &Value, key: &str) -> DomainResult<Option<i64>> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => Ok(Some(
            value.as_i64().filter(|v| *v >= 0).ok_or_else(invalid)?,
        )),
    }
}

fn active(conn: &Connection, owner: &str, role: i64) -> DomainResult<Scope> {
    conn.query_row(
        "SELECT c.id,c.lineage_id,coalesce((SELECT b.relationship_boundary_version FROM bond b
                 WHERE b.user_id=c.user_id AND b.character_id=c.role_id AND b.lineage_id IS c.lineage_id
                 ORDER BY b.id DESC LIMIT 1),0),c.last_activated_at,coalesce(w.revision,0)
         FROM chat_chapter c JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
         LEFT JOIN local_role_task_epoch w ON w.owner_user_id=c.user_id AND w.role_id=c.role_id
         WHERE c.user_id=?1 AND c.role_id=?2 AND c.status='active' AND c.active_marker='active' AND r.archived_at IS NULL",
        params![owner,role], |row| Ok(Scope{role,chapter:row.get(0)?,lineage:row.get(1)?,boundary:row.get(2)?,chapter_version:row.get(3)?,role_task_epoch:row.get(4)?})
    ).optional()?.ok_or(STALE)
}

fn current(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Scope> {
    let scope = active(conn, owner, id(input, "role_id")?)?;
    if optional_id(input, "chapter_id")?.is_some_and(|value| value != scope.chapter) {
        return Err(STALE);
    }
    Ok(scope)
}

fn operation(input: &Value) -> DomainResult<&str> {
    input["client_operation_id"]
        .as_str()
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 128
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .ok_or_else(invalid)
}

fn dedup(
    tx: &Transaction<'_>,
    owner: &str,
    scope: &Scope,
    operation: &str,
    digest: &str,
) -> DomainResult<Option<Value>> {
    let old: Option<(i64, i64, String, i64, i64)> = tx
        .query_row(
            "SELECT j.id,i.history_id,i.input_digest,j.role_id,j.chapter_id FROM local_chat_input i
         JOIN local_chat_job j ON j.id=i.job_id AND j.owner_user_id=i.owner_user_id
         WHERE i.owner_user_id=?1 AND i.operation_id=?2",
            params![owner, operation],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    match old {
        Some((id, message, old, role, chapter))
            if old == digest && role == scope.role && chapter == scope.chapter =>
        {
            Ok(Some(ack(tx, owner, id, message)?))
        }
        Some(_) => Err(STALE),
        None => Ok(None),
    }
}

fn mode(conn: &Connection, owner: &str, role: i64) -> DomainResult<&'static str> {
    let row:Option<(Option<String>,Option<String>)>=conn.query_row(
        "SELECT interaction_mode,extra_rules FROM role_config WHERE owner_user_id=?1 AND role_id=?2",
        params![owner,role],|r|Ok((r.get(0)?,r.get(1)?))
    ).optional()?;
    let (configured, rules) = row.unwrap_or_default();
    Ok(match configured.as_deref() {
        Some("remote") => "remote",
        Some("scene") => "scene",
        _ if [
            "双方通过远程文字交流，不描写线下见面、身体接触或共同身处一个场景。",
            "文字与思绪",
            "不必为了见面",
            "从一开始就是这样",
        ]
        .iter()
        .any(|marker| rules.as_deref().is_some_and(|value| value.contains(marker))) =>
        {
            "remote"
        }
        _ => "scene",
    })
}

#[cfg(test)]
mod tests;

const ROUTE_SQL:&str="WITH RECURSIVE route(id,parent,fork,cutoff,depth,seen) AS (
 SELECT id,parent_chapter_id,forked_from_history_id,NULL,1,printf(',%d,',id)
 FROM chat_chapter WHERE user_id=?1 AND role_id=?2 AND id=?3
 UNION ALL
 SELECT c.id,c.parent_chapter_id,c.forked_from_history_id,min(coalesce(route.cutoff,route.fork),route.fork),
        route.depth+1, route.seen||printf('%d,',c.id)
 FROM route JOIN chat_chapter c ON c.id=route.parent AND c.user_id=?1 AND c.role_id=?2
 WHERE route.fork IS NOT NULL AND route.depth<32 AND instr(route.seen,printf(',%d,',c.id))=0
) ";
const VISIBLE_SQL:&str="(EXISTS(SELECT 1 FROM route r WHERE r.id=h.chapter_id AND (r.cutoff IS NULL OR h.id<=r.cutoff))
 AND EXISTS(SELECT 1 FROM route WHERE parent IS NULL OR fork IS NULL))";

mod enqueue;
use enqueue::ack;
use enqueue::source_ids;
use enqueue::valid_photo;
pub use enqueue::{delete_failed, enqueue, retry_reply};
mod reply_state;
use reply_state::event;
use reply_state::stage_matches;
use reply_state::stop_one;
pub(crate) use reply_state::stop_role_work;
pub use reply_state::{active_reply, generation_claim_is_current, input_typing, stop};
mod generation;
#[cfg(test)]
use generation::payload_for;
pub use generation::{
    claim, complete_failure, defer_generation, generation_recovery_expired, has_pending, recover,
};
mod delivery;
pub use delivery::{prepare_parts, publish_due};
mod reads;
pub use reads::{event_feed, event_feed_tail, events_since, history, task_report, unread_summary};
mod search;
pub use search::{history_days, search_history};
