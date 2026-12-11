//! Durable avatar generation. The caller applies a validated image only in
//! the same transaction that settles the current lease.
use jiff::SignedDuration;
use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::Value;
use uuid::Uuid;

use super::{enqueue, missing, stop_job};
use crate::{runtime::lease::Claim, DomainResult, T2Error};

pub const LANE: &str = "avatar";
pub const CANCEL_JOB_PREFIX: &str = "avatar-cancel:";
pub(crate) const LOCAL_SCOPE: &str = "local-avatar-v1";

pub fn create(
    tx: &Transaction<'_>,
    owner: &str,
    role_id: i64,
    now: Timestamp,
) -> DomainResult<Value> {
    let snapshot = role_snapshot(tx, owner, role_id)?.ok_or_else(missing)?;
    let existing: Option<String> = tx.query_row(
        "SELECT task_id FROM avatar_generation_task WHERE owner_user_id=?1 AND role_id=?2 AND queue_scope=?3
         AND state IN ('pending','running') ORDER BY id DESC LIMIT 1",
        params![owner,role_id,LOCAL_SCOPE], |r| r.get(0),
    ).optional()?;
    if let Some(id) = existing {
        return read(tx, owner, &id);
    }
    let id = Uuid::new_v4().simple().to_string();
    tx.execute(
        "INSERT INTO avatar_generation_task(owner_user_id,task_id,role_id,queue_scope,state,phase,
             generation_snapshot,attempt_count,created_at,updated_at)
         VALUES (?1,?2,?3,?4,'pending','queued',?5,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![
            owner,
            id,
            role_id,
            LOCAL_SCOPE,
            serde_json::to_string(&snapshot)?
        ],
    )?;
    enqueue(tx, owner, LANE, &id, now)?;
    read(tx, owner, &id)
}

const AVATAR_TASK_JSON: &str = "json_object('task_id',task_id,'kind','avatar','role_id',role_id,'state',state,'phase',phase,
                  'error_code',error_code,'error_message',error_message,'avatar_url',avatar_url,
                  'completion_mode',CASE WHEN state='succeeded' THEN 'auto_applied' END,
                  'application_status',CASE WHEN state='succeeded' THEN 'applied' END,
                  'original_url',json_extract(result_json,'$.original_url'),
                  'original_asset_id',json_extract(result_json,'$.original_asset_id'),
                  'attempt_count',attempt_count,'last_attempt_at',last_attempt_at,
                  'started_at',created_at,'finished_at',finished_at)";

pub fn read(db: &Connection, owner: &str, id: &str) -> DomainResult<Value> {
    let raw: String = db.query_row(
        &format!("SELECT {AVATAR_TASK_JSON} FROM avatar_generation_task
                  WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3"),
        params![owner,id,LOCAL_SCOPE], |r| r.get(0),
    ).optional()?.ok_or_else(missing)?;
    Ok(serde_json::from_str(&raw)?)
}

pub fn list(db: &Connection, owner: &str, role_id: Option<i64>) -> DomainResult<Vec<Value>> {
    // Resolve the page first so an unreadable receipt outside it cannot break the visible list.
    let mut stmt = db.prepare(&format!(
        "WITH page AS MATERIALIZED (
            SELECT a.id FROM avatar_generation_task a
            WHERE a.owner_user_id=?1 AND (?2 IS NULL OR a.role_id=?2)
              AND a.queue_scope=?3
              AND NOT EXISTS (
                  SELECT 1 FROM avatar_generation_task later
                  WHERE later.owner_user_id=a.owner_user_id AND later.role_id=a.role_id AND later.id>a.id
                    AND later.queue_scope=?3
              )
            ORDER BY a.id DESC LIMIT 100
         )
         SELECT {AVATAR_TASK_JSON} FROM page
         JOIN avatar_generation_task a ON a.id=page.id ORDER BY page.id DESC"
    ))?;
    let rows = stmt.query_map(params![owner, role_id, LOCAL_SCOPE], |r| {
        r.get::<_, String>(0)
    })?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

/// Resolve completion versus cancellation in the same SQLite writer.
pub fn cancel(tx: &Transaction<'_>, owner: &str, id: &str, now: Timestamp) -> DomainResult<Value> {
    use crate::{
        domain::billing::{BillingSource, OfficialRequestState, RequestId},
        storage::model_gateway,
    };
    let current = read(tx, owner, id)?;
    if !matches!(current["state"].as_str(), Some("pending" | "running")) {
        return Ok(current);
    }
    let request_id = id
        .parse::<RequestId>()
        .map_err(|_| T2Error::Validation("invalid avatar task ID".into()))?;
    let request = model_gateway::load_gateway_request(tx, &request_id)?;
    let may_have_sent = request
        .as_ref()
        .is_some_and(|r| r.state != OfficialRequestState::Ready);
    let platform = request
        .as_ref()
        .is_some_and(|r| r.route.source == BillingSource::Platform);
    let dispatch = (!(may_have_sent && platform)).then_some(may_have_sent);
    let phase = t2_rules::model_receipt::avatar_cancel_phase(dispatch);
    tx.execute(
        "UPDATE avatar_generation_task SET state='cancelled',phase=?4,result_json=NULL,finished_at=?5,
            updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3",
        params![owner,id,LOCAL_SCOPE,phase,now.strftime("%FT%T%.f+00:00").to_string()],
    )?;
    stop_job(tx, owner, LANE, id)?;
    if phase == "cancel_sync" {
        enqueue(tx, owner, LANE, &format!("{CANCEL_JOB_PREFIX}{id}"), now)?;
    }
    read(tx, owner, id)
}

pub fn retained_result(db: &Connection, owner: &str, id: &str) -> DomainResult<Option<Value>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT json_extract(result_json,'$.provider_result') FROM avatar_generation_task
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3 AND state='running'",
            params![owner, id, LOCAL_SCOPE],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    raw.map(|value| serde_json::from_str(&value).map_err(Into::into))
        .transpose()
}

