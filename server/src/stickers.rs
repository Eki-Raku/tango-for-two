use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, Method, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    postgres::{self, PgConnection},
    store::JobScope,
};

const MISSING: ApiError = ApiError(StatusCode::NOT_FOUND, "sticker_not_found");
const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "invalid_sticker");
const CHANGED: ApiError = ApiError(StatusCode::CONFLICT, "sticker_library_changed");

pub(crate) async fn message_segment(
    db: &mut PgConnection,
    scope: &JobScope,
    id: Uuid,
) -> Result<Value, ApiError> {
    postgres::query_scalar(
        "SELECT jsonb_build_object('type','sticker','sticker_id',sticker_id,'asset_id',asset_id,
                 'label',label,'mime_type',mime_type,'asset_role_id',role_id,'delay_seconds',0)
         FROM game_sticker WHERE account_id=$1 AND sticker_id=$2 AND (role_id IS NULL OR role_id=$3) FOR SHARE",
    ).bind(&scope.account_id).bind(id).bind(scope.role_id).fetch_optional(db).await?.ok_or(MISSING)
}

fn library(role: Option<Uuid>) -> String {
    role.map_or_else(|| "account".into(), |role| role.to_string())
}

fn permission(role: Option<Uuid>, write: bool) -> &'static str {
    match (role.is_some(), write) {
        (true, true) => "roles.stickers.manage",
        (true, false) => "roles.stickers.view",
        (false, true) => "chat.stickers.manage",
        (false, false) => "chat.stickers.view",
    }
}

async fn check_role(
    db: &mut PgConnection,
    owner: &str,
    role: Option<Uuid>,
) -> Result<(), ApiError> {
    if let Some(role) = role {
        let found: Option<Uuid> = postgres::query_scalar(
            "SELECT role_id FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
        ).bind(owner).bind(role).fetch_optional(db).await?;
        if found.is_none() {
            return Err(ApiError(StatusCode::NOT_FOUND, "role_not_found"));
        }
    }
    Ok(())
}

async fn list(app: App, headers: HeaderMap, role: Option<Uuid>) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &[permission(role, false)]).await?;
    let result = postgres::query_scalar(
        "SELECT jsonb_build_object('revision',coalesce((SELECT revision FROM game_sticker_revision
                 WHERE account_id=$1 AND scope=$3),0),
                 'items',coalesce((SELECT jsonb_agg(to_jsonb(item)-'account_id' ORDER BY display_order,sticker_id)
                 FROM game_sticker item WHERE account_id=$1 AND role_id IS NOT DISTINCT FROM $2),'[]'::jsonb))
         WHERE $2::uuid IS NULL OR EXISTS(SELECT 1 FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL)",
    ).bind(&user.account_id).bind(role).bind(library(role)).fetch_optional(&app.pool).await?.ok_or(MISSING)?;
    Ok(success(result))
}

pub(crate) async fn account_list(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    list(app, headers, None).await
}

pub(crate) async fn role_list(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    list(app, headers, Some(role)).await
}

