//! Durable owner-scoped workshop tasks backed by the shared local runtime queue.
use jiff::SignedDuration;
use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    domain::billing::RequestId,
    runtime::lease::{self, Claim, Job},
    DomainResult, T2Error,
};

pub mod avatar;
mod diagnostic;
pub mod generation;
mod recovery;
pub(crate) use diagnostic::TaskFailure;
pub use recovery::{recover_memory_candidates, recovery};

pub const LANE: &str = "workshop";
pub(crate) const LOCAL_SCOPE: &str = "local-workshop-v1";
pub(crate) const CREATION_SCOPE: &str = "local-workshop-creation-v1";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Profile,
    Memory,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Profile => "profile",
            Self::Memory => "memory",
        }
    }

    fn shards(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Profile => &[
                ("background", "背景"),
                ("speech_pattern", "谈吐"),
                ("world_setting", "设定"),
                ("extra_rules", "规则"),
                ("personality", "性格"),
            ],
            Self::Memory => &[("memory", "记忆")],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shard {
    pub key: String,
    pub label: String,
    pub state: ShardState,
    pub started_at_ms: Option<i64>,
    pub finished_at_ms: Option<i64>,
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diagnostic: Option<Value>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ShardState {
    Pending,
    Running,
    Succeeded,
    Failed,
    Skipped,
}

impl ShardState {
    fn terminal(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Skipped)
    }
}

pub fn create(
    tx: &Transaction<'_>,
    owner: &str,
    kind: Kind,
    request: &Value,
    now: Timestamp,
) -> DomainResult<Value> {
    let name = request["name"].as_str().map(str::trim).unwrap_or_default();
    if name.is_empty() || name.chars().count() > 50 {
        return Err(T2Error::Validation(
            "invalid workshop character name".into(),
        ));
    }
    generation::validate_request(kind, request)?;
    let encoded = serde_json::to_string(request)?;
    if encoded.len() > 256 * 1024 {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    let id = Uuid::new_v4().simple().to_string();
    let selected_field = request["regenerate_field"].as_str();
    let shards: Vec<_> = kind
        .shards()
        .iter()
        .filter(|(key, _)| selected_field.is_none_or(|field| field == *key))
        .map(|(key, label)| Shard {
            key: (*key).to_owned(),
            label: (*label).to_owned(),
            state: ShardState::Pending,
            started_at_ms: None,
            finished_at_ms: None,
            error_code: None,
            diagnostic: None,
        })
        .collect();
    tx.execute(
        "INSERT INTO workshop_task(task_id,owner_user_id,queue_scope,kind,state,phase,payload_version,
            request_json,shards_json,shared_json,warnings_json,started_at_ms,skip_search_requested_at_ms,
            attempt_count,created_at,updated_at)
         VALUES (?1,?2,?3,?4,'pending','',1,?5,?6,'{}','[]',?7,?8,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![id,owner,LOCAL_SCOPE,kind.name(),encoded,serde_json::to_string(&shards)?,
            now.as_millisecond(), (kind == Kind::Profile && request["skip_search"] == true).then_some(now.as_millisecond())],
    )?;
    enqueue(tx, owner, LANE, &id, now)?;
    read(tx, owner, &id, now)
}

fn missing() -> T2Error {
    T2Error::NotFound("local generation task".into())
}

fn enqueue(
    tx: &Transaction<'_>,
    owner: &str,
    lane: &str,
    id: &str,
    due: Timestamp,
) -> DomainResult<()> {
    if !lease::enqueue(
        tx,
        owner,
        Job {
            key: id,
            lane,
            payload: &json!({}),
            due,
        },
    )? {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(())
}

fn stop_job(tx: &Transaction<'_>, owner: &str, lane: &str, id: &str) -> DomainResult<()> {
    tx.execute(
        "UPDATE local_runtime_job SET completed=1,lease_token=NULL,lease_until=NULL,payload='{}'
        WHERE owner_user_id=?1 AND lane=?2 AND job_key=?3 AND completed=0",
        params![owner, lane, id],
    )?;
    Ok(())
}

#[derive(Debug)]
pub struct Work {
    pub kind: Kind,
    pub request: Value,
    pub shards: Vec<Shard>,
    pub outputs: Value,
    pub skip_search: bool,
}

pub fn cached_sources(db: &Connection, owner: &str, id: &str) -> DomainResult<Option<Vec<Value>>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT json_extract(shared_json,'$.sources') FROM workshop_task
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3 AND kind='profile'",
            params![owner, id, LOCAL_SCOPE],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    raw.map(|value| serde_json::from_str(&value).map_err(T2Error::from))
        .transpose()
}

pub fn reusable_sources(
    db: &Connection,
    owner: &str,
    id: &str,
    name: &str,
    source_work: &str,
    now: Timestamp,
) -> DomainResult<Option<(Vec<Value>, i64)>> {
    let source: Option<(i64, bool)> = db.query_row(
        "SELECT json_extract(shared_json,'$.sources_at_ms'),skip_search_requested_at_ms IS NOT NULL FROM workshop_task WHERE owner_user_id=?1 AND task_id=?2
         AND queue_scope=?3 AND kind='profile' AND state='succeeded'
         AND trim(json_extract(request_json,'$.name'))=?4
         AND trim(json_extract(request_json,'$.source_work'))=?5
         AND json_extract(shared_json,'$.sources_at_ms') IS NOT NULL
         AND (skip_search_requested_at_ms IS NOT NULL
              OR (?6-json_extract(shared_json,'$.sources_at_ms')) BETWEEN 0 AND 599999)",
        params![owner,id,LOCAL_SCOPE,name,source_work,now.as_millisecond()], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?;
    match source {
        Some((at, skipped)) => Ok(cached_sources(db, owner, id)?
            .filter(|rows| skipped || !rows.is_empty())
            .map(|rows| (rows, at))),
        None => Ok(None),
    }
}

pub fn save_sources(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    sources: &[Value],
    retrieved_at_ms: i64,
    now: Timestamp,
) -> DomainResult<()> {
    claim.verify(tx, owner, now)?;
    if tx.execute(
        "UPDATE workshop_task SET shared_json=json_set(shared_json,'$.sources',
             json(CASE WHEN skip_search_requested_at_ms IS NULL THEN ?3 ELSE '[]' END),
             '$.sources_at_ms',?5),
             phase='fan_out',updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?4 AND kind='profile'
             AND state='running' AND json_type(shared_json,'$.sources') IS NULL",
        params![
            owner,
            claim.key,
            serde_json::to_string(sources)?,
            LOCAL_SCOPE,
            retrieved_at_ms,
        ],
    )? != 1
    {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(())
}

pub fn read(db: &Connection, owner: &str, id: &str, now: Timestamp) -> DomainResult<Value> {
    let raw: String = db.query_row(
        "SELECT json_object('task_id',task_id,'kind',kind,'state',state,'phase',nullif(phase,''),
              'started_at_ms',started_at_ms,'finished_at_ms',finished_at_ms,
              'elapsed_ms',max(0,coalesce(finished_at_ms,?3)-started_at_ms),'shards',json(shards_json),
              'result',json(result_json),'error',json(error_json),'warnings',json(warnings_json))
         FROM workshop_task WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?4",
        params![owner,id,now.as_millisecond(),LOCAL_SCOPE], |row| row.get(0),
    ).optional()?.ok_or_else(missing)?;
    let mut view: Value = serde_json::from_str(&raw)?;
    let shards: Vec<Shard> = serde_json::from_value(view["shards"].clone())?;
    view["progress"] = json!({"completed":shards.iter().filter(|shard| shard.state.terminal()).count(),"total":shards.len()});
    let phase = view["phase"].clone();
    view["shards"] = json!(shards.into_iter().map(|shard| {
        let mut value = json!({
            "key":shard.key,"label":shard.label,"state":shard.state,"error_code":shard.error_code,
            "elapsed_ms":shard.started_at_ms.map(|start| (shard.finished_at_ms.unwrap_or(now.as_millisecond())-start).max(0)),
            "substage":if shard.state == ShardState::Running { phase.as_str() } else { None },
        });
        if let Some(diagnostic) = shard.diagnostic.as_ref().and_then(diagnostic::sanitize) {
            value["diagnostic"] = diagnostic;
        }
        value
    }).collect::<Vec<_>>());
    Ok(view)
}

/// The stable gateway request ID shared by dispatch and cancellation.
pub fn shard_request_id(task_id: &str, shard_key: &str) -> DomainResult<RequestId> {
    let hash = format!(
        "{:x}",
        Sha256::digest(format!("t2:workshop:v1:{task_id}:{shard_key}"))
    );
    hash[..32]
        .parse()
        .map_err(|_| T2Error::LocalStorage("invalid workshop request ID"))
}

pub fn cancel(tx: &Transaction<'_>, owner: &str, id: &str, now: Timestamp) -> DomainResult<Value> {
    let changed = tx.execute(
        "UPDATE workshop_task SET state='cancelled',finished_at_ms=?3,cancel_requested_at_ms=?3,
                updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?4 AND state IN ('pending','running','cancelling')",
        params![owner,id,now.as_millisecond(),LOCAL_SCOPE],
    )?;
    if changed != 0 {
        stop_job(tx, owner, LANE, id)?;
        let work = load_work(tx, owner, id, Some("cancelled"))?;
        let request_ids = work
            .shards
            .iter()
            .map(|shard| shard_request_id(id, &shard.key))
            .collect::<DomainResult<Vec<_>>>()?;
        crate::storage::model_gateway::settle_aborted_custom_requests(tx, &request_ids)?;
    }
    read(tx, owner, id, now)
}

pub fn skip_search(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    now: Timestamp,
) -> DomainResult<Value> {
    if tx.execute(
        "UPDATE workshop_task SET skip_search_requested_at_ms=coalesce(skip_search_requested_at_ms,?3)
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?4 AND kind='profile'
           AND state='running' AND phase='search'",
        params![owner,id,now.as_millisecond(),LOCAL_SCOPE],
    )? != 1 {
        return Err(T2Error::LocalRoleConflict);
    }
    read(tx, owner, id, now)
}

pub fn open_claim(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    now: Timestamp,
    ttl: SignedDuration,
) -> DomainResult<Work> {
    claim.renew(tx, owner, now, ttl)?;
    if tx.execute(
        "UPDATE workshop_task SET state='running',attempt_count=?3,updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?4 AND state IN ('pending','running')",
        params![owner,claim.key,claim.attempt,LOCAL_SCOPE],
    )? != 1 { return Err(T2Error::LocalRoleConflict); }
    read_work(tx, owner, &claim.key)
}

pub fn read_work(db: &Connection, owner: &str, id: &str) -> DomainResult<Work> {
    load_work(db, owner, id, Some("running"))
}

fn load_work(db: &Connection, owner: &str, id: &str, state: Option<&str>) -> DomainResult<Work> {
    let (kind, request, shards, outputs, skip_search): (String, String, String, String, bool) = db.query_row(
        "SELECT kind,request_json,shards_json,shared_json,skip_search_requested_at_ms IS NOT NULL
         FROM workshop_task WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3 AND (?4 IS NULL OR state=?4)",
        params![owner,id,LOCAL_SCOPE,state],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)),
    ).optional()?.ok_or_else(missing)?;
    Ok(Work {
        kind: serde_json::from_value(Value::String(kind))?,
        request: serde_json::from_str(&request)?,
        shards: serde_json::from_str(&shards)?,
        outputs: serde_json::from_str(&outputs)?,
        skip_search,
    })
}

