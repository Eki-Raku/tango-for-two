use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    postgres,
};

const NOT_FOUND: ApiError = ApiError(StatusCode::NOT_FOUND, "role_not_found");
const INVALID_CONFIRMATION: ApiError =
    ApiError(StatusCode::CONFLICT, "role_deletion_confirmation_invalid");

pub(crate) async fn lock_identity(
    tx: &mut postgres::PgConnection,
    owner: &str,
    role: Uuid,
) -> Result<(), postgres::Error> {
    postgres::query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2::uuid::text, 864152))",
    )
    .bind(owner)
    .bind(role)
    .execute(tx)
    .await?;
    Ok(())
}

pub(crate) async fn ensure_avatar_idle(
    db: &mut postgres::PgConnection,
    owner: &str,
    role: Uuid,
) -> Result<(), ApiError> {
    let busy: bool = postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM game_shared_avatar WHERE account_id=$1 AND role_id=$2
         AND state IN ('pending','running','saving','uncertain'))",
    )
    .bind(owner)
    .bind(role)
    .fetch_one(db)
    .await?;
    if busy {
        return Err(ApiError(StatusCode::CONFLICT, "avatar_busy"));
    }
    Ok(())
}

pub(crate) async fn prepare(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let session = user.session_id.ok_or(INVALID_CONFIRMATION)?;
    let confirmation = Uuid::new_v4();
    let mut tx = app.pool.begin().await?;
    let owned: Option<Uuid> = postgres::query_scalar(
        "SELECT role_id FROM game_role WHERE account_id=$1 AND role_id=$2
         AND archived_at IS NULL FOR UPDATE",
    )
    .bind(&user.account_id)
    .bind(role)
    .fetch_optional(&mut *tx)
    .await?;
    if owned.is_none() {
        return Err(NOT_FOUND);
    }
    ensure_avatar_idle(&mut tx, &user.account_id, role).await?;
    postgres::query(
        "INSERT INTO game_role_delete_confirmation (account_id, session_id, role_id, confirmation)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (account_id,session_id) DO UPDATE
         SET role_id=excluded.role_id,confirmation=excluded.confirmation,opened_at=clock_timestamp()",
    )
    .bind(&user.account_id)
    .bind(session)
    .bind(role)
    .bind(confirmation)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(success(
        json!({"confirmation":confirmation,"wait_seconds":10}),
    ))
}

#[derive(Deserialize)]
pub(crate) struct Confirmation {
    confirmation: Uuid,
}

pub(crate) async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(input): Json<Confirmation>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let session = user.session_id.ok_or(INVALID_CONFIRMATION)?;
    postgres::query(
        "DELETE FROM game_role_delete_confirmation
         WHERE account_id=$1 AND session_id=$2 AND role_id=$3 AND confirmation=$4",
    )
    .bind(&user.account_id)
    .bind(session)
    .bind(role)
    .bind(input.confirmation)
    .execute(&app.pool)
    .await?;
    Ok(success(json!({})))
}