async fn revision(db: &mut PgConnection, owner: &str, scope: &str) -> Result<i64, ApiError> {
    postgres::query(
        "INSERT INTO game_sticker_revision(account_id,scope) VALUES($1,$2) ON CONFLICT DO NOTHING",
    )
    .bind(owner)
    .bind(scope)
    .execute(&mut *db)
    .await?;
    Ok(postgres::query_scalar(
        "SELECT revision FROM game_sticker_revision WHERE account_id=$1 AND scope=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(scope)
    .fetch_one(db)
    .await?)
}

async fn bump(db: &mut PgConnection, owner: &str, scope: &str) -> Result<i64, ApiError> {
    Ok(postgres::query_scalar("UPDATE game_sticker_revision SET revision=revision+1 WHERE account_id=$1 AND scope=$2 RETURNING revision")
        .bind(owner).bind(scope).fetch_one(db).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Upload {
    media_type: String,
    size: i64,
    sha256: String,
    label: String,
    expected_revision: i64,
    source_type: Option<String>,
    emotion_key: Option<String>,
    intent_key: Option<String>,
    intensity: Option<f64>,
    usage_notes: Option<String>,
}

fn valid_label(label: &str) -> bool {
    !label.trim().is_empty() && label.chars().count() <= 120 && crate::api::valid_text(label)
}

async fn upload(
    app: App,
    headers: HeaderMap,
    role: Option<Uuid>,
    id: Uuid,
    method: Method,
    body: Upload,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &[permission(role, true)]).await?;
    if !valid_label(&body.label)
        || !(1..=5_242_880).contains(&body.size)
        || !matches!(
            body.media_type.as_str(),
            "image/jpeg" | "image/png" | "image/gif" | "image/webp"
        )
        || !t2_rules::content::is_sha256_digest(&body.sha256)
    {
        return Err(INVALID);
    }
    let metadata = [
        (body.source_type.as_deref(), 80),
        (body.emotion_key.as_deref(), 80),
        (body.intent_key.as_deref(), 80),
        (body.usage_notes.as_deref(), 400),
    ];
    if metadata.iter().any(|(value, limit)| {
        value.is_some_and(|text| {
            role.is_none() || !crate::api::valid_text(text) || text.chars().count() > *limit
        })
    }) || body
        .intensity
        .is_some_and(|value| role.is_none() || !(0.0..=1.0).contains(&value))
    {
        return Err(INVALID);
    }
    let owner = &user.account_id;
    let scope = library(role);
    let mut tx = app.pool.begin().await?;
    check_role(&mut tx, owner, role).await?;
    let current = revision(&mut tx, owner, &scope).await?;
    let (existing, total, next_order): (Option<Value>, i64, i32) = postgres::query_as(
        "SELECT (SELECT to_jsonb(item)-'account_id' FROM game_sticker item
                   WHERE account_id=$1 AND role_id IS NOT DISTINCT FROM $2 AND sha256=$3),
                count(*),coalesce(max(display_order)+1,0)
         FROM game_sticker WHERE account_id=$1 AND role_id IS NOT DISTINCT FROM $2",
    )
    .bind(owner)
    .bind(role)
    .bind(&body.sha256)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(item) = existing {
        return Ok(success(
            json!({"ready":true,"revision":current,"item":item}),
        ));
    }
    if total >= 48 {
        return Err(ApiError(StatusCode::CONFLICT, "sticker_library_full"));
    }
    if current != body.expected_revision {
        return Err(CHANGED);
    }
    let response = app
        .platform
        .private_media(
            method.clone(),
            Some(token),
            role,
            &format!("sticker-uploads/{id}"),
            &[],
            (method == Method::POST).then(|| {
                json!({
                    "media_type":body.media_type,"size":body.size,"sha256":body.sha256
                })
            }),
        )
        .await?;
    if response["ready"] != true {
        return Ok(success(response));
    }
    let asset = response["asset_id"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .filter(|_| {
            response["media_type"] == body.media_type
                && response["size"] == body.size
                && response["sha256"] == body.sha256
        })
        .ok_or(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "invalid_sticker_asset",
        ))?;
    let item: Value = postgres::query_scalar(
        "INSERT INTO game_sticker(account_id,role_id,sticker_id,asset_id,label,mime_type,sha256,size_bytes,display_order,
                source_type,emotion_key,intent_key,intensity,usage_notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING to_jsonb(game_sticker)-'account_id'",
    ).bind(owner).bind(role).bind(id).bind(asset).bind(body.label.trim()).bind(&body.media_type).bind(&body.sha256)
      .bind(body.size).bind(next_order).bind(body.source_type.as_deref().unwrap_or("upload"))
      .bind(body.emotion_key).bind(body.intent_key).bind(body.intensity).bind(body.usage_notes).fetch_one(&mut *tx).await?;
    let next = bump(&mut tx, owner, &scope).await?;
    tx.commit().await?;
    Ok(success(json!({"ready":true,"revision":next,"item":item})))
}

pub(crate) async fn account_upload(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    method: Method,
    Json(body): Json<Upload>,
) -> Result<Json<Value>, ApiError> {
    upload(app, headers, None, id, method, body).await
}

pub(crate) async fn role_upload(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, id)): Path<(Uuid, Uuid)>,
    method: Method,
    Json(body): Json<Upload>,
) -> Result<Json<Value>, ApiError> {
    upload(app, headers, Some(role), id, method, body).await
}

