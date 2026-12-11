//! Durable account-owned avatar requests with one active request per role.
use axum::{
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    postgres::{PgRow, Row},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Start {
    request_id: Uuid,
    media_revision: i32,
    profile_revision: i32,
}

pub(crate) fn describe(row: &PgRow) -> Result<Value, ApiError> {
    let id: Uuid = row.try_get("request_id")?;
    let state: String = row.try_get("state")?;
    let detail: Option<String> = row.try_get("detail")?;
    let started: jiff_sqlx::Timestamp = row.try_get("created_at")?;
    let finished: Option<jiff_sqlx::Timestamp> = row.try_get("finished_at")?;
    let (status, phase) = match state.as_str() {
        "pending" => ("pending", "queued"),
        "running" => ("running", "generating"),
        "saving" => ("running", "saving"),
        "succeeded" => ("succeeded", "done"),
        "cancelled" => (
            "cancelled",
            match detail.as_deref() {
                Some("cancel_unsent") => "cancel_unsent",
                Some("cancel_sent") => "cancel_sent",
                _ => "cancel_sync",
            },
        ),
        _ => ("failed", "not_applied"),
    };
    Ok(
        json!({"task_id":id.simple().to_string(), "kind":"avatar", "state":status, "phase":phase,
          "started_at_ms":started.to_jiff().as_millisecond(),
          "finished_at_ms":finished.map(|value| value.to_jiff().as_millisecond()),
          "application_status":if state == "succeeded" { "applied" } else if status == "pending" || status == "running" {
              "pending"
          } else { "not_applied" },
          "error_message": match state.as_str() {
              "uncertain" => Some("原头像请求结果尚未确认"),
              "failed" if detail.as_deref() == Some("rejected") => Some("头像请求未被服务接受"),
              "failed" => Some("头像未应用，请核对原请求记录"),
              _ => None,
          }
        }),
    )
}

async fn task(
    app: &App,
    owner: &str,
    role: Uuid,
    request: Option<Uuid>,
) -> Result<Option<PgRow>, ApiError> {
    Ok(crate::postgres::query(
        "SELECT * FROM game_shared_avatar WHERE account_id=$1 AND role_id=$2
         AND ($3::uuid IS NULL OR request_id=$3) ORDER BY created_at DESC,request_id DESC LIMIT 1",
    )
    .bind(owner)
    .bind(role)
    .bind(request)
    .fetch_optional(&app.pool)
    .await?)
}

async fn read_role(app: &App, owner: &str, role: Uuid) -> Result<(i32, Option<Uuid>), ApiError> {
    crate::postgres::query_as(
        "SELECT grant_revision, avatar_asset_id FROM game_role WHERE account_id=$1 AND role_id=$2
           AND native_shared AND archived_at IS NULL",
    )
    .bind(owner)
    .bind(role)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))
}