pub(crate) async fn confirm(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(input): Json<Confirmation>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let session = user.session_id.ok_or(INVALID_CONFIRMATION)?;
    let owner = &user.account_id;
    let mut tx = app.pool.begin().await?;
    lock_identity(&mut tx, owner, role).await?;
    let exists: Option<Uuid> = postgres::query_scalar(
        "SELECT role_id FROM game_role WHERE account_id=$1 AND role_id=$2
         AND archived_at IS NULL FOR UPDATE",
    )
    .bind(owner)
    .bind(role)
    .fetch_optional(&mut *tx)
    .await?;

    if exists.is_some() {
        ensure_avatar_idle(&mut tx, owner, role).await?;
        let accepted = postgres::query(
            "DELETE FROM game_role_delete_confirmation
             WHERE account_id=$1 AND session_id=$2 AND role_id=$3 AND confirmation=$4
               AND opened_at + interval '10 seconds' <= clock_timestamp()
               AND opened_at + interval '10 minutes' > clock_timestamp()",
        )
        .bind(owner)
        .bind(&session)
        .bind(role)
        .bind(input.confirmation)
        .execute(&mut *tx)
        .await?;
        if accepted.rows_affected() != 1 {
            return Err(INVALID_CONFIRMATION);
        }
        let avatar_requests: Vec<Uuid> = postgres::query_scalar(
            "SELECT request_id FROM game_shared_avatar WHERE account_id=$1 AND role_id=$2",
        )
        .bind(owner)
        .bind(role)
        .fetch_all(&mut *tx)
        .await?;
        let model_requests: Vec<Uuid> = postgres::query_scalar(
            "SELECT DISTINCT request_id FROM game_job WHERE account_id=$1 AND role_id=$2 AND kind<>'push'",
        )
        .bind(owner)
        .bind(role)
        .fetch_all(&mut *tx)
        .await?;
        let retained: Vec<Uuid> = postgres::query_scalar(
            "SELECT DISTINCT (part->>'asset_id')::uuid FROM game_message msg
             CROSS JOIN LATERAL jsonb_array_elements(msg.segments) part
             WHERE msg.account_id=$1 AND msg.role_id<>$2 AND part->>'type'='sticker'
               AND part->>'asset_role_id'=$2::uuid::text",
        )
        .bind(owner)
        .bind(role)
        .fetch_all(&mut *tx)
        .await?;
        let released: Vec<Uuid> = postgres::query_scalar(
            "SELECT DISTINCT (part->>'asset_id')::uuid FROM game_message msg
             CROSS JOIN LATERAL jsonb_array_elements(msg.segments) part
             WHERE msg.account_id=$1 AND msg.role_id=$2 AND part->>'type'='sticker'
               AND part->>'asset_role_id' IS NULL",
        )
        .bind(owner)
        .bind(role)
        .fetch_all(&mut *tx)
        .await?;
        let released_role: Vec<Uuid> = postgres::query_scalar(
            "SELECT asset_id FROM game_sticker WHERE account_id=$1 AND role_id=$2
             UNION SELECT (part->>'asset_id')::uuid FROM game_message msg
                CROSS JOIN LATERAL jsonb_array_elements(msg.segments) part
                WHERE msg.account_id=$1 AND msg.role_id=$2 AND part->>'type'='sticker'
                  AND part->>'asset_role_id'=$2::uuid::text",
        )
        .bind(owner)
        .bind(role)
        .fetch_all(&mut *tx)
        .await?;
        postgres::query(
            "INSERT INTO game_deleted_role (account_id,role_id,confirmation,avatar_requests,model_requests,retained_sticker_asset_ids,released_sticker_asset_ids,released_role_sticker_asset_ids)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(owner)
        .bind(role)
        .bind(input.confirmation)
        .bind(avatar_requests)
        .bind(model_requests)
        .bind(retained)
        .bind(released)
        .bind(released_role)
        .execute(&mut *tx)
        .await?;
        postgres::query(
            "DELETE FROM game_device_task WHERE account_id=$1 AND metadata->>'role'=$2",
        )
        .bind(owner)
        .bind(role.to_string())
        .execute(&mut *tx)
        .await?;
        postgres::query("DELETE FROM game_sticker_revision WHERE account_id=$1 AND scope=$2::uuid::text")
            .bind(owner)
            .bind(role)
            .execute(&mut *tx)
            .await?;
        postgres::query("DELETE FROM game_role WHERE account_id=$1 AND role_id=$2")
            .bind(owner)
            .bind(role)
            .execute(&mut *tx)
            .await?;
    } else {
        let marker: Option<Uuid> = postgres::query_scalar(
            "SELECT confirmation FROM game_deleted_role WHERE account_id=$1 AND role_id=$2",
        )
        .bind(owner)
        .bind(role)
        .fetch_optional(&mut *tx)
        .await?;
        if marker != Some(input.confirmation) {
            return Err(NOT_FOUND);
        }
    }
    tx.commit().await?;
    let finished = tokio::time::timeout(
        std::time::Duration::from_secs(7),
        cleanup(&app, owner, role),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or(false);
    Ok(success(
        json!({"deleted":finished,"cleanup_pending":!finished}),
    ))
}

async fn cleanup(app: &App, owner: &str, role: Uuid) -> Result<bool, ApiError> {
    // Pause other attempts long enough for this bounded request. A crashed process leaves a retryable row.
    let requests: Option<(Vec<Uuid>, Vec<Uuid>, Vec<Uuid>, Vec<Uuid>, Vec<Uuid>)> = postgres::query_as(
        "UPDATE game_deleted_role SET next_cleanup_at=now()+interval '1 minute'
         WHERE account_id=$1 AND role_id=$2 AND next_cleanup_at<=now() RETURNING avatar_requests,model_requests,retained_sticker_asset_ids,released_sticker_asset_ids,released_role_sticker_asset_ids",
    )
    .bind(owner)
    .bind(role)
    .fetch_optional(&app.pool)
    .await?;
    if let Some((avatars, models, retained, released, released_role)) = requests {
        for asset in released_role
            .into_iter()
            .filter(|asset| !retained.contains(asset))
        {
            if !crate::stickers::request_cleanup(app, owner, Some(role), asset).await {
                return Ok(false);
            }
        }
        for asset in released {
            if !crate::stickers::request_cleanup(app, owner, None, asset).await {
                return Ok(false);
            }
        }
        if app
            .platform
            .purge_role(owner, role, &avatars, &models, &retained)
            .await?
        {
            postgres::query(
                "UPDATE game_deleted_role SET next_cleanup_at=NULL,avatar_requests='{}',model_requests='{}',retained_sticker_asset_ids='{}',released_sticker_asset_ids='{}',released_role_sticker_asset_ids='{}'
                 WHERE account_id=$1 AND role_id=$2",
            )
            .bind(owner)
            .bind(role)
            .execute(&app.pool)
            .await?;
            return Ok(true);
        }
    }
    let done: bool = postgres::query_scalar(
        "SELECT next_cleanup_at IS NULL FROM game_deleted_role WHERE account_id=$1 AND role_id=$2",
    )
    .bind(owner)
    .bind(role)
    .fetch_one(&app.pool)
    .await?;
    Ok(done)
}

pub async fn run(app: App, lane: crate::runtime::Lane) {
    let mut interval = tokio::time::interval(std::time::Duration::from_secs(10));
    loop {
        lane.tick();
        tokio::select! {
            _ = interval.tick() => {},
            _ = app.runtime.stopping() => return,
        }
        if crate::stickers::sweep_released(&app).await.is_err() {
            eprintln!("{}", json!({"event":"sticker_media_cleanup_pending"}));
        }
        let due: Result<Vec<(String, Uuid)>, _> = postgres::query_as(
            "SELECT account_id,role_id FROM game_deleted_role
             WHERE next_cleanup_at<=now() ORDER BY next_cleanup_at LIMIT 1",
        )
        .fetch_all(&app.pool)
        .await;
        match due {
            Ok(rows) => {
                for (owner, role) in rows {
                    if cleanup(&app, &owner, role).await.is_err() {
                        eprintln!("{}", json!({"event":"role_media_cleanup_pending"}));
                    }
                }
            }
            Err(error) => crate::metrics::database_error(&error),
        }
    }
}
