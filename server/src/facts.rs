use crate::postgres::{PgConnection, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;
use t2_rules::role_profile::{
    MEMORY_CONTENT_LIMIT, MEMORY_LIMIT, MEMORY_TAG_LIMIT, MEMORY_TITLE_LIMIT, TAG_LENGTH_LIMIT,
};

use crate::store::{self, Job, JobScope, StoreError};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InitialMemory {
    pub source_id: String,
    title: String,
    content: String,
    tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confidence: Option<f64>,
}

pub(crate) fn valid_initial_memories(memories: &[InitialMemory]) -> bool {
    use crate::api::valid_text;

    let mut ids = HashSet::new();
    memories.len() <= MEMORY_LIMIT
        && memories.iter().all(|memory| {
            let id = &memory.source_id;
            !id.is_empty()
                && id.len() <= 128
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && ids.insert(id)
                && memory.title.chars().count() <= MEMORY_TITLE_LIMIT
                && valid_text(&memory.title)
                && !memory.content.trim().is_empty()
                && memory.content.chars().count() <= MEMORY_CONTENT_LIMIT
                && valid_text(&memory.content)
                && memory
                    .confidence
                    .is_none_or(|confidence| (0.0..=1.0).contains(&confidence))
                && memory.tags.len() <= MEMORY_TAG_LIMIT
                && memory
                    .tags
                    .iter()
                    .all(|tag| tag.chars().count() <= TAG_LENGTH_LIMIT && valid_text(tag))
        })
}

/// Called only when the role was inserted in this transaction. A registration replay
/// must leave the current revisions and tombstones untouched.
pub(crate) async fn record_initial_memories(
    db: &mut PgConnection,
    account: &str,
    role_id: Uuid,
    memories: &[InitialMemory],
) -> Result<(), crate::postgres::Error> {
    for (position, memory) in memories.iter().enumerate() {
        let hash = Sha256::digest(format!("t2-workshop-memory:{role_id}:{}", memory.source_id));
        let mut bytes = [0; 16];
        bytes.copy_from_slice(&hash[..16]);
        let fact_id = uuid::Builder::from_custom_bytes(bytes).into_uuid();
        let body = json!({"title":memory.title,"content":memory.content,"tags":memory.tags,"confidence":memory.confidence.unwrap_or(0.7),"seed_order":position});
        crate::postgres::query(
            "INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body)
             SELECT account_id,role_id,$3,'seed',(created_at AT TIME ZONE timezone)::date,$4
             FROM game_role WHERE account_id=$1 AND role_id=$2",
        )
        .bind(account)
        .bind(role_id)
        .bind(fact_id)
        .bind(body)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

pub async fn record(
    db: &mut PgConnection,
    job: &Job,
    kind: &str,
    body: &Value,
) -> Result<(), StoreError> {
    let inserted = crate::postgres::query(
        "INSERT INTO game_fact (account_id, role_id, fact_id, kind, local_day, body, life_slot_start)
         SELECT role.account_id, role.role_id, $3, $4,
                (coalesce(player.created_at, now()) AT TIME ZONE role.timezone)::date, $5, $7::text::time
         FROM game_role role
         LEFT JOIN game_message player ON player.account_id=role.account_id AND player.role_id=role.role_id
              AND player.request_id=$6 AND player.speaker='player' AND $4='chat'
         WHERE role.account_id=$1 AND role.role_id=$2 ON CONFLICT DO NOTHING",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(job.job_id)
    .bind(kind)
    .bind(body)
    .bind(job.turn_request_id())
    .bind((kind == "life").then(|| job.payload["block"]["start"].as_str()).flatten())
    .execute(&mut *db)
    .await?;
    if inserted.rows_affected() == 1 {
        let enabled: bool = crate::postgres::query_scalar(
            "SELECT role.background_enabled AND job.device_chat_session IS NULL
             FROM game_role role JOIN game_job job USING (account_id,role_id)
             WHERE role.account_id=$1 AND role.role_id=$2 AND job.job_id=$3",
        )
        .bind(&job.scope.account_id)
        .bind(job.scope.role_id)
        .bind(job.job_id)
        .fetch_one(&mut *db)
        .await?;
        if enabled {
            store::enqueue(
                db,
                &job.scope,
                "memory",
                job.job_id,
                &json!({"fact_id": job.job_id, "revision": 1}),
            )
            .await?;
        }
    }
    Ok(())
}

pub async fn snapshot(db: &mut PgConnection, job: &Job) -> Result<Value, StoreError> {
    if job.kind == "diary" {
        let Some(day) = crate::planning::payload_date(&job.payload, "local_day") else {
            return Ok(json!([]));
        };
        return crate::diary::snapshot(db, &job.scope, day).await;
    }
    let rows = {
        let id = job.payload["fact_id"]
            .as_str()
            .and_then(|value| Uuid::parse_str(value).ok());
        let revision = job.payload["revision"]
            .as_i64()
            .and_then(|value| i32::try_from(value).ok());
        crate::postgres::query(
            "SELECT fact_id, revision, kind, body FROM game_fact
             WHERE account_id=$1 AND role_id=$2 AND fact_id=$3 AND revision=$4 AND NOT forgotten",
        )
        .bind(&job.scope.account_id)
        .bind(job.scope.role_id)
        .bind(id)
        .bind(revision)
        .fetch_all(db)
        .await?
    };
    let facts: Vec<_> = rows
        .into_iter()
        .map(|row| -> Result<Value, crate::postgres::Error> {
            Ok(json!({
                "id": row.try_get::<Uuid, _>("fact_id")?,
                "revision": row.try_get::<i32, _>("revision")?,
                "kind": row.try_get::<String, _>("kind")?,
                "body": row.try_get::<Value, _>("body")?,
            }))
        })
        .collect::<Result<_, _>>()?;
    Ok(json!(facts))
}

pub fn source_versions(facts: &Value) -> Value {
    let versions: Vec<_> = facts
        .as_array()
        .into_iter()
        .flatten()
        .map(|fact| json!({"id": fact["id"], "revision": fact["revision"]}))
        .collect();
    json!(versions)
}

pub(crate) async fn image_sources(
    db: &mut PgConnection,
    scope: &JobScope,
    asset: &str,
) -> Result<Vec<Value>, crate::postgres::Error> {
    crate::postgres::query_scalar(
        "SELECT jsonb_build_object('id',fact_id,'revision',revision) FROM game_fact
         WHERE account_id=$1 AND role_id=$2 AND kind='chat' AND NOT forgotten
           AND (body->>'attachment_id'=$3 OR body->'attachment_ids' ? $3)
         ORDER BY fact_id",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(asset)
    .fetch_all(db)
    .await
}

pub async fn versions_are_current(
    db: &mut PgConnection,
    scope: &JobScope,
    versions: &Value,
) -> Result<bool, crate::postgres::Error> {
    if !versions.is_array() {
        return Ok(false);
    }
    crate::postgres::query_scalar(
        "SELECT NOT EXISTS(SELECT 1 FROM jsonb_array_elements($3) ref WHERE NOT EXISTS (
            SELECT 1 FROM game_fact fact WHERE fact.account_id=$1 AND fact.role_id=$2
             AND fact.fact_id=(ref->>'id')::uuid AND fact.revision=(ref->>'revision')::int
             AND NOT fact.forgotten))",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(versions)
    .fetch_one(db)
    .await
}
