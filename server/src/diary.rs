use crate::postgres::{PgConnection, Row};
use jiff::civil::Date;
use jiff::civil::DateTime;
use jiff_sqlx::ToSqlx;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    facts,
    store::{self, Job, JobScope, Outcome, StoreError},
    worker::format_segments,
};

pub const MAX_DRAFTS_PER_DAY: i64 = 4;
const INPUT_BYTES: usize = 36_000;

pub async fn snapshot(
    db: &mut PgConnection,
    scope: &JobScope,
    day: Date,
) -> Result<Value, StoreError> {
    let rows = crate::postgres::query(
        "SELECT fact_id, revision, kind, body FROM game_fact
         WHERE account_id=$1 AND role_id=$2 AND local_day=$3 AND kind<>'seed' AND NOT forgotten
         ORDER BY created_at, fact_id",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(day.to_sqlx())
    .fetch_all(db)
    .await?;
    let facts = rows
        .into_iter()
        .map(|row| -> Result<Value, crate::postgres::Error> {
            Ok(json!({
                "id":row.try_get::<Uuid,_>("fact_id")?,
                "revision":row.try_get::<i32,_>("revision")?,
                "kind":row.try_get::<String,_>("kind")?,
                "body":row.try_get::<Value,_>("body")?
            }))
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!(facts))
}

pub fn prompt_facts(snapshot: &Value) -> Vec<String> {
    let Some(rows) = snapshot.as_array().filter(|rows| !rows.is_empty()) else {
        return Vec::new();
    };
    let per_fact = INPUT_BYTES / rows.len();
    rows.iter()
        .map(|row| {
            let body = &row["body"];
            let text = if let Some(correction) = body["player_confirmed_correction"].as_str() {
                format!("玩家确认的更正：{correction}")
            } else if let Some(experience) = body["experience"].as_str() {
                format!("我的经历：{experience}")
            } else {
                let player = body["player"].as_str().unwrap_or_default();
                let role = format_segments(&body["role"]);
                format!("玩家说：{player}\n我说：{role}")
            };
            let end = text.floor_char_boundary(text.len().min(per_fact));
            text[..end].to_owned()
        })
        .collect()
}

pub async fn register(
    db: &mut PgConnection,
    scope: &JobScope,
    revision: i32,
    day: Date,
    local: DateTime,
) -> Result<bool, StoreError> {
    if day >= local.date() {
        return Ok(false);
    }
    let waiting_for_reply: bool = crate::postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM game_job job
         JOIN game_message message ON message.account_id=job.account_id AND message.role_id=job.role_id
             AND message.request_id=job.turn_request_id
         JOIN game_role role ON role.account_id=job.account_id AND role.role_id=job.role_id
         WHERE job.account_id=$1 AND job.role_id=$2 AND job.kind='chat'
           AND job.state IN ('queued','leased') AND job.reconcile_until IS NULL AND message.speaker='player'
           AND (message.created_at AT TIME ZONE role.timezone)::date=$3)",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(day.to_sqlx())
    .fetch_one(&mut *db)
    .await?;
    if waiting_for_reply {
        return Ok(true);
    }
    let count: i64 = crate::postgres::query_scalar(
        "SELECT count(*) FROM game_job WHERE account_id=$1 AND role_id=$2 AND kind='diary'
            AND payload->>'local_day'=$3 AND NOT payload ? 'review'",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(day.to_string())
    .fetch_one(&mut *db)
    .await?;
    if count >= MAX_DRAFTS_PER_DAY {
        return Ok(false);
    }
    let current = snapshot(db, scope, day).await?;
    let versions = facts::source_versions(&current);
    if versions.as_array().is_none_or(Vec::is_empty) {
        return Ok(false);
    }
    let published: bool = crate::postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM game_diary WHERE account_id=$1 AND role_id=$2
           AND local_day=$3 AND source_versions=$4)",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(day.to_sqlx())
    .bind(&versions)
    .fetch_one(&mut *db)
    .await?;
    if !published {
        let key =
            super::background::occurrence_id(scope, &format!("diary:{day}:{versions}"), revision);
        store::enqueue(
            db,
            scope,
            "diary",
            key,
            &json!({"local_day":day, "source_versions":versions}),
        )
        .await?;
    }
    Ok(false)
}

pub async fn persist(
    db: &mut PgConnection,
    job: &Job,
    snapshot: &Value,
    body: &str,
    enhanced: bool,
) -> Result<(), StoreError> {
    if !store::finish(db, job, Outcome::Completed(json!({"recorded":true}))).await? {
        return Ok(());
    }
    let versions = facts::source_versions(snapshot);
    if enhanced && job.payload.get("draft").is_none() {
        store::enqueue(
            db, &job.scope, "diary", Uuid::new_v5(&job.request_id, b"review"),
            &json!({"local_day":job.payload["local_day"], "source_versions":versions, "draft":body, "review":true}),
        ).await?;
    } else {
        publish(db, job, versions, body).await?;
    }
    Ok(())
}

pub async fn fallback(
    db: &mut PgConnection,
    job: &Job,
    snapshot: &Value,
    outcome: Outcome,
) -> Result<(), StoreError> {
    if store::finish(db, job, outcome).await? {
        let body = job.payload["draft"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| prompt_facts(snapshot).join("\n\n"));
        publish(db, job, facts::source_versions(snapshot), &body).await?;
    }
    Ok(())
}

async fn publish(
    db: &mut PgConnection,
    job: &Job,
    versions: Value,
    body: &str,
) -> Result<(), crate::postgres::Error> {
    crate::postgres::query(
        "INSERT INTO game_diary(account_id,role_id,local_day,body,source_versions)
         VALUES ($1,$2,$3::text::date,$4,$5)
         ON CONFLICT (account_id,role_id,local_day) DO UPDATE
         SET body=EXCLUDED.body, source_versions=EXCLUDED.source_versions",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(job.payload["local_day"].as_str())
    .bind(body)
    .bind(versions)
    .execute(db)
    .await?;
    Ok(())
}