pub(crate) async fn start(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(start): Json<Start>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let owner = user.account_id;
    let mut tx = app.pool.begin().await?;
    let row = crate::postgres::query(
        "SELECT name, profile, media_revision, profile_revision, grant_revision FROM game_role
         WHERE account_id=$1 AND role_id=$2 AND native_shared AND archived_at IS NULL FOR UPDATE",
    )
    .bind(&owner)
    .bind(role)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    let prior = crate::postgres::query(
        "SELECT * FROM game_shared_avatar WHERE account_id=$1 AND role_id=$2
           AND (request_id=$3 OR state IN ('pending','running','saving','uncertain'))
           ORDER BY (request_id=$3) DESC LIMIT 1",
    )
    .bind(&owner)
    .bind(role)
    .bind(start.request_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(saved) = prior {
        return Ok(success(describe(&saved)?));
    }
    let (frozen, references) = {
        if start.media_revision != row.try_get::<i32, _>("media_revision")?
            || start.profile_revision != row.try_get::<i32, _>("profile_revision")?
        {
            return Err(ApiError(StatusCode::CONFLICT, "role_media_changed"));
        }
        let name: String = row.try_get("name")?;
        let profile: Value = row.try_get("profile")?;
        let prompt = format!(
            "单人角色头肩肖像，角色：{name}（作品：{}），外貌特征：{}。构图居中、背景简洁干净、无文字水印，突出五官神态与服饰质感。",
            profile["source_work"].as_str().unwrap_or_default(),
            profile["appearance"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .or_else(|| profile["background"].as_str())
                .unwrap_or_default()
        );
        let references = crate::shared_reference::for_generation(&mut tx, &owner, role).await?;
        let saved = crate::postgres::query(
            "INSERT INTO game_shared_avatar(account_id,role_id,request_id,media_revision,profile_revision,grant_revision,prompt,state)
             VALUES($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *",
        ).bind(&owner).bind(role).bind(start.request_id).bind(start.media_revision).bind(start.profile_revision)
            .bind(row.try_get::<i32,_>("grant_revision")?).bind(prompt).fetch_one(&mut *tx).await?;
        (saved, references)
    };
    tx.commit().await?;
    let request_id: Uuid = frozen.try_get("request_id")?;
    if frozen.try_get::<String, _>("state")? == "pending" {
        let grant = frozen.try_get::<i32, _>("grant_revision")?;
        let body = json!({"prompt":frozen.try_get::<String,_>("prompt")?, "references":references});
        let posted = app
            .platform
            .shared_avatar(
                Method::POST,
                token,
                (&owner, role, request_id),
                grant,
                None,
                Some(&body),
            )
            .await;
        match posted {
            Ok(receipt) => update_receipt(&app, &owner, role, request_id, &receipt).await?,
            Err(error) => {
                let rejected = matches!(
                    error.status,
                    Some(
                        StatusCode::BAD_REQUEST
                            | StatusCode::UNAUTHORIZED
                            | StatusCode::FORBIDDEN
                            | StatusCode::NOT_FOUND
                            | StatusCode::CONFLICT
                            | StatusCode::UNPROCESSABLE_ENTITY
                    )
                );
                update_state(
                    &app,
                    &owner,
                    role,
                    request_id,
                    if rejected { "failed" } else { "uncertain" },
                    rejected.then_some("rejected"),
                )
                .await?;
            }
        }
    }
    let row = task(&app, &owner, role, Some(request_id))
        .await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "avatar_not_found"))?;
    Ok(success(describe(&row)?))
}

pub(crate) async fn status(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.view"]).await?;
    let owner = user.account_id;
    read_role(&app, &owner, role).await?;
    let Some(row) = task(&app, &owner, role, None).await? else {
        return Ok(success(json!([])));
    };
    let request: Uuid = row.try_get("request_id")?;
    let stage: String = row.try_get("state")?;
    if matches!(
        stage.as_str(),
        "pending" | "running" | "saving" | "uncertain"
    ) {
        let grant: i32 = row.try_get("grant_revision")?;
        let result = app
            .platform
            .shared_avatar(
                Method::GET,
                token,
                (&owner, role, request),
                grant,
                None,
                None,
            )
            .await;
        if let Ok(result) = result {
            update_receipt(&app, &owner, role, request, &result).await?;
        }
    }
    let saved = task(&app, &owner, role, Some(request))
        .await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "avatar_not_found"))?;
    Ok(success(json!([describe(&saved)?])))
}

async fn update_receipt(
    app: &App,
    owner: &str,
    role: Uuid,
    request: Uuid,
    data: &Value,
) -> Result<(), ApiError> {
    let (state, detail) = match data["status"].as_str() {
        Some("succeeded") if data["asset_id"] == json!(request) => {
            return apply(app, owner, role, request).await
        }
        Some("saving") => ("saving", None),
        Some("failed") if data["cancelled"] == true => ("cancelled", Some(cancel_detail(data))),
        Some("failed") => ("failed", None),
        Some("uncertain") => ("uncertain", None),
        Some("started") if data["phase"] == "queued" => ("pending", None),
        Some("started") => ("running", None),
        _ => return Ok(()),
    };
    update_state(app, owner, role, request, state, detail).await
}

