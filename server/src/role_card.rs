use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use t2_rules::role_profile::{CARD_NAME_LIMIT, CARD_PROFILE_METADATA, PROFILE_TEXT};

use crate::{
    api::{identity, success, ApiError, App},
    facts::{self, InitialMemory},
    postgres::{self, PgConnection},
};

const STALE: ApiError = ApiError(StatusCode::CONFLICT, "COMMON-9006");
const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "invalid_role_card");

#[derive(Deserialize)]
pub(crate) struct Preview {
    interaction_mode: String,
}

async fn target(
    db: &mut PgConnection,
    owner: &str,
    card: Uuid,
    mode: &str,
) -> Result<Value, ApiError> {
    let row: Value=postgres::query_scalar(
        "SELECT CASE WHEN deleted.role_id IS NOT NULL THEN jsonb_build_object('state','deleted')
            WHEN role.role_id IS NULL THEN jsonb_build_object('state','absent')
            ELSE jsonb_build_object('state',CASE WHEN role.archived_at IS NULL THEN 'active' ELSE 'archived' END,
                'role_id',role.role_id,'name',role.name,'native_shared',role.native_shared,'mode',coalesce(role.profile->>'interaction_mode','remote'),
                'profile_revision',role.profile_revision,'media_revision',role.media_revision,
                'grant_revision',role.grant_revision,'avatar_asset_id',role.avatar_asset_id,
                'developer_revision',coalesce(dev.revision,0),
                'busy',EXISTS(SELECT 1 FROM game_shared_avatar WHERE account_id=$1 AND role_id=$2
                AND state IN ('pending','running','saving','uncertain'))) END
          FROM (SELECT $1::text AS account_id,$2::uuid AS role_id) requested
          LEFT JOIN game_role role USING(account_id,role_id)
          LEFT JOIN game_deleted_role deleted USING(account_id,role_id)
          LEFT JOIN game_role_developer dev USING(account_id,role_id)",
    ).bind(owner).bind(card).fetch_one(db).await?;
    let state = row["state"].as_str().unwrap_or("absent");
    let reason = match state {
        "active" if row["native_shared"] != true => Some("此角色只能另存一份"),
        "active" if row["mode"] != mode => Some("交流方式不同，可另存一份"),
        "active" if row["busy"] == true => Some("头像任务正在处理，可另存一份"),
        "archived" => Some("角色已归档，可另存一份"),
        "deleted" => Some("角色已永久删除，可另存一份"),
        _ => None,
    };
    let overwrite = state == "active" && reason.is_none();
    let mut actions = vec!["copy"];
    if state == "absent" {
        actions.insert(0, "create");
    }
    if overwrite {
        actions.insert(0, "overwrite");
    }
    if matches!(state, "active" | "archived") {
        actions.push("skip");
    }
    let revision = matches!(state, "active" | "archived")
        .then(|| format!("{:x}", Sha256::digest(row.to_string())));
    Ok(
        json!({"target_state":state,"allowed_actions":actions,"target_revision":revision,
        "can_overwrite":overwrite,"overwrite_reason":reason,"existing_role":
            row["name"].as_str().map(|name|json!({"role_id":card,"role_name":name})),
        "avatar_asset_id":row["avatar_asset_id"],"grant_revision":row["grant_revision"]}),
    )
}

