use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    api::{identity, success, valid_text, ApiError, App},
    platform::Identity,
    postgres::{self, PgConnection, Row},
    store::{self, Job, JobScope, Outcome},
    worker,
};

const CONFLICT: ApiError = ApiError(StatusCode::CONFLICT, "device_chat_conflict");

pub(crate) fn session(user: &Identity) -> Result<&str, ApiError> {
    user.session_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .ok_or(ApiError(
            StatusCode::FORBIDDEN,
            "device_chat_session_required",
        ))
}

pub(crate) async fn bind(db: &mut PgConnection, job: Uuid, session: &str) -> Result<(), ApiError> {
    let result = postgres::query(
        "UPDATE game_job SET device_chat_session=$2, run_after='infinity'
         WHERE job_id=$1 AND (device_chat_session IS NULL OR device_chat_session=$2)",
    )
    .bind(job)
    .bind(session)
    .execute(db)
    .await?;
    if result.rows_affected() != 1 {
        return Err(CONFLICT);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Operation {
    request_id: Uuid,
}

struct Execution {
    job: Job,
    state: String,
    reason: Option<String>,
}

async fn execution(
    db: &mut PgConnection,
    user: &Identity,
    id: Uuid,
    operation: Uuid,
) -> Result<Execution, ApiError> {
    let session = session(user)?;
    let role: Uuid = postgres::query_scalar(
        "SELECT role.role_id FROM game_job job JOIN game_role role USING(account_id,role_id)
         WHERE job.job_id=$1 AND job.account_id=$2 AND job.device_chat_session=$3
           AND job.request_id=$4 AND job.kind='chat' AND role.archived_at IS NULL
         FOR UPDATE OF role",
    )
    .bind(id)
    .bind(&user.account_id)
    .bind(session)
    .bind(operation)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "device_chat_not_found"))?;
    let row = postgres::query(
        "SELECT turn_request_id,payload,grant_revision,
                CASE WHEN state='leased' AND lease_until<=now() THEN 'failed' ELSE state END AS state,
                result->>'reason' AS reason,created_at FROM game_job WHERE job_id=$1",
    ).bind(id).fetch_one(db).await?;
    Ok(Execution {
        state: row.try_get("state")?,
        reason: row.try_get("reason")?,
        job: Job {
            scope: JobScope {
                account_id: user.account_id.clone(),
                role_id: role,
            },
            job_id: id,
            kind: "chat".into(),
            request_id: operation,
            turn_request_id: row.try_get("turn_request_id")?,
            payload: row.try_get("payload")?,
            grant_revision: row.try_get("grant_revision")?,
            lease_id: id,
            lease_count: 1,
            created_at: row
                .try_get::<jiff_sqlx::Timestamp, _>("created_at")?
                .to_jiff(),
            queued_ms: 0,
            model_dispatched: false,
            reconciling: false,
        },
    })
}

