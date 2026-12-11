//! Images selected by the player, scoped to one account and shared role.
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    postgres::{self, PgConnection},
};

pub(crate) const MAX_ENCODED: usize = 768 * 1024;
const MAX_IMAGES: usize = 3;

type References = Vec<(String, Vec<u8>)>;

pub(crate) fn decode_all(input: &[String]) -> Result<References, ApiError> {
    if input.len() > MAX_IMAGES {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "too_many_avatar_references",
        ));
    }
    let mut images = Vec::new();
    for raw in input {
        if raw.len() > MAX_ENCODED {
            return Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                "avatar_reference_too_large",
            ));
        }
        let bytes = STANDARD
            .decode(raw)
            .ok()
            .filter(|bytes| {
                bytes.starts_with(&[0xff, 0xd8, 0xff]) && bytes.ends_with(&[0xff, 0xd9])
            })
            .ok_or(ApiError(
                StatusCode::BAD_REQUEST,
                "invalid_avatar_reference",
            ))?;
        let id = format!("{:x}", Sha256::digest(&bytes));
        if !images.iter().any(|(saved, _)| saved == &id) {
            images.push((id, bytes));
        }
    }
    Ok(images)
}

pub(crate) async fn save(
    connection: &mut PgConnection,
    owner: &str,
    role: Uuid,
    images: References,
) -> Result<(), ApiError> {
    for (digest, jpeg) in images {
        postgres::query(
            "INSERT INTO game_role_reference (account_id,role_id,digest,jpeg) VALUES ($1,$2,$3,$4)
             ON CONFLICT DO NOTHING",
        )
        .bind(owner)
        .bind(role)
        .bind(digest)
        .bind(jpeg)
        .execute(&mut *connection)
        .await?;
    }
    Ok(())
}

pub(crate) async fn for_generation(
    connection: &mut PgConnection,
    owner: &str,
    role: Uuid,
) -> Result<Vec<String>, ApiError> {
    let images: Vec<Vec<u8>> = postgres::query_scalar(
        "SELECT jpeg FROM game_role_reference WHERE account_id=$1 AND role_id=$2 ORDER BY position",
    )
    .bind(owner)
    .bind(role)
    .fetch_all(connection)
    .await?;
    Ok(images
        .into_iter()
        .map(|jpeg| STANDARD.encode(jpeg))
        .collect())
}

async fn lock_role(connection: &mut PgConnection, owner: &str, role: Uuid) -> Result<(), ApiError> {
    postgres::query_scalar::<_, Uuid>(
        "SELECT role_id FROM game_role WHERE account_id=$1 AND role_id=$2
         AND native_shared AND archived_at IS NULL FOR UPDATE",
    )
    .bind(owner)
    .bind(role)
    .fetch_optional(connection)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    Ok(())
}

async fn ids(
    connection: &mut PgConnection,
    owner: &str,
    role: Uuid,
) -> Result<Vec<String>, ApiError> {
    Ok(postgres::query_scalar(
        "SELECT digest FROM game_role_reference WHERE account_id=$1 AND role_id=$2 ORDER BY position",
    ).bind(owner).bind(role).fetch_all(connection).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Upload {
    jpeg: String,
}

pub(crate) async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    let items: Vec<String> = postgres::query_scalar(
        "SELECT coalesce(array_agg(ref.digest ORDER BY ref.position)
             FILTER (WHERE ref.digest IS NOT NULL),'{}')
         FROM game_role role LEFT JOIN game_role_reference ref USING (account_id,role_id)
         WHERE role.account_id=$1 AND role.role_id=$2 AND role.native_shared AND role.archived_at IS NULL
         GROUP BY role.account_id,role.role_id",
    )
    .bind(&user.account_id).bind(role).fetch_optional(&app.pool).await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    Ok(success(json!(items)))
}

pub(crate) async fn add(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(upload): Json<Upload>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let images = decode_all(&[upload.jpeg])?;
    let mut tx = app.pool.begin().await?;
    lock_role(&mut tx, &user.account_id, role).await?;
    let existing = ids(&mut tx, &user.account_id, role).await?;
    if existing.len() >= MAX_IMAGES && !existing.contains(&images[0].0) {
        return Err(ApiError(StatusCode::CONFLICT, "too_many_avatar_references"));
    }
    save(&mut tx, &user.account_id, role, images).await?;
    let result = ids(&mut tx, &user.account_id, role).await?;
    tx.commit().await?;
    Ok(success(json!(result)))
}

fn validate_digest(digest: &str) -> Result<(), ApiError> {
    if !t2_rules::content::is_sha256_digest(digest) {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "avatar_reference_not_found",
        ));
    }
    Ok(())
}

pub(crate) async fn read(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, digest)): Path<(Uuid, String)>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    validate_digest(&digest)?;
    let jpeg: Vec<u8> = postgres::query_scalar(
        "SELECT ref.jpeg FROM game_role_reference ref JOIN game_role role USING(account_id,role_id)
         WHERE account_id=$1 AND role_id=$2 AND digest=$3 AND role.archived_at IS NULL",
    )
    .bind(&user.account_id)
    .bind(role)
    .bind(digest)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(
        StatusCode::NOT_FOUND,
        "avatar_reference_not_found",
    ))?;
    Ok(success(
        json!({"mime_type":"image/jpeg","content":STANDARD.encode(jpeg)}),
    ))
}

pub(crate) async fn remove(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, digest)): Path<(Uuid, String)>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    validate_digest(&digest)?;
    let mut tx = app.pool.begin().await?;
    lock_role(&mut tx, &user.account_id, role).await?;
    postgres::query(
        "DELETE FROM game_role_reference WHERE account_id=$1 AND role_id=$2 AND digest=$3",
    )
    .bind(&user.account_id)
    .bind(role)
    .bind(digest)
    .execute(&mut *tx)
    .await?;
    let result = ids(&mut tx, &user.account_id, role).await?;
    tx.commit().await?;
    Ok(success(json!(result)))
}

#[cfg(test)]
mod shared_rules_matrix {
    use super::*;

    #[test]
    fn shared_rules_reference_keys() {
        let mut observations = Vec::new();
        for length in [0, 63, 64, 65] {
            for symbol in ['a', 'f', '0', '9', 'A', 'g', '.', '角'] {
                let input = symbol.to_string().repeat(length);
                let result = validate_digest(&input);
                let accepted = length == 64 && matches!(symbol, 'a' | 'f' | '0' | '9');
                assert_eq!(result.is_ok(), accepted);
                if let Err(ApiError(code, reason)) = result {
                    assert_eq!((code, reason), (StatusCode::NOT_FOUND, "avatar_reference_not_found"));
                }
                observations.push(accepted);
            }
        }
        println!("SHARED_RULES reference-keys: {}", json!(observations));
    }
}