pub(crate) async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    Path(card): Path<Uuid>,
    Query(input): Query<Preview>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    if !matches!(input.interaction_mode.as_str(), "remote" | "scene") {
        return Err(INVALID);
    }
    let mut db = app.pool.acquire().await?;
    let mut preview = target(&mut db, &user.account_id, card, &input.interaction_mode).await?;
    if preview["target_state"] == "archived" {
        let snapshot: Option<Value> = postgres::query_scalar(
            "SELECT data FROM game_shared_role WHERE account_id=$1 AND role_id=$2",
        )
        .bind(&user.account_id)
        .bind(card)
        .fetch_optional(&mut *db)
        .await?;
        preview["archived_role"] = json!(snapshot);
    }
    Ok(success(preview))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Media {
    original: String,
    portrait: String,
    thumbnail: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Card {
    name: String,
    profile: Value,
    initial_memories: Vec<InitialMemory>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Import {
    operation_id: Uuid,
    card_id: Uuid,
    action: String,
    target_revision: Option<String>,
    normalized_card: Card,
    media: Option<Media>,
}

pub(crate) async fn import(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Import>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let owner = &user.account_id;
    let card = &input.normalized_card;
    let mode = card.profile["interaction_mode"].as_str().ok_or(INVALID)?;
    if input.operation_id.is_nil()
        || input.card_id.is_nil()
        || !matches!(
            input.action.as_str(),
            "create" | "copy" | "overwrite" | "skip"
        )
        || input.action == "skip" && input.media.is_some()
        || card.name.trim().is_empty()
        || card.name.chars().count() > CARD_NAME_LIMIT
        || card.name.chars().any(char::is_control)
        || !crate::api::valid_role_profile(&card.profile)
        || !facts::valid_initial_memories(&card.initial_memories)
        || !card.profile.as_object().is_some_and(|fields| {
            fields.len() == PROFILE_TEXT.len() + CARD_PROFILE_METADATA.len()
                && PROFILE_TEXT.iter().all(|(key, _)| fields.contains_key(*key))
                && CARD_PROFILE_METADATA.iter().all(|key| fields.contains_key(*key))
        })
    {
        return Err(INVALID);
    }
    let fingerprint = Sha256::digest(json!(input).to_string()).to_vec();
    let mut tx = app.pool.begin().await?;
    postgres::query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2::uuid::text, 231578))",
    )
    .bind(owner)
    .bind(input.operation_id)
    .execute(&mut *tx)
    .await?;
    let existing: Option<(Vec<u8>,Value)>=postgres::query_as(
        "SELECT input_hash,result FROM game_role_card_import WHERE account_id=$1 AND operation_id=$2",
    ).bind(owner).bind(input.operation_id).fetch_optional(&mut *tx).await?;
    if let Some((saved, result)) = existing {
        if saved != fingerprint {
            return Err(STALE);
        }
        let role: Uuid = serde_json::from_value(result["role_id"].clone()).map_err(|_| INVALID)?;
        let live: bool = postgres::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM game_role WHERE account_id=$1 AND role_id=$2)",
        )
        .bind(owner)
        .bind(role)
        .fetch_one(&mut *tx)
        .await?;
        if !live {
            return Err(STALE);
        }
        return Ok(success(result));
    }
    let role = if input.action == "copy" {
        Uuid::new_v5(
            &input.operation_id,
            format!("t2-card-copy:{owner}").as_bytes(),
        )
    } else {
        input.card_id
    };
    crate::role_deletion::lock_identity(&mut tx, owner, role).await?;
    let active: Option<Uuid> = postgres::query_scalar(
        "SELECT role_id FROM game_role WHERE account_id=$1 AND role_id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(role)
    .fetch_optional(&mut *tx)
    .await?;
    let current = target(&mut tx, owner, role, mode).await?;
    if input.action == "copy" {
        if current["target_state"] != "absent" {
            return Err(STALE);
        }
    } else {
        let permitted = current["allowed_actions"]
            .as_array()
            .is_some_and(|actions| actions.iter().any(|action| action == &input.action));
        if !permitted || current["target_revision"].as_str() != input.target_revision.as_deref() {
            return Err(STALE);
        }
    }
    if matches!(input.action.as_str(), "create" | "copy") {
        if active.is_some() {
            return Err(STALE);
        }
        app.platform.grant(token, role, 1, true, false).await?;
        postgres::query(
            "INSERT INTO game_role(account_id,role_id,name,timezone,player_timezone,profile,native_shared,
                follows_player_timezone,player_timezone_revision,player_timezone_checked_at)
             VALUES($1,$2,$3,$4,$4,$5,true,true,$6,now())",
        ).bind(owner).bind(role).bind(&card.name).bind(&user.player_clock.timezone).bind(&card.profile)
         .bind(user.player_clock.revision).execute(&mut *tx).await?;
        facts::record_initial_memories(&mut tx, owner, role, &card.initial_memories).await?;
    } else if input.action == "overwrite" {
        crate::role_deletion::ensure_avatar_idle(&mut tx, owner, role).await?;
        postgres::query(
            "UPDATE game_role SET name=$3,profile=profile || $4,profile_revision=profile_revision+1
            WHERE account_id=$1 AND role_id=$2",
        )
        .bind(owner)
        .bind(role)
        .bind(&card.name)
        .bind(&card.profile)
        .execute(&mut *tx)
        .await?;
        postgres::query("INSERT INTO game_role_developer(account_id,role_id,base_values) VALUES($1,$2,$3)
            ON CONFLICT(account_id,role_id) DO UPDATE SET base_values=excluded.base_values,revision=game_role_developer.revision+1")
            .bind(owner).bind(role).bind(&card.profile["base_values"]).execute(&mut *tx).await?;
    }
    if let Some(media) = &input.media {
        let mut key = Sha256::new();
        key.update(owner.as_bytes());
        key.update(role.as_bytes());
        key.update(&fingerprint);
        let asset = Uuid::new_v5(&input.operation_id, &key.finalize());
        let grant = current["grant_revision"]
            .as_i64()
            .and_then(|value| i32::try_from(value).ok())
            .unwrap_or(1);
        let mut body = json!({"source":null,"original":media.original,"portrait":media.portrait});
        if current["avatar_asset_id"].is_string() {
            body["keep_existing_thumbnail_from_asset_id"] = current["avatar_asset_id"].clone();
        } else {
            body["thumbnail"] = json!(media.thumbnail);
        }
        let confirmed = app
            .platform
            .save_avatar_crops(token, role, asset, grant, &body)
            .await?;
        if confirmed["asset_id"] != json!(asset) {
            return Err(ApiError(
                StatusCode::BAD_GATEWAY,
                "avatar_crops_unconfirmed",
            ));
        }
        postgres::query("UPDATE game_role SET avatar_asset_id=$3,media_revision=media_revision+1 WHERE account_id=$1 AND role_id=$2")
            .bind(owner).bind(role).bind(asset).execute(&mut *tx).await?;
    }
    let result = json!({"role_id":role,"card_id":role,"action":input.action});
    postgres::query("INSERT INTO game_role_card_import(account_id,operation_id,input_hash,result) VALUES($1,$2,$3,$4)")
        .bind(owner).bind(input.operation_id).bind(fingerprint).bind(&result).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(success(result))
}