pub(crate) async fn input(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(command): Json<Operation>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["chat.view", "chat.send"]).await?;
    let mut tx = app.pool.begin().await?;
    let execution = execution(&mut tx, &user, id, command.request_id).await?;
    match execution.state.as_str() {
        "queued" => {
            let claimed = postgres::query(
                "UPDATE game_job job SET state='leased', lease_id=job.job_id, lease_count=1,
                        lease_until=now()+interval '24 hours', last_claimed_at=now()
                 WHERE job.job_id=$1 AND job.state='queued'
                   AND NOT EXISTS(SELECT 1 FROM game_job prior WHERE prior.account_id=job.account_id
                       AND prior.role_id=job.role_id AND prior.kind='chat'
                       AND prior.state IN ('queued','leased') AND prior.reconcile_until IS NULL
                       AND (prior.created_at,prior.job_id)<(job.created_at,job.job_id))",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
            if claimed.rows_affected() == 0 {
                return Ok(success(json!({"state":"waiting"})));
            }
        }
        "leased" => {}
        state => return Ok(success(json!({"state":state}))),
    }
    tx.commit().await?;
    match worker::chat_payload(&app, &execution.job).await? {
        Some(payload) => {
            let (cursor,stickers):(i64,Option<Value>)=postgres::query_as(
                "SELECT player.cursor,task.model_payload->'stickers' FROM game_job task JOIN game_message player
                 ON player.account_id=task.account_id AND player.role_id=task.role_id
                     AND player.request_id=task.turn_request_id AND player.speaker='player'
                 WHERE task.job_id=$1 AND task.lease_id=$2 AND task.state='leased' AND task.lease_until>now()",
            ).bind(id).bind(execution.job.lease_id).fetch_optional(&app.pool).await?.ok_or(CONFLICT)?;
            Ok(success(
                json!({"state":"ready","payload":payload,"role_id":execution.job.scope.role_id,
                "cursor":cursor,"stickers":stickers}),
            ))
        }
        None => {
            worker::record_chat(
                &app,
                &execution.job,
                Outcome::Failed("source_changed"),
                None,
            )
            .await?;
            Ok(success(json!({"state":"failed"})))
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Part {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sticker_id: Option<Uuid>,
    delay_seconds: f64,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum DeviceResult {
    Succeeded {
        request_id: Uuid,
        parts: Vec<Part>,
        image_descriptions: Option<Value>,
    },
    Failed {
        request_id: Uuid,
    },
    Uncertain {
        request_id: Uuid,
    },
}

pub(crate) async fn complete(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(result): Json<DeviceResult>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["chat.view", "chat.send"]).await?;
    let (operation, state, reason, segments, descriptions) = match result {
        DeviceResult::Succeeded {
            request_id,
            parts,
            image_descriptions,
        } => {
            if parts.is_empty()
                || parts.len() > 24
                || parts.iter().any(|part| {
                    let valid = match part.kind.as_str() {
                        "text" | "action" => {
                            part.sticker_id.is_none()
                                && part.text.as_deref().is_some_and(|text| {
                                    !text.trim().is_empty()
                                        && text.chars().count() <= 12_000
                                        && valid_text(text)
                                })
                        }
                        "sticker" => part.text.is_none() && part.sticker_id.is_some(),
                        _ => false,
                    };
                    !valid || !(0.0..=30.0).contains(&part.delay_seconds)
                })
            {
                return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_device_reply"));
            }
            (
                request_id,
                "succeeded",
                None,
                Some(json!(parts)),
                image_descriptions,
            )
        }
        DeviceResult::Failed { request_id } => (
            request_id,
            "failed",
            Some("device_model_failed"),
            None,
            None,
        ),
        DeviceResult::Uncertain { request_id } => (
            request_id,
            "uncertain",
            Some("device_result_unknown"),
            None,
            None,
        ),
    };
    let mut tx = app.pool.begin().await?;
    let current = execution(&mut tx, &user, id, operation).await?;
    let descriptions = if current.state == "leased" {
        descriptions
            .map(|raw| {
                worker::descriptions(&raw, worker::image_ids(&current.job.payload).len()).ok_or(
                    ApiError(StatusCode::BAD_REQUEST, "invalid_device_image_descriptions"),
                )
            })
            .transpose()?
    } else {
        descriptions
            .map(|raw| {
                worker::descriptions(&raw, raw.as_array().map_or(0, Vec::len)).ok_or(CONFLICT)
            })
            .transpose()?
    };
    tx.commit().await?;
    if current.state == "leased" {
        let outcome = match &segments {
            Some(parts) => Outcome::Completed(parts.clone()),
            None if state == "uncertain" => Outcome::Uncertain("device_result_unknown"),
            None => Outcome::Failed("device_model_failed"),
        };
        if segments.is_none() {
            let mut tx = app.pool.begin().await?;
            store::finish(&mut tx, &current.job, outcome).await?;
            tx.commit().await?;
        } else {
            worker::record_chat(&app, &current.job, outcome, descriptions.clone()).await?;
        }
    }

    let mut tx = app.pool.begin().await?;
    let saved = execution(&mut tx, &user, id, operation).await?;
    if saved.state != state || saved.reason.as_deref() != reason {
        return Err(CONFLICT);
    }
    if let Some(parts) = segments {
        let hash: Option<String> = postgres::query_scalar(
            "SELECT result->>'device_input_hash' FROM game_job WHERE job_id=$1",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        let input_hash = worker::device_input_hash(&parts, &descriptions);
        if hash.as_deref() != Some(input_hash.as_str()) {
            // Successful receipts written before rich device replies stored only the segments.
            if hash.is_some() || descriptions.is_some() {
                return Err(CONFLICT);
            }
            let previous: Value=postgres::query_scalar(
                "SELECT segments FROM game_message WHERE account_id=$1 AND role_id=$2 AND request_id=$3 AND speaker='role'",
            ).bind(&saved.job.scope.account_id).bind(saved.job.scope.role_id)
                .bind(saved.job.turn_request_id()).fetch_one(&mut *tx).await?;
            if previous != parts {
                return Err(CONFLICT);
            }
        }
    }
    tx.commit().await?;
    Ok(success(json!({"state":state})))
}