#[derive(Deserialize)]
pub(crate) struct Edit {
    expected_revision: i64,
    label: Option<String>,
}

async fn edit(
    app: App,
    headers: HeaderMap,
    role: Option<Uuid>,
    sticker: Uuid,
    body: Edit,
    delete: bool,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &[permission(role, true)]).await?;
    let owner = &user.account_id;
    let scope = library(role);
    let mut tx = app.pool.begin().await?;
    check_role(&mut tx, owner, role).await?;
    if revision(&mut tx, owner, &scope).await? != body.expected_revision {
        return Err(CHANGED);
    }
    let asset: Option<Uuid> = if delete {
        postgres::query_scalar("DELETE FROM game_sticker WHERE account_id=$1 AND role_id IS NOT DISTINCT FROM $2 AND sticker_id=$3 RETURNING asset_id")
            .bind(owner).bind(role).bind(sticker).fetch_optional(&mut *tx).await?
    } else {
        let label = body
            .label
            .as_deref()
            .filter(|label| valid_label(label))
            .ok_or(INVALID)?;
        postgres::query_scalar("UPDATE game_sticker SET label=$4 WHERE account_id=$1 AND role_id IS NOT DISTINCT FROM $2 AND sticker_id=$3 RETURNING asset_id")
            .bind(owner).bind(role).bind(sticker).bind(label.trim()).fetch_optional(&mut *tx).await?
    };
    let asset = asset.ok_or(MISSING)?;
    let next = bump(&mut tx, owner, &scope).await?;
    if delete {
        postgres::query("INSERT INTO game_sticker_release(account_id,scope,asset_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(owner).bind(&scope).bind(asset).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(success(json!({"revision":next})))
}

pub(crate) async fn account_edit(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    method: Method,
    Json(body): Json<Edit>,
) -> Result<Json<Value>, ApiError> {
    edit(app, headers, None, id, body, method == Method::DELETE).await
}
pub(crate) async fn role_edit(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, id)): Path<(Uuid, Uuid)>,
    method: Method,
    Json(body): Json<Edit>,
) -> Result<Json<Value>, ApiError> {
    edit(app, headers, Some(role), id, body, method == Method::DELETE).await
}

#[derive(Deserialize)]
pub(crate) struct Order {
    expected_revision: i64,
    sticker_ids: Vec<Uuid>,
}

pub(crate) async fn reorder(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(body): Json<Order>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &[permission(Some(role), true)]).await?;
    let owner = &user.account_id;
    let scope = library(Some(role));
    let mut tx = app.pool.begin().await?;
    check_role(&mut tx, owner, Some(role)).await?;
    let current = revision(&mut tx, owner, &scope).await?;
    if current != body.expected_revision {
        return Err(CHANGED);
    }
    let stored: Vec<Uuid> = postgres::query_scalar(
        "SELECT sticker_id FROM game_sticker WHERE account_id=$1 AND role_id=$2",
    )
    .bind(owner)
    .bind(role)
    .fetch_all(&mut *tx)
    .await?;
    let provided: std::collections::HashSet<_> = body.sticker_ids.iter().collect();
    if provided.len() != body.sticker_ids.len()
        || stored.len() != provided.len()
        || !stored.iter().all(|id| provided.contains(id))
    {
        return Err(INVALID);
    }
    postgres::query(
        "UPDATE game_sticker item SET display_order=ordered.position-1
         FROM unnest($3::uuid[]) WITH ORDINALITY AS ordered(id,position)
         WHERE item.account_id=$1 AND item.role_id=$2 AND item.sticker_id=ordered.id",
    )
    .bind(owner)
    .bind(role)
    .bind(body.sticker_ids)
    .execute(&mut *tx)
    .await?;
    let next = bump(&mut tx, owner, &scope).await?;
    tx.commit().await?;
    Ok(success(json!({"revision":next})))
}