async fn update_state(
    app: &App,
    owner: &str,
    role: Uuid,
    request: Uuid,
    state: &str,
    detail: Option<&str>,
) -> Result<(), ApiError> {
    crate::postgres::query(
        "UPDATE game_shared_avatar SET state=$4,detail=$5,
          finished_at=CASE WHEN $4 IN ('failed','cancelled') THEN now() ELSE NULL END
         WHERE account_id=$1 AND role_id=$2 AND request_id=$3
           AND state IN ('pending','running','saving','uncertain')",
    )
    .bind(owner)
    .bind(role)
    .bind(request)
    .bind(state)
    .bind(detail)
    .execute(&app.pool)
    .await?;
    Ok(())
}

fn cancel_detail(data: &Value) -> &'static str {
    let confirmed_unsent = data["cancelled"] == true && data["may_have_been_billed"] == false;
    t2_rules::model_receipt::avatar_cancel_phase(Some(!confirmed_unsent))
}

async fn apply(app: &App, owner: &str, role: Uuid, request: Uuid) -> Result<(), ApiError> {
    let mut tx = app.pool.begin().await?;
    crate::postgres::query("SELECT 1 FROM game_role WHERE account_id=$1 AND role_id=$2 FOR UPDATE")
        .bind(owner)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    crate::postgres::query(
        "SELECT 1 FROM game_shared_avatar WHERE account_id=$1 AND role_id=$2 AND request_id=$3 FOR UPDATE",
    )
    .bind(owner)
    .bind(role)
    .bind(request)
    .execute(&mut *tx)
    .await?;
    let changed = crate::postgres::query(
        "UPDATE game_role role SET avatar_asset_id=task.request_id, media_revision=role.media_revision+1
         FROM game_shared_avatar task WHERE role.account_id=$1 AND role.role_id=$2 AND role.archived_at IS NULL
           AND task.account_id=role.account_id AND task.role_id=role.role_id AND task.request_id=$3
           AND task.state IN ('pending','running','saving','uncertain') AND role.media_revision=task.media_revision
           AND role.profile_revision=task.profile_revision AND role.grant_revision=task.grant_revision",
    ).bind(owner).bind(role).bind(request).execute(&mut *tx).await?;
    crate::postgres::query(
        "UPDATE game_shared_avatar SET state=CASE WHEN $4 THEN 'succeeded' ELSE 'failed' END,finished_at=now()
         WHERE account_id=$1 AND role_id=$2 AND request_id=$3 AND state IN ('pending','running','saving','uncertain')",
    ).bind(owner).bind(role).bind(request).bind(changed.rows_affected()==1).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Path(request): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let owner = user.account_id;
    let row = crate::postgres::query(
        "UPDATE game_shared_avatar SET state='cancelled',finished_at=coalesce(finished_at,now()) WHERE account_id=$1 AND request_id=$2
           AND state IN ('pending','running','saving','uncertain','cancelled') RETURNING *",
    )
    .bind(&owner)
    .bind(request)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "avatar_not_found"))?;
    let role: Uuid = row.try_get("role_id")?;
    let grant: i32 = row.try_get("grant_revision")?;
    let result = app
        .platform
        .shared_avatar(
            Method::DELETE,
            token,
            (&owner, role, request),
            grant,
            None,
            None,
        )
        .await;
    if let Ok(data) = result {
        crate::postgres::query(
            "UPDATE game_shared_avatar SET detail=$4 WHERE account_id=$1 AND role_id=$2 AND request_id=$3
             AND state='cancelled'",
        ).bind(&owner).bind(role).bind(request).bind(cancel_detail(&data)).execute(&app.pool).await?;
    }
    let row = task(&app, &owner, role, Some(request))
        .await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "avatar_not_found"))?;
    Ok(success(describe(&row)?))
}

pub(crate) const CROP_BODY_LIMIT: usize = 25 * 1024 * 1024;
const ORIGINAL_LIMIT: usize = 16 * 1024 * 1024;
const PORTRAIT_LIMIT: usize = 1536 * 1024;
const THUMBNAIL_LIMIT: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SaveCrops {
    operation_id: Uuid,
    media_revision: i32,
    original_asset_id: Option<Uuid>,
    original: Option<String>,
    portrait: String,
    thumbnail: String,
}

fn valid_encoded(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.len() <= limit.div_ceil(3) * 4
}