pub(crate) fn can_retry_failure(code: Option<&str>) -> bool {
    code == Some("AVATAR_GENERATION_FAILED")
}

/// Retry the latest eligible failure as a new attempt with its own request ID.
pub fn retry(tx: &Transaction<'_>, owner: &str, id: &str, now: Timestamp) -> DomainResult<Value> {
    let (role, state, code, latest, archived): (i64, String, Option<String>, bool, bool) = tx
        .query_row(
            "SELECT a.role_id,a.state,a.error_code,NOT EXISTS (
             SELECT 1 FROM avatar_generation_task later
             WHERE later.owner_user_id=a.owner_user_id AND later.role_id=a.role_id AND later.id>a.id
               AND later.queue_scope=?3
         ),r.archived_at IS NOT NULL
         FROM avatar_generation_task a JOIN role_character r
           ON r.owner_user_id=a.owner_user_id AND r.role_id=a.role_id
         WHERE a.owner_user_id=?1 AND a.task_id=?2 AND a.queue_scope=?3",
            params![owner, id, LOCAL_SCOPE],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(missing)?;
    if archived || !latest || state != "failed" || !can_retry_failure(code.as_deref()) {
        return Err(T2Error::LocalRoleConflict);
    }
    create(tx, owner, role, now)
}

fn role_snapshot(db: &Connection, owner: &str, role_id: i64) -> DomainResult<Option<Value>> {
    let raw: Option<String> = db.query_row(
        "SELECT json_object('role_row_id',r.id,'role_name',r.role_name,'media_revision',coalesce(c.media_revision,0),
           'source_work',coalesce(c.source_work,''),'visual_reference_urls',json(coalesce(c.visual_reference_urls,'[]')),
           'role_appearance',coalesce(c.role_appearance,''))
         FROM role_character r LEFT JOIN role_config c
           ON c.owner_user_id=r.owner_user_id AND c.role_id=r.role_id
         WHERE r.owner_user_id=?1 AND r.role_id=?2 AND r.archived_at IS NULL",
        params![owner,role_id], |r| r.get(0),
    ).optional()?;
    raw.map(|snapshot| serde_json::from_str(&snapshot).map_err(Into::into))
        .transpose()
}

fn task_snapshot(db: &Connection, owner: &str, id: &str) -> DomainResult<(i64, Value)> {
    let (role_id, snapshot): (i64, String) = db.query_row(
        "SELECT role_id,generation_snapshot FROM avatar_generation_task
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3 AND state IN ('pending','running')",
        params![owner,id,LOCAL_SCOPE], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?.ok_or_else(missing)?;
    Ok((role_id, serde_json::from_str(&snapshot)?))
}

pub struct Work {
    pub role_id: i64,
    pub snapshot: Value,
}

pub fn open_claim(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    now: Timestamp,
    ttl: SignedDuration,
) -> DomainResult<Work> {
    claim.renew(tx, owner, now, ttl)?;
    let (role_id, snapshot) = task_snapshot(tx, owner, &claim.key)?;
    tx.execute(
        "UPDATE avatar_generation_task SET state='running',phase='generating',attempt_count=?3,
             last_attempt_at=?4,updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND task_id=?2",
        params![
            owner,
            claim.key,
            claim.attempt,
            now.strftime("%FT%T%.f+00:00").to_string()
        ],
    )?;
    Ok(Work { role_id, snapshot })
}

pub enum Outcome<'a> {
    Succeeded {
        avatar_url: &'a str,
        result: &'a Value,
    },
    Failed {
        code: &'a str,
        message: &'a str,
    },
}

pub fn settle<'a>(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    role_id: i64,
    now: Timestamp,
    apply: impl FnOnce(&Transaction<'_>) -> DomainResult<Outcome<'a>>,
) -> DomainResult<Value> {
    claim.complete(tx, owner, now, |tx| {
        let (task_role_id, snapshot) = task_snapshot(tx, owner, &claim.key)?;
        if role_id != task_role_id {
            return Err(T2Error::LocalRoleConflict);
        }
        let current = role_snapshot(tx, owner, role_id)?;
        let outcome = if current.as_ref() == Some(&snapshot) {
            apply(tx)?
        } else {
            Outcome::Failed {
                code: "AVATAR_STALE_ROLE_MEDIA",
                message: "角色资料已变更，请重新生成头像。",
            }
        };
        let (state, phase, url, result, code, message) = match outcome {
            Outcome::Succeeded { avatar_url, result } => (
                "succeeded",
                "done",
                Some(avatar_url),
                Some(serde_json::to_string(result)?),
                None,
                None,
            ),
            Outcome::Failed { code, message } => {
                ("failed", "done", None, None, Some(code), Some(message))
            }
        };
        tx.execute(
            "UPDATE avatar_generation_task SET state=?3,phase=?4,avatar_url=?5,result_json=?6,
                error_code=?7,error_message=?8,finished_at=?9,updated_at=CURRENT_TIMESTAMP
             WHERE owner_user_id=?1 AND task_id=?2",
            params![
                owner,
                claim.key,
                state,
                phase,
                url,
                result,
                code,
                message,
                now.strftime("%FT%T%.f+00:00").to_string()
            ],
        )?;
        read(tx, owner, &claim.key)
    })
}