pub(crate) async fn request_cleanup(
    app: &App,
    owner: &str,
    role: Option<Uuid>,
    asset: Uuid,
) -> bool {
    app.platform
        .private_media(
            Method::DELETE,
            None,
            role,
            &format!("sticker-assets/{asset}"),
            &[],
            Some(json!({"account_id":owner})),
        )
        .await
        .is_ok_and(|data| data["scheduled"] == true)
}

pub(crate) async fn sweep_released(app: &App) -> Result<(), ApiError> {
    let mut tx = app.pool.begin().await?;
    let due:Option<(String,String,Uuid)>=postgres::query_as(
        "WITH due AS (SELECT account_id,scope,asset_id FROM game_sticker_release
             WHERE next_attempt_at<=now() ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
         UPDATE game_sticker_release release SET next_attempt_at=now()+interval '1 minute'
         FROM due WHERE release.account_id=due.account_id AND release.scope=due.scope AND release.asset_id=due.asset_id
         RETURNING release.account_id,release.scope,release.asset_id",
    ).fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    if let Some((owner, scope, asset)) = due {
        let role = if scope == "account" {
            None
        } else {
            Some(Uuid::parse_str(&scope).map_err(|_| INVALID)?)
        };
        if request_cleanup(app, &owner, role, asset).await {
            postgres::query(
                "DELETE FROM game_sticker_release WHERE account_id=$1 AND scope=$2 AND asset_id=$3",
            )
            .bind(owner)
            .bind(scope)
            .bind(asset)
            .execute(&app.pool)
            .await?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct HistoryAsset {
    message_role_id: Option<Uuid>,
    cursor: Option<i64>,
}

async fn download(
    app: App,
    headers: HeaderMap,
    role: Option<Uuid>,
    asset: Uuid,
    query: HistoryAsset,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(
        &app,
        &headers,
        &[if query.cursor.is_some() {
            "chat.view"
        } else {
            permission(role, false)
        }],
    )
    .await?;
    let mut params = Vec::new();
    let allowed: bool = match (query.message_role_id, query.cursor) {
        (None,None) => postgres::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM game_sticker item LEFT JOIN game_role role USING(account_id,role_id)
             WHERE item.account_id=$1 AND item.role_id IS NOT DISTINCT FROM $2 AND item.asset_id=$3 AND role.archived_at IS NULL)",
        ).bind(&user.account_id).bind(role).bind(asset).fetch_one(&app.pool).await?,
        (Some(message_role),Some(cursor)) => {
            params.push(("message_role_id",message_role.to_string()));
            params.push(("cursor",cursor.to_string()));
            postgres::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM game_message msg JOIN game_role role USING(account_id,role_id)
                 CROSS JOIN LATERAL jsonb_array_elements(msg.segments) segment
                 WHERE msg.account_id=$1 AND msg.role_id=$2 AND msg.cursor=$3 AND role.archived_at IS NULL
                 AND segment->>'type'='sticker' AND segment->>'asset_id'=$4
                 AND segment->>'asset_role_id' IS NOT DISTINCT FROM $5::text)",
            ).bind(&user.account_id).bind(message_role).bind(cursor).bind(asset.to_string())
                .bind(role.map(|id|id.to_string())).fetch_one(&app.pool).await?
        }
        _ => return Err(INVALID),
    };
    if !allowed {
        return Err(MISSING);
    }
    Ok(success(
        app.platform
            .private_media(
                Method::GET,
                Some(token),
                role,
                &format!("sticker-assets/{asset}/download"),
                &params,
                None,
            )
            .await?,
    ))
}

pub(crate) async fn account_download(
    State(app): State<App>,
    headers: HeaderMap,
    Path(asset): Path<Uuid>,
    Query(query): Query<HistoryAsset>,
) -> Result<Json<Value>, ApiError> {
    download(app, headers, None, asset, query).await
}

pub(crate) async fn role_download(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, asset)): Path<(Uuid, Uuid)>,
    Query(query): Query<HistoryAsset>,
) -> Result<Json<Value>, ApiError> {
    download(app, headers, Some(role), asset, query).await
}
