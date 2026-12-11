use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde_json::{json, Value};
use subtle::ConstantTimeEq;

use crate::{
    api::{success, ApiError, App},
    postgres,
};

pub(crate) async fn purge(
    State(app): State<App>,
    Path(owner): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let allowed = std::env::var("T2_GAME_ACCOUNT_PURGE_KEY")
        .ok()
        .filter(|key| !key.trim().is_empty())
        .zip(headers.get("X-T2-Game-Service"))
        .is_some_and(|(key, provided)| bool::from(key.as_bytes().ct_eq(provided.as_bytes())));
    if !allowed {
        return Err(ApiError(StatusCode::UNAUTHORIZED, "game_service_required"));
    }
    if owner.is_empty() || owner.len() > 64 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_account_id"));
    }
    let mut tx = app.pool.begin().await?;
    // Role-owned rows cascade, including jobs, facts, messages and media bindings.
    postgres::query("DELETE FROM game_role WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_sticker WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_sticker_revision WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_deleted_role WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_device_task WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_account_recall WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_account_change WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_account_position WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_role_card_import WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    postgres::query("DELETE FROM game_sticker_release WHERE account_id=$1")
        .bind(&owner)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    app.platform.clear_account_cache(&owner)?;
    Ok(success(
        json!({"account_id":owner,"purged":true,"database_cleared":true,"cache_cleared":true}),
    ))
}