pub(crate) async fn save_crops(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(input): Json<SaveCrops>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let owner = user.account_id;
    if input.operation_id.is_nil()
        || input.media_revision < 0
        || input.original.is_some() == input.original_asset_id.is_some()
        || !valid_encoded(&input.portrait, PORTRAIT_LIMIT)
        || !valid_encoded(&input.thumbnail, THUMBNAIL_LIMIT)
        || input
            .original
            .as_ref()
            .is_some_and(|image| !valid_encoded(image, ORIGINAL_LIMIT))
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_avatar_crop"));
    }
    let body = json!({"source":input.original_asset_id,"original":input.original,
        "portrait":input.portrait,"thumbnail":input.thumbnail});
    let mut hash = Sha256::new();
    hash.update(role.as_bytes());
    hash.update(owner.as_bytes());
    hash.update(input.operation_id.as_bytes());
    hash.update(input.media_revision.to_be_bytes());
    for key in ["source", "original", "portrait", "thumbnail"] {
        let part = body[key].as_str().unwrap_or_default();
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    let asset = Uuid::new_v5(&Uuid::NAMESPACE_OID, &hash.finalize());

    // Serialize with generation and writes from other devices. The role references
    // a new version only after the authority has registered the complete bundle.
    let mut tx = app.pool.begin().await?;
    let (revision, current, grant): (i32, Option<Uuid>, i32) = crate::postgres::query_as(
        "SELECT media_revision, avatar_asset_id, grant_revision FROM game_role
         WHERE account_id=$1 AND role_id=$2 AND native_shared AND archived_at IS NULL FOR UPDATE",
    )
    .bind(&owner)
    .bind(role)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    if current == Some(asset) {
        tx.commit().await?;
        return Ok(success(json!({"asset_id":asset,"media_revision":revision})));
    }
    if revision != input.media_revision
        || input
            .original_asset_id
            .is_some_and(|source| current != Some(source))
    {
        return Err(ApiError(StatusCode::CONFLICT, "avatar_media_changed"));
    }

    let uploaded = app
        .platform
        .save_avatar_crops(token, role, asset, grant, &body)
        .await?;
    if uploaded["asset_id"] != json!(asset) {
        return Err(ApiError(
            StatusCode::BAD_GATEWAY,
            "avatar_crops_unconfirmed",
        ));
    }
    let revision: i32 = crate::postgres::query_scalar(
        "UPDATE game_role SET avatar_asset_id=$3,media_revision=media_revision+1
         WHERE account_id=$1 AND role_id=$2 RETURNING media_revision",
    )
    .bind(&owner)
    .bind(role)
    .bind(asset)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(success(json!({"asset_id":asset,"media_revision":revision})))
}

pub(crate) async fn download(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, asset, variant)): Path<(Uuid, Uuid, String)>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.view"]).await?;
    let owner = user.account_id;
    let (revision, current) = read_role(&app, &owner, role).await?;
    let variant = match variant.as_str() {
        "original" => "original",
        "portrait" => "portrait",
        "thumbnail" => "thumbnail",
        _ => return Err(ApiError(StatusCode::NOT_FOUND, "avatar_variant_not_found")),
    };
    if current != Some(asset) {
        return Err(ApiError(StatusCode::NOT_FOUND, "avatar_not_found"));
    }
    let result = app
        .platform
        .shared_avatar(
            Method::GET,
            token,
            (&owner, role, asset),
            revision,
            Some(variant),
            None,
        )
        .await?;
    Ok(success(result))
}

#[cfg(test)]
mod shared_rules_matrix {
    use super::*;

    #[test]
    fn shared_rules_avatar_cancellation_receipt() {
        let mut observations = Vec::new();
        for cancelled in [json!(null), json!(false), json!(true), json!("true")] {
            for billed in [json!(null), json!(false), json!(true), json!(0)] {
                let receipt = json!({"cancelled":cancelled,"may_have_been_billed":billed});
                let phase = cancel_detail(&receipt);
                let expected = if cancelled == json!(true) && billed == json!(false) {
                    "cancel_unsent"
                } else {
                    "cancel_sent"
                };
                assert_eq!(phase, expected);
                observations.push(phase);
            }
        }
        println!("SHARED_RULES server-avatar-cancellation: {}", json!(observations));
    }
}