pub enum ShardUpdate<'a> {
    Running { phase: &'a str },
    Succeeded(&'a Value),
    Failed(&'a str),
    FailedWithDetail(&'a str, &'a Value),
    Skipped,
}

pub fn record_shard(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    key: &str,
    update: ShardUpdate<'_>,
    now: Timestamp,
    ttl: SignedDuration,
) -> DomainResult<()> {
    claim.renew(tx, owner, now, ttl)?;
    let mut work = read_work(tx, owner, &claim.key)?;
    let shard = work
        .shards
        .iter_mut()
        .find(|shard| shard.key == key)
        .ok_or_else(missing)?;
    if shard.state.terminal() {
        return Err(T2Error::LocalRoleConflict);
    }
    let phase = match update {
        ShardUpdate::Running { phase } => {
            if !matches!(phase, "search" | "fan_out" | "post") {
                return Err(T2Error::Validation("invalid workshop phase".into()));
            }
            shard.state = ShardState::Running;
            if phase != "search" {
                shard.started_at_ms.get_or_insert(now.as_millisecond());
            }
            Some(phase)
        }
        ShardUpdate::Succeeded(value) => {
            shard.state = ShardState::Succeeded;
            work.outputs[key] = value.clone();
            None
        }
        ShardUpdate::Failed(code) | ShardUpdate::FailedWithDetail(code, _) => {
            shard.state = ShardState::Failed;
            shard.error_code = Some(code.to_owned());
            if let ShardUpdate::FailedWithDetail(_, detail) = update {
                shard.diagnostic = diagnostic::sanitize(detail);
            }
            None
        }
        ShardUpdate::Skipped => {
            shard.state = ShardState::Skipped;
            None
        }
    };
    if shard.state.terminal() {
        shard.finished_at_ms = Some(now.as_millisecond());
    }
    tx.execute(
        "UPDATE workshop_task SET shards_json=?3,shared_json=?4,phase=coalesce(?5,phase),updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND task_id=?2",
        params![owner,claim.key,serde_json::to_string(&work.shards)?,serde_json::to_string(&work.outputs)?,phase],
    )?;
    Ok(())
}

/// Finishes generation without applying any role or memory changes.
pub fn settle(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    outcome: Result<&Value, &Value>,
    warnings: &[Value],
    now: Timestamp,
) -> DomainResult<Value> {
    claim.complete(tx, owner, now, |tx| {
        let work = read_work(tx, owner, &claim.key)?;
        let (state, result, error) = match outcome {
            Ok(value) if work.shards.iter().all(|shard| shard.state.terminal()) => {
                ("succeeded", Some(serde_json::to_string(value)?), None)
            }
            Ok(_) => return Err(T2Error::LocalRoleConflict),
            Err(value) => {
                let mut error = value.clone();
                if let Some(fields) = error.as_object_mut() {
                    if let Some(detail) = fields.remove("diagnostic").as_ref().and_then(diagnostic::sanitize) {
                        fields.insert("diagnostic".to_owned(), detail);
                    }
                }
                ("failed", None, Some(serde_json::to_string(&error)?))
            }
        };
        tx.execute(
            "UPDATE workshop_task SET state=?3,result_json=?4,error_json=?5,warnings_json=?6,
                       finished_at_ms=?7,updated_at=CURRENT_TIMESTAMP
             WHERE owner_user_id=?1 AND task_id=?2",
            params![
                owner,
                claim.key,
                state,
                result,
                error,
                serde_json::to_string(warnings)?,
                now.as_millisecond()
            ],
        )?;
        read(tx, owner, &claim.key, now)
    })
}

#[cfg(test)]
mod tests;
