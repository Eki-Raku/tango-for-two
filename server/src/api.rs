use crate::postgres::{PgPool, Row};
use axum::handler::Handler;
use axum::{
    extract::{Path, Query, State},
    http::{header::AUTHORIZATION, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use t2_rules::role_affect::DIMENSIONS;
use t2_rules::role_profile::{
    profile_text_limit, CARD_TAG_LIMIT, MEMORY_CONTENT_LIMIT, PROFILE_SUMMARY_LIMIT,
    ROLE_SHORT_TEXT_LIMIT, TAG_LENGTH_LIMIT,
};

use crate::{
    platform::{Identity, Platform, PlatformError},
    store::{self, JobScope, StoreError},
};

#[derive(Clone)]
pub struct App {
    pub pool: PgPool,
    pub runtime: crate::runtime::Runtime,
    pub platform: Platform,
    pub changes: tokio::sync::broadcast::Sender<crate::changes::RoleChange>,
}

pub(crate) struct ApiError(pub StatusCode, pub &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.0,
            Json(json!({"code":self.0.as_u16(), "msg":self.1, "data":
                matches!(self.1,"CHAT-3010"|"COMMON-9006").then(||json!({"error_code":self.1}))})),
        )
            .into_response()
    }
}

pub(crate) fn success(value: Value) -> Json<Value> {
    Json(json!({"code":200, "msg":"操作成功", "data":value}))
}

impl From<crate::postgres::Error> for ApiError {
    fn from(error: crate::postgres::Error) -> Self {
        if error
            .as_database_error()
            .and_then(|entry| entry.code())
            .is_some_and(|code| code.starts_with("22"))
        {
            return Self(StatusCode::BAD_REQUEST, "invalid_data");
        }
        crate::metrics::database_error(&error);
        Self(StatusCode::SERVICE_UNAVAILABLE, "database_unavailable")
    }
}

impl From<StoreError> for ApiError {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::Conflict => Self(StatusCode::CONFLICT, "request_conflict"),
            StoreError::Database(error) => error.into(),
            StoreError::Schema => Self(StatusCode::SERVICE_UNAVAILABLE, "database_unavailable"),
        }
    }
}

impl From<PlatformError> for ApiError {
    fn from(error: PlatformError) -> Self {
        match error.status {
            Some(StatusCode::UNAUTHORIZED) => Self(StatusCode::UNAUTHORIZED, "session_invalid"),
            Some(StatusCode::FORBIDDEN) => Self(StatusCode::FORBIDDEN, "permission_denied"),
            Some(StatusCode::NOT_FOUND) => {
                Self(StatusCode::NOT_FOUND, "authority_resource_not_found")
            }
            Some(StatusCode::BAD_REQUEST) => {
                Self(StatusCode::BAD_REQUEST, "authority_request_invalid")
            }
            Some(StatusCode::CONFLICT) => Self(StatusCode::CONFLICT, "grant_conflict"),
            _ => Self(StatusCode::SERVICE_UNAVAILABLE, "authority_unavailable"),
        }
    }
}

pub(crate) async fn identity<'a>(
    app: &App,
    headers: &'a HeaderMap,
    required: &[&str],
) -> Result<(&'a str, Identity), ApiError> {
    let token = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.starts_with("Bearer ") && value.len() <= 8192)
        .ok_or(ApiError(StatusCode::UNAUTHORIZED, "session_required"))?;
    let user = if required
        .iter()
        .all(|permission| matches!(*permission, "chat.view" | "roles.view"))
    {
        app.platform.read_identity(token).await?
    } else {
        app.platform.identity(token).await?
    };
    if !required
        .iter()
        .all(|permission| user.permissions.iter().any(|granted| granted == permission))
    {
        return Err(ApiError(StatusCode::FORBIDDEN, "permission_denied"));
    }
    Ok((token, user))
}

pub(crate) fn valid_text(text: &str) -> bool {
    text.chars()
        .all(|ch| !ch.is_control() || matches!(ch, '\r' | '\n' | '\t'))
}

fn valid_json_strings(value: &Value) -> bool {
    match value {
        Value::String(text) => valid_text(text),
        Value::Array(values) => values.iter().all(valid_json_strings),
        Value::Object(values) => values
            .iter()
            .all(|(key, value)| valid_text(key) && valid_json_strings(value)),
        _ => true,
    }
}

pub(crate) fn valid_role_profile(profile: &Value) -> bool {
    let Some(fields) = profile.as_object() else {
        return false;
    };
    fields.iter().all(|(key, value)| {
        let text_within = |limit| value.as_str().is_some_and(|s| s.chars().count() <= limit);
        if let Some(limit) = profile_text_limit(key) {
            return text_within(limit);
        }
        match key.as_str() {
            "identity" | "initial_memory" => text_within(MEMORY_CONTENT_LIMIT),
            "source_work" | "role_name_en" | "companion_name" => text_within(ROLE_SHORT_TEXT_LIMIT),
            "interaction_mode" => matches!(value.as_str(), Some("remote" | "scene")),
            "tags" => value.as_array().is_some_and(|tags| {
                tags.len() <= CARD_TAG_LIMIT
                    && tags
                        .iter()
                        .all(|tag| tag.as_str().is_some_and(|s| s.chars().count() <= TAG_LENGTH_LIMIT))
            }),
            "summaries" => value.as_object().is_some_and(|fields| {
                fields.iter().all(|(key, text)| {
                    profile_text_limit(key).is_some()
                        && text.as_str().is_some_and(|s| s.chars().count() <= PROFILE_SUMMARY_LIMIT)
                })
            }),
            "base_values" => value.as_object().is_some_and(|fields| {
                fields.iter().all(|(key, number)| {
                    DIMENSIONS.contains(&key.as_str())
                        && number.as_f64().is_some_and(|v| (-1.0..=1.0).contains(&v))
                })
            }),
            "interest" => value.as_str().is_some_and(|s| s.chars().count() <= 400),
            "quiet_start" | "quiet_end" => value
                .as_str()
                .is_some_and(|s| jiff::civil::Time::strptime("%H:%M", s).is_ok()),
            "interest_enabled" | "contact_enabled" | "enhanced_context" | "quiet_hours_enabled" => {
                value.is_boolean()
            }
            "contact_frequency" => matches!(value.as_str(), Some("standard" | "balanced" | "low")),
            _ => false,
        }
    }) && valid_json_strings(profile)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRole {
    role_id: Uuid,
    name: String,
    timezone: Option<String>,
    profile: Value,
    #[serde(default)]
    background: bool,
    #[serde(default)]
    native_shared: bool,
    #[serde(default)]
    initial_memories: Vec<crate::facts::InitialMemory>,
    #[serde(default)]
    references: Vec<String>,
}

fn valid_role_name(name: &str) -> bool {
    !name.is_empty() && name.chars().count() <= 120 && !name.chars().any(char::is_control)
}

async fn create_role(
    State(app): State<App>,
    headers: HeaderMap,
    Json(role): Json<CreateRole>,
) -> Result<impl IntoResponse, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let name = role.name.trim();
    if !valid_role_name(name)
        || !valid_role_profile(&role.profile)
        || (role.native_shared && role.background)
        || (!role.native_shared
            && (!role.initial_memories.is_empty() || !role.references.is_empty()))
        || !crate::facts::valid_initial_memories(&role.initial_memories)
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_role"));
    }
    let timezone = role.timezone.as_deref().unwrap_or(&user.player_clock.timezone);
    validate_role_timezone(&app.pool, timezone).await?;

    let mut initial_memories = role.initial_memories;
    initial_memories.sort_unstable_by(|a, b| a.source_id.cmp(&b.source_id));
    let mut input = vec![
        json!(name),
        json!(role.timezone),
        role.profile.clone(),
        json!(role.background),
        json!(role.native_shared),
    ];
    if !initial_memories.is_empty() {
        input.push(json!(initial_memories));
    }
    let references = crate::shared_reference::decode_all(&role.references)?;
    if !references.is_empty() {
        input.push(
            json!({"references":references.iter().map(|(digest, _)| digest).collect::<Vec<_>>() }),
        );
    }
    let fingerprint =
        Sha256::digest(serde_json::to_vec(&input).expect("role input is JSON")).to_vec();
    let deleted: bool = crate::postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM game_deleted_role WHERE account_id=$1 AND role_id=$2)",
    )
    .bind(&user.account_id)
    .bind(role.role_id)
    .fetch_one(&app.pool)
    .await?;
    if deleted {
        return Err(ApiError(StatusCode::CONFLICT, "role_deleted"));
    }
    let existing = role_registration(&app.pool, &user.account_id, role.role_id).await?;
    let row = match existing {
        Some(row) => row,
        None => {
            if role.native_shared && role.profile.get("initial_memory").is_some() {
                return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_role"));
            }
            // An idempotent authority grant comes before the local transaction.
            app.platform
                .grant(token, role.role_id, 1, true, role.background)
                .await?;
            let mut tx = app.pool.begin().await?;
            crate::role_deletion::lock_identity(&mut tx, &user.account_id, role.role_id).await?;
            let saved = crate::postgres::query(
                "INSERT INTO game_role (account_id, role_id, name, timezone, profile,
                    background_enabled, player_timezone, native_shared, creation_fingerprint,
                    follows_player_timezone,player_timezone_revision,player_timezone_checked_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now()) ON CONFLICT DO NOTHING",
            )
            .bind(&user.account_id)
            .bind(role.role_id)
            .bind(name)
            .bind(timezone)
            .bind(&role.profile)
            .bind(role.background)
            .bind(&user.player_clock.timezone)
            .bind(role.native_shared)
            .bind(&fingerprint)
            .bind(role.timezone.is_none())
            .bind(user.player_clock.revision)
            .execute(&mut *tx)
            .await?;
            if saved.rows_affected() == 1 {
                crate::shared_reference::save(&mut tx, &user.account_id, role.role_id, references)
                    .await?;
                crate::facts::record_initial_memories(
                    &mut tx,
                    &user.account_id,
                    role.role_id,
                    &initial_memories,
                )
                .await?;
            }
            tx.commit().await?;
            role_registration(&app.pool, &user.account_id, role.role_id)
                .await?
                .ok_or(ApiError(StatusCode::CONFLICT, "role_conflict"))?
        }
    };
    let matches = if let Some(saved) = row.try_get::<Option<Vec<u8>>, _>("creation_fingerprint")? {
        saved == fingerprint
    } else {
        !role.native_shared
            && row.try_get::<String, _>("name")? == name
            && Some(row.try_get::<String, _>("timezone")?) == role.timezone
            && row.try_get::<Value, _>("profile")? == role.profile
            && row.try_get::<bool, _>("background_enabled")? == role.background
            && row.try_get::<i32, _>("grant_revision")? == 1
            && row.try_get::<bool, _>("enabled")?
    };
    if !matches {
        return Err(ApiError(StatusCode::CONFLICT, "role_conflict"));
    }
    Ok((
        StatusCode::CREATED,
        success(json!({"role_id":role.role_id, "grant_revision":1})),
    ))
}

async fn role_registration(
    pool: &PgPool,
    account: &str,
    role: Uuid,
) -> Result<Option<crate::postgres::PgRow>, crate::postgres::Error> {
    crate::postgres::query(
        "SELECT name, timezone, profile, background_enabled, grant_revision, native_shared,
                                    creation_fingerprint, archived_at IS NULL AS enabled
                 FROM game_role WHERE account_id=$1 AND role_id=$2",
    )
    .bind(account)
    .bind(role)
    .fetch_optional(pool)
    .await
}

#[derive(Deserialize)]
struct ChangeGrant {
    revision: i32,
    enabled: bool,
    background: bool,
}

async fn change_grant(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Json(grant): Json<ChangeGrant>,
) -> Result<impl IntoResponse, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    if !grant.enabled {
        return Err(ApiError(StatusCode::BAD_REQUEST, "role_deletion_confirmation_required"));
    }
    let current = role_registration(&app.pool, &user.account_id, role_id)
        .await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    if !current.try_get::<bool, _>("enabled")? {
        return Err(ApiError(StatusCode::NOT_FOUND, "role_not_found"));
    }
    let revision: i32 = current.try_get("grant_revision")?;
    let reply = || {
        success(json!({
            "grant_revision":grant.revision,
            "enabled":grant.enabled,
            "background":grant.background,
        }))
    };
    let matches = |row: &crate::postgres::PgRow| -> Result<bool, crate::postgres::Error> {
        Ok(row.try_get::<i32, _>("grant_revision")? == grant.revision
            && row.try_get::<bool, _>("enabled")? == grant.enabled
            && row.try_get::<bool, _>("background_enabled")? == grant.background)
    };
    if grant.revision == revision {
        return if matches(&current)? {
            Ok(reply())
        } else {
            Err(ApiError(StatusCode::CONFLICT, "grant_conflict"))
        };
    }
    if Some(grant.revision) != revision.checked_add(1) {
        return Err(ApiError(StatusCode::CONFLICT, "grant_conflict"));
    }
    if grant.enabled && grant.background {
        crate::timezone::apply_identity(&app.pool, &user).await?;
    }

    app.platform
        .grant(
            token,
            role_id,
            grant.revision,
            grant.enabled,
            grant.background,
        )
        .await?;
    let saved = crate::postgres::query(
        "UPDATE game_role SET grant_revision=$3, background_enabled=$4,
            archived_at=CASE WHEN $5 THEN NULL ELSE coalesce(archived_at,now()) END,
            next_life_at=CASE WHEN $4 AND $5 THEN now() ELSE next_life_at END
         WHERE account_id=$1 AND role_id=$2 AND grant_revision=$6",
    )
    .bind(&user.account_id)
    .bind(role_id)
    .bind(grant.revision)
    .bind(grant.background)
    .bind(grant.enabled)
    .bind(revision)
    .execute(&app.pool)
    .await?;
    if saved.rows_affected() == 0 {
        let current = role_registration(&app.pool, &user.account_id, role_id)
            .await?
            .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
        if !matches(&current)? {
            return Err(ApiError(StatusCode::CONFLICT, "grant_conflict"));
        }
    }
    Ok(reply())
}

async fn list_roles(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    let rows: Vec<Value> = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('role_id', role_id, 'name', name, 'timezone', timezone,
             'background_enabled', background_enabled, 'archived_at', archived_at,
             'grant_revision', grant_revision, 'profile', profile)
         FROM game_role
         WHERE account_id = $1 AND archived_at IS NULL ORDER BY created_at, role_id",
    )
    .bind(user.account_id)
    .fetch_all(&app.pool)
    .await?;
    Ok(success(json!({"roles": rows})))
}

async fn validate_role_timezone(pool: &PgPool, zone: &str) -> Result<(), ApiError> {
    if zone.len() <= 64
        && jiff::tz::TimeZone::get(zone).is_ok()
        && crate::postgres::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=$1)",
        )
        .bind(zone)
        .fetch_one(pool)
        .await?
    {
        Ok(())
    } else {
        Err(ApiError(StatusCode::BAD_REQUEST, "invalid_role_timezone"))
    }
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
enum RoleTimezoneEdit {
    Follow,
    Fixed { timezone: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SharedProfileEdit {
    profile_revision: i32,
    name: String,
    profile: Value,
    timezone: Option<RoleTimezoneEdit>,
}

async fn update_shared_profile(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Json(edit): Json<SharedProfileEdit>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let name = edit.name.trim();
    if edit.profile_revision < 1 || !valid_role_name(name) || !valid_role_profile(&edit.profile) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_role"));
    }
    let (follows, override_timezone) = match edit.timezone.as_ref() {
        Some(RoleTimezoneEdit::Follow) => (Some(true), None),
        Some(RoleTimezoneEdit::Fixed { timezone }) => {
            validate_role_timezone(&app.pool, timezone).await?;
            (Some(false), Some(timezone.as_str()))
        }
        None => (None, None),
    };
    if follows.is_some() {
        crate::timezone::apply_identity(&app.pool, &user).await?;
    }
    let mut tx = app.pool.begin().await?;
    let saved = crate::postgres::query(
        "UPDATE game_role SET name=$3, profile=$4, profile_revision=profile_revision+1,
             follows_player_timezone=coalesce($6, follows_player_timezone),
             timezone=CASE WHEN $6 THEN player_timezone ELSE coalesce($7, timezone) END,
             next_life_at=CASE
               WHEN timezone IS DISTINCT FROM CASE WHEN $6 THEN player_timezone ELSE coalesce($7, timezone) END
               THEN least(next_life_at,now()) ELSE next_life_at END
         WHERE account_id=$1 AND role_id=$2 AND native_shared AND archived_at IS NULL
           AND profile_revision=$5
           AND (name, profile, follows_player_timezone, timezone) IS DISTINCT FROM
               ($3, $4, coalesce($6, follows_player_timezone),
                CASE WHEN $6 THEN player_timezone ELSE coalesce($7, timezone) END)
           AND (profile->'initial_memory') IS NOT DISTINCT FROM ($4::jsonb->'initial_memory')",
    )
    .bind(&user.account_id)
    .bind(role_id)
    .bind(name)
    .bind(&edit.profile)
    .bind(edit.profile_revision)
    .bind(follows)
    .bind(override_timezone)
    .execute(&mut *tx)
    .await?;
    let data: Value = crate::postgres::query_scalar(
        "SELECT data FROM game_shared_role WHERE account_id=$1 AND role_id=$2 AND data->>'archived_at' IS NULL",
    )
    .bind(&user.account_id)
    .bind(role_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    if saved.rows_affected() == 0
        && (data["profile_revision"] != edit.profile_revision
            || data["profile"] != edit.profile
            || data["name"] != name
            || follows.is_some() && data["role_timezone"] != json!(override_timezone))
    {
        return Err(ApiError(StatusCode::CONFLICT, "role_profile_changed"));
    }
    tx.commit().await?;
    Ok(success(data))
}

#[derive(Deserialize, serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum MessagePart {
    Text {
        text: String,
    },
    Action {
        text: String,
    },
    Sticker {
        sticker_id: Uuid,
    },
    Photo {
        attachment_ids: Vec<Uuid>,
        caption: String,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct ReplyTarget {
    cursor: i64,
    part: i16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendMessage {
    request_id: Uuid,
    text: Option<String>,
    attachment_id: Option<Uuid>,
    review_attachment_id: Option<Uuid>,
    parts: Option<Vec<MessagePart>>,
    reply_to: Option<ReplyTarget>,
    reply_on_part: Option<i16>,
    #[serde(default)]
    device_model: bool,
}

const INVALID_MESSAGE: ApiError = ApiError(StatusCode::BAD_REQUEST, "invalid_message");
const INVALID_REPLY: ApiError = ApiError(StatusCode::BAD_REQUEST, "CHAT-3010");
const ATTACHMENT_UNAVAILABLE: ApiError = ApiError(StatusCode::CONFLICT, "attachment_not_available");

impl SendMessage {
    fn normalized(&self) -> Result<(Value, Vec<Value>, Vec<Uuid>), ApiError> {
        let mut payload = json!({});
        if self.device_model {
            payload["device_model"] = json!(true);
        }
        if let Some(parts) = &self.parts {
            if self.text.is_some()
                || self.attachment_id.is_some()
                || self.review_attachment_id.is_some()
            {
                return Err(INVALID_MESSAGE);
            }
            if !matches!(
                parts.as_slice(),
                [_] | [MessagePart::Action { .. }, MessagePart::Text { .. }]
            ) {
                return Err(INVALID_MESSAGE);
            }
            match (&self.reply_to, self.reply_on_part) {
                (None, None) => {}
                (Some(target), Some(on))
                    if target.cursor > 0
                        && target.part >= 0
                        && usize::try_from(on).ok() == Some(parts.len() - 1) =>
                {
                    payload["reply_to"] = json!(target);
                    payload["reply_on_part"] = json!(on);
                }
                _ => return Err(INVALID_REPLY),
            }
            let mut assets = Vec::new();
            let mut segments = Vec::new();
            for part in parts {
                let valid = |text: &str| valid_text(text) && text.chars().count() <= t2_rules::chat_input::PART_TEXT_LIMIT;
                match part {
                    MessagePart::Text { text } | MessagePart::Action { text }
                        if valid(text) && !text.trim().is_empty() => {}
                    MessagePart::Sticker { .. } => {}
                    MessagePart::Photo {
                        attachment_ids,
                        caption,
                    } if valid(caption)
                        && t2_rules::chat_input::valid_gallery(attachment_ids) =>
                    {
                        assets.clone_from(attachment_ids);
                        payload["attachment_ids"] = json!(assets);
                    }
                    _ => return Err(INVALID_MESSAGE),
                }
                let mut segment = json!(part);
                segment["delay_seconds"] = json!(0);
                segments.push(segment);
            }
            payload["parts"] = json!(parts);
            payload["text"] = json!(crate::worker::format_segments(&json!(segments)));
            return Ok((payload, segments, assets));
        }
        let text = self.text.as_deref().ok_or(INVALID_MESSAGE)?;
        if (text.trim().is_empty() && self.attachment_id.is_none())
            || text.chars().count() > 12_000
            || !valid_text(text)
            || (self.attachment_id.is_some() && self.review_attachment_id.is_some())
            || (self.device_model
                && (self.attachment_id.is_some() || self.review_attachment_id.is_some()))
            || self.reply_to.is_some()
            || self.reply_on_part.is_some()
        {
            return Err(INVALID_MESSAGE);
        }
        let text = if text.trim().is_empty() {
            "看看这张图片"
        } else {
            text
        };
        payload["text"] = json!(text);
        let mut segments = vec![json!({"type":"text","text":text,"delay_seconds":0})];
        if let Some(asset) = self.attachment_id {
            payload["attachment_id"] = json!(asset);
            segments.push(json!({"type":"image", "attachment_id":asset}));
        }
        if let Some(asset) = self.review_attachment_id {
            payload["review_attachment_id"] = json!(asset);
        }
        Ok((payload, segments, self.attachment_id.into_iter().collect()))
    }
}

async fn send_message(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Json(message): Json<SendMessage>,
) -> Result<impl IntoResponse, ApiError> {
    let (token, user) = identity(&app, &headers, &["chat.view", "chat.send"]).await?;
    let (payload, mut segments, attachments) = message.normalized()?;
    let session = message
        .device_model
        .then(|| crate::device_chat::session(&user))
        .transpose()?;
    let mut tx = app.pool.begin().await?;
    let scope = JobScope {
        account_id: user.account_id.clone(),
        role_id,
    };
    let (revision, profile): (i32, Value) = crate::postgres::query_as(
        "SELECT grant_revision,profile FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
    ).bind(&scope.account_id).bind(role_id).fetch_optional(&mut *tx).await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    let ack = |job_id: Uuid, cursor: i64| {
        (
            StatusCode::ACCEPTED,
            success(json!({"job_id":job_id,"request_id":message.request_id,"cursor":cursor})),
        )
    };
    crate::postgres::query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2::uuid::text, 931746))",
    )
    .bind(&scope.account_id)
    .bind(message.request_id)
    .execute(&mut *tx)
    .await?;
    let existing: Option<(Uuid, bool, Option<String>, Option<i64>)> = crate::postgres::query_as(
        "SELECT job.job_id, job.payload_hash=sha256(convert_to($4::jsonb::text,'UTF8')),
                job.device_chat_session, player.cursor
         FROM game_job job LEFT JOIN game_message player ON player.account_id=job.account_id
           AND player.role_id=job.role_id AND player.request_id=job.request_id AND player.speaker='player'
         WHERE job.account_id=$1 AND job.role_id=$2 AND job.kind='chat' AND job.request_id=$3",
    ).bind(&scope.account_id).bind(role_id).bind(message.request_id).bind(&payload)
        .fetch_optional(&mut *tx).await?;
    if let Some((job, same, original_session, cursor)) = existing {
        if !same || original_session.as_deref() != session {
            return Err(StoreError::Conflict.into());
        }
        return Ok(ack(job, cursor.ok_or(StoreError::Conflict)?));
    }

    let used_elsewhere:bool=crate::postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM game_job WHERE account_id=$1 AND request_id=$2 AND kind='chat' AND role_id<>$3)",
    ).bind(&scope.account_id).bind(message.request_id).bind(role_id).fetch_one(&mut *tx).await?;
    if used_elsewhere {
        return Err(StoreError::Conflict.into());
    }
    if segments[0]["type"] == "action" && profile["interaction_mode"] != "scene" {
        return Err(INVALID_MESSAGE);
    }
    if let Some(id) = segments[0]["sticker_id"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
    {
        segments[0] = crate::stickers::message_segment(&mut tx, &scope, id).await?;
    }
    let snapshot = if let Some(target) = &message.reply_to {
        let (speaker, part): (String, Value) = crate::postgres::query_as(
            "SELECT speaker,segments->$4::integer FROM game_message
             WHERE account_id=$1 AND role_id=$2 AND cursor=$3 AND jsonb_typeof(segments->$4::integer)='object'",
        ).bind(&scope.account_id).bind(role_id).bind(target.cursor).bind(i32::from(target.part))
            .fetch_optional(&mut *tx).await?.ok_or(INVALID_REPLY)?;
        Some(
            json!({"role":speaker,"message":crate::worker::format_segments(&json!([part])).chars().take(400).collect::<String>(),
                    "message_type":part["type"],"has_image":matches!(part["type"].as_str(),Some("image"|"photo"|"sticker"))}),
        )
    } else {
        None
    };
    for asset in &attachments {
        let available: bool = crate::postgres::query_scalar(
            "SELECT NOT EXISTS(SELECT 1 FROM game_message_attachment WHERE account_id=$1 AND role_id=$2 AND asset_id=$3)
                 AND NOT EXISTS(SELECT 1 FROM game_job WHERE account_id=$1 AND role_id=$2
                     AND kind='chat' AND payload->>'attachment_id'=$3::uuid::text)",
        ).bind(&scope.account_id).bind(role_id).bind(asset).fetch_one(&mut *tx).await?;
        if !available {
            return Err(ATTACHMENT_UNAVAILABLE);
        }
    }
    if let Some(asset) = message.review_attachment_id {
        if crate::facts::image_sources(&mut tx, &scope, &asset.to_string())
            .await?
            .is_empty()
        {
            return Err(ATTACHMENT_UNAVAILABLE);
        }
    }
    for asset in attachments
        .iter()
        .copied()
        .chain(message.review_attachment_id)
    {
        app.platform
            .attachment(Method::GET, token, role_id, asset, revision, None)
            .await?;
    }
    let job_id = store::enqueue(&mut tx, &scope, "chat", message.request_id, &payload).await?;
    if let Some(session) = session {
        crate::device_chat::bind(&mut tx, job_id, session).await?;
    }
    let cursor: i64 = crate::postgres::query_scalar(
        "INSERT INTO game_message (account_id,role_id,request_id,speaker,segments,reply_cursor,reply_part,reply_on_part,reply_snapshot)
         VALUES ($1,$2,$3,'player',$4,$5,$6,$7,$8) RETURNING cursor",
    ).bind(&scope.account_id).bind(role_id).bind(message.request_id).bind(json!(segments))
        .bind(message.reply_to.as_ref().map(|target| target.cursor))
        .bind(message.reply_to.as_ref().map(|target| target.part)).bind(message.reply_on_part).bind(snapshot)
        .fetch_one(&mut *tx).await?;
    for asset in attachments {
        crate::postgres::query(
            "INSERT INTO game_message_attachment(account_id,role_id,asset_id,message_cursor) VALUES($1,$2,$3,$4)",
        ).bind(&scope.account_id).bind(role_id).bind(asset).bind(cursor).execute(&mut *tx).await?;
    }
    crate::contact::cancel_after_reply(&mut tx, &scope, cursor).await?;
    tx.commit().await?;
    Ok(ack(job_id, cursor))
}

async fn image_upload(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, asset)): Path<(Uuid, Uuid)>,
    method: Method,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["chat.view", "chat.send"]).await?;
    let revision: i32 = crate::postgres::query_scalar("SELECT grant_revision FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL")
        .bind(&user.account_id).bind(role).fetch_optional(&app.pool).await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    Ok(success(
        app.platform
            .attachment(
                method,
                token,
                role,
                asset,
                revision,
                body.as_ref().map(|item| &item.0),
            )
            .await?,
    ))
}

#[derive(Deserialize)]
struct AttachmentCursor {
    cursor: i64,
}

async fn download_attachment(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, asset)): Path<(Uuid, Uuid)>,
    Query(query): Query<AttachmentCursor>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["chat.view"]).await?;
    let revision: i32 = crate::postgres::query_scalar(
        "SELECT role.grant_revision FROM game_message msg JOIN game_role role USING(account_id,role_id)
         WHERE msg.account_id=$1 AND msg.role_id=$2 AND msg.cursor=$3 AND role.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM game_job job JOIN game_fact fact
               ON fact.account_id=job.account_id AND fact.role_id=job.role_id AND fact.fact_id=job.job_id
               WHERE job.account_id=msg.account_id AND job.role_id=msg.role_id AND job.turn_request_id=msg.request_id
                 AND job.kind='chat' AND (fact.forgotten OR fact.revision>1))
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(msg.segments) segment
                WHERE (segment->>'type'='image' AND segment->>'attachment_id'=$4)
                   OR (segment->>'type'='photo' AND segment->'attachment_ids' ? $4))",
    ).bind(&user.account_id).bind(role).bind(query.cursor).bind(asset.to_string())
        .fetch_optional(&app.pool).await?.ok_or(ApiError(StatusCode::NOT_FOUND,"attachment_not_found"))?;
    Ok(success(
        app.platform
            .private_media(
                Method::GET,
                Some(token),
                Some(role),
                &format!("attachments/{asset}/download"),
                &[
                    ("revision", revision.to_string()),
                    ("cursor", query.cursor.to_string()),
                ],
                None,
            )
            .await?,
    ))
}

#[derive(Deserialize)]
struct Cursor {
    after: Option<i64>,
    before: Option<i64>,
    from: Option<i64>,
}

async fn messages(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Query(cursor): Query<Cursor>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["chat.view"]).await?;
    let invalid_cursor = [cursor.after, cursor.before, cursor.from]
        .into_iter()
        .flatten()
        .count()
        > 1
        || cursor.after.is_some_and(|value| value < 0)
        || cursor
            .before
            .or(cursor.from)
            .is_some_and(|value| value <= 0);
    if invalid_cursor {
        // 延续既有错误优先级，只检查角色归属，不读取聊天历史。
        let owned: bool = crate::postgres::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM game_role WHERE account_id=$1 AND role_id=$2)",
        )
        .bind(&user.account_id)
        .bind(role_id)
        .fetch_one(&app.pool)
        .await?;
        return Err(if owned {
            ApiError(StatusCode::BAD_REQUEST, "invalid_cursor")
        } else {
            ApiError(StatusCode::NOT_FOUND, "role_not_found")
        });
    }
    let forward = cursor.after.is_some() || cursor.from.is_some();
    let lower_bound = cursor
        .after
        .or(cursor.from.and_then(|value| value.checked_sub(1)))
        .unwrap_or(0);
    // 角色归属、消息和向前锚点的历史标志使用同一语句快照；空页也保留角色行。
    let (mut rows, has_earlier): (Vec<Value>, bool) = crate::postgres::query_as(&crate::postgres::cursor_order(
        "SELECT ARRAY(WITH page AS (
             SELECT cursor,role_id,request_id,speaker,origin,segments,created_at,reply_cursor,reply_part,reply_on_part,reply_snapshot FROM game_message
             WHERE account_id=$1 AND role_id=$2 AND cursor>$3 AND ($4::bigint IS NULL OR cursor<$4)
             ORDER BY cursor {direction} LIMIT 51
         ) SELECT jsonb_build_object('cursor',message.cursor,'role_id',message.role_id,'request_id',message.request_id,
             'speaker',message.speaker,'origin',message.origin,'segments',message.segments,'created_at',message.created_at,
             'reply_to',CASE WHEN message.reply_cursor IS NOT NULL THEN message.reply_snapshot || jsonb_build_object('cursor',message.reply_cursor,'part',message.reply_part) END,
             'reply_on_part',message.reply_on_part,
             'attempt', CASE WHEN attempt.job_id IS NOT NULL THEN jsonb_build_object('job_id',attempt.job_id,
                 'turn_request_id',attempt.turn_request_id,'state',attempt.state,'result',attempt.result,
                 'can_regenerate',attempt.can_regenerate) END)
         FROM page message LEFT JOIN LATERAL (
             SELECT job_id,turn_request_id,state,result,can_regenerate FROM game_chat_attempt
             WHERE account_id=$1 AND role_id=$2 AND turn_request_id=message.request_id AND message.speaker='player'
             ORDER BY created_at DESC,job_id DESC LIMIT 1
         ) attempt ON true ORDER BY message.cursor {direction}),
         $5::boolean AND EXISTS(SELECT 1 FROM game_message WHERE account_id=$1 AND role_id=$2 AND cursor<=$3)
         FROM game_role WHERE account_id=$1 AND role_id=$2",
        forward,
    ))
        .bind(&user.account_id)
        .bind(role_id)
        .bind(lower_bound)
        .bind(cursor.before)
        .bind(cursor.from.is_some())
        .fetch_optional(&app.pool)
        .await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    let earlier = rows.len() > 50;
    rows.truncate(50);
    if !forward {
        rows.reverse();
    }
    let has_previous = if cursor.from.is_some() {
        has_earlier
    } else {
        !forward && earlier
    };
    let previous = if has_previous {
        rows.first().and_then(|row| row["cursor"].as_i64())
    } else {
        None
    };
    let next = rows
        .last()
        .and_then(|row| row["cursor"].as_i64())
        .unwrap_or(cursor.after.unwrap_or_default());
    Ok(success(
        json!({"messages": rows, "next_cursor": next, "previous_cursor":previous}),
    ))
}

async fn job_state(
    State(app): State<App>,
    headers: HeaderMap,
    Path(job_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["chat.view"]).await?;
    let job: Value = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('job_id', job_id, 'state', state, 'request_id', request_id,
                'turn_request_id', turn_request_id, 'result', result, 'can_regenerate', can_regenerate)
         FROM game_chat_attempt WHERE account_id = $1 AND job_id = $2",
    )
    .bind(user.account_id)
    .bind(job_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "job_not_found"))?;
    Ok(success(job))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Regenerate {
    request_id: Uuid,
}

async fn regenerate_chat(
    State(app): State<App>,
    headers: HeaderMap,
    Path(job_id): Path<Uuid>,
    Json(command): Json<Regenerate>,
) -> Result<impl IntoResponse, ApiError> {
    let (_, user) = identity(&app, &headers, &["chat.view", "chat.send"]).await?;
    let mut tx = app.pool.begin().await?;
    let (role_id, turn, native_shared, device): (Uuid, Uuid, bool, Option<String>) = crate::postgres::query_as(
        "SELECT job.role_id, job.turn_request_id, role.native_shared, job.device_chat_session
         FROM game_job job JOIN game_role role USING (account_id,role_id)
         WHERE job.account_id=$1 AND job.job_id=$2 AND job.kind='chat' AND role.archived_at IS NULL
         FOR UPDATE OF role",
    )
    .bind(&user.account_id)
    .bind(job_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "job_not_found"))?;
    if device.as_deref().is_some_and(|origin| user.session_id.as_deref() != Some(origin)) {
        return Err(ApiError(StatusCode::FORBIDDEN, "device_chat_session_required"));
    }
    if command.request_id == turn {
        return Err(ApiError(StatusCode::CONFLICT, "attempt_id_conflict"));
    }
    let scope = JobScope {
        account_id: user.account_id,
        role_id,
    };
    let existing: Option<(Uuid, Uuid)> = crate::postgres::query_as(
        "SELECT job_id, turn_request_id FROM game_chat_attempt
         WHERE account_id=$1 AND role_id=$2 AND request_id=$3",
    )
    .bind(&scope.account_id)
    .bind(role_id)
    .bind(command.request_id)
    .fetch_optional(&mut *tx)
    .await?;
    let new_job = if let Some((id, existing_turn)) = existing {
        if existing_turn != turn {
            return Err(ApiError(StatusCode::CONFLICT, "attempt_id_conflict"));
        }
        id
    } else {
        let latest: (Uuid, bool, String, Value) = crate::postgres::query_as(
            "SELECT attempt.job_id, attempt.can_regenerate, attempt.state, job.payload FROM game_chat_attempt attempt
             JOIN game_job job USING (job_id)
             WHERE attempt.account_id=$1 AND attempt.role_id=$2 AND attempt.turn_request_id=$3
             ORDER BY attempt.created_at DESC, attempt.job_id DESC LIMIT 1",
        ).bind(&scope.account_id).bind(role_id).bind(turn).fetch_one(&mut *tx).await?;
        if latest.0 != job_id || !latest.1 || (native_shared && device.is_none() && latest.2 != "failed") {
            return Err(ApiError(StatusCode::CONFLICT, "attempt_not_ready"));
        }
        let mut payload = latest.3;
        let segments: Value = crate::postgres::query_scalar(
            "SELECT segments FROM game_message WHERE account_id=$1 AND role_id=$2
             AND request_id=$3 AND speaker='player'",
        )
        .bind(&scope.account_id)
        .bind(role_id)
        .bind(turn)
        .fetch_one(&mut *tx)
        .await?;
        payload["text"] = json!(crate::worker::format_segments(&segments));
        if let Some(asset) = segments
            .as_array()
            .into_iter()
            .flatten()
            .find_map(|part| (part["type"] == "image").then(|| part["attachment_id"].clone()))
        {
            payload["attachment_id"] = asset;
        }
        if segments[0]["type"] == "photo" {
            payload["attachment_ids"] = segments[0]["attachment_ids"].clone();
        }
        payload["turn_request_id"] = json!(turn);
        if device.is_some() {
            payload["device_model"] = json!(true);
        }
        store::enqueue(&mut tx, &scope, "chat", command.request_id, &payload).await?
    };
    if let Some(device) = device.as_deref() {
        crate::device_chat::bind(&mut tx, new_job, device).await?;
    }
    tx.commit().await?;
    Ok((
        StatusCode::ACCEPTED,
        success(json!({"job_id":new_job, "turn_request_id":turn})),
    ))
}

#[derive(Deserialize)]
struct FailedJobCursor {
    after: Option<Uuid>,
}

async fn failed_jobs(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Query(cursor): Query<FailedJobCursor>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["chat.view"]).await?;
    let mut rows: Vec<Value> = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('job_id', job.job_id, 'kind', job.kind,
             'request_id', job.request_id, 'state', job.state, 'reason', job.result->>'reason',
             'attempts', job.lease_count, 'finished_at', job.finished_at)
         FROM game_job job
         WHERE job.account_id=$1 AND job.role_id=$2 AND job.state IN ('failed','uncertain')
           AND ($3::uuid IS NULL OR (job.finished_at,job.job_id) <
                (SELECT finished_at,job_id FROM game_job WHERE account_id=$1 AND role_id=$2 AND job_id=$3))
         ORDER BY job.finished_at DESC, job.job_id DESC LIMIT 51",
    )
    .bind(&user.account_id)
    .bind(role_id)
    .bind(cursor.after)
    .fetch_all(&app.pool)
    .await?;
    let has_more = rows.len() > 50;
    rows.truncate(50);
    let next = has_more.then(|| rows.last().and_then(|row| row["job_id"].as_str()));
    Ok(success(json!({"jobs": rows, "next": next.flatten()})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecallModeInput {
    mode: crate::recall::RecallMode,
}

async fn recall_mode(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["models.personal"]).await?;
    let mode = crate::recall::account_mode(&app.pool, &user.account_id).await?;
    Ok(success(json!({"mode":mode})))
}

async fn save_recall_mode(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<RecallModeInput>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["models.personal"]).await?;
    crate::recall::set_account_mode(&app.pool, &user.account_id, input.mode).await?;
    Ok(success(json!({"mode":input.mode})))
}

async fn rebuild_recall(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["models.personal"]).await?;
    use crate::recall::Rebuild;
    match crate::recall::clear_role_vectors(&app.pool, &user.account_id, role_id).await? {
        Rebuild::Queued => Ok(success(json!({"status":"queued"}))),
        Rebuild::MissingRole => Err(ApiError(StatusCode::NOT_FOUND, "role_not_found")),
        Rebuild::FullText => Err(ApiError(
            StatusCode::BAD_REQUEST,
            "recall_requires_semantic_mode",
        )),
    }
}

async fn ready(State(app): State<App>) -> StatusCode {
    if app.runtime.ready() && store::ready(&app.pool).await.is_ok() {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

async fn version() -> Json<Value> {
    Json(
        json!({"component": "game", "commit": option_env!("T2_BUILD_COMMIT").unwrap_or("unknown")}),
    )
}

pub fn router(app: App) -> Router {
    Router::new()
        .route("/api/game/v1/ready", get(ready))
        .route("/api/game/v1/runtime-version", get(version))
        .route(
            "/api/game/v1/account/snapshot",
            get(crate::changes::account_snapshot),
        )
        .route(
            "/api/game/v1/account/changes",
            get(crate::changes::account_changes),
        )
        .route(
            "/api/game/v1/account/recall-mode",
            get(recall_mode).put(save_recall_mode),
        )
        .route(
            "/api/game/v1/roles/{role_id}/recall-rebuild",
            post(rebuild_recall),
        )
        .route(
            "/api/game/v1/role-card-imports/{card_id}",
            get(crate::role_card::preview),
        )
        .route(
            "/api/game/v1/role-card-imports",
            post(
                crate::role_card::import.layer(axum::extract::DefaultBodyLimit::max(
                    crate::shared_avatar::CROP_BODY_LIMIT,
                )),
            ),
        )
        .route(
            "/api/game/v1/roles",
            get(list_roles).post(create_role.layer(axum::extract::DefaultBodyLimit::max(
                128 * 1024 + 3 * crate::shared_reference::MAX_ENCODED,
            ))),
        )
        .route(
            "/api/game/v1/roles/{role_id}/references",
            get(crate::shared_reference::list).post(crate::shared_reference::add.layer(
                axum::extract::DefaultBodyLimit::max(crate::shared_reference::MAX_ENCODED + 4096),
            )),
        )
        .route(
            "/api/game/v1/roles/{role_id}/references/{digest}",
            get(crate::shared_reference::read).delete(crate::shared_reference::remove),
        )
        .route(
            "/api/game/v1/roles/{role_id}/profile",
            put(update_shared_profile),
        )
        .route(
            "/api/game/v1/roles/{role_id}/avatar",
            get(crate::shared_avatar::status).post(crate::shared_avatar::start),
        )
        .route(
            "/api/game/v1/roles/{role_id}/avatar-crops",
            put(crate::shared_avatar::save_crops.layer(
                axum::extract::DefaultBodyLimit::max(crate::shared_avatar::CROP_BODY_LIMIT),
            )),
        )
        .route(
            "/api/game/v1/avatar-jobs/{request_id}",
            axum::routing::delete(crate::shared_avatar::cancel),
        )
        .route(
            "/api/game/v1/roles/{role_id}/avatars/{asset_id}/{variant}",
            get(crate::shared_avatar::download),
        )
        .route(
            "/api/game/v1/account/activity",
            get(crate::account_activity::list).put(crate::account_activity::publish),
         )
        .route("/api/game/v1/roles/{role_id}/grant", put(change_grant))
        .route("/api/game/v1/roles/{role_id}/deletion",
            post(crate::role_deletion::prepare).put(crate::role_deletion::confirm)
                .delete(crate::role_deletion::cancel))
        .route(
            "/api/game/v1/roles/{role_id}/contact",
            get(crate::contact::preferences).put(crate::contact::update_preferences),
        )
        .route(
            "/api/game/v1/roles/{role_id}/interest",
            get(crate::capabilities::interest).put(crate::capabilities::save_interest),
        )
        .route(
            "/api/game/v1/roles/{role_id}/sharing",
            get(crate::capabilities::sharing).put(crate::capabilities::save_sharing),
        )
        .route(
            "/api/game/v1/roles/{role_id}/relationship-policy",
            get(crate::contact::relationship_policy),
        )
        .route(
            "/api/game/v1/roles/{role_id}/relationship-policy/intimacy",
            put(crate::contact::enable_intimacy),
        )
        .route(
            "/api/game/v1/roles/{role_id}/messages",
            get(messages).post(send_message),
        )
        .route("/api/game/v1/jobs/{job_id}", get(job_state))
        .route("/api/game/v1/jobs/{job_id}/device-input", post(crate::device_chat::input))
        .route("/api/game/v1/jobs/{job_id}/device-result", put(crate::device_chat::complete))
        .route(
            "/api/game/v1/jobs/{job_id}/regenerate",
            post(regenerate_chat),
        )
        .route("/api/game/v1/roles/{role_id}/failed-jobs", get(failed_jobs))
        .route(
            "/api/game/v1/roles/{role_id}/attachments/{asset_id}",
            post(image_upload).put(image_upload),
        )
        .route(
            "/api/game/v1/roles/{role_id}/attachments/{asset_id}/download",
            get(download_attachment),
        )
        .route("/api/game/v1/stickers", get(crate::stickers::account_list))
        .route(
            "/api/game/v1/stickers/{id}",
            put(crate::stickers::account_edit).delete(crate::stickers::account_edit),
        )
        .route(
            "/api/game/v1/stickers/uploads/{id}",
            post(crate::stickers::account_upload).put(crate::stickers::account_upload),
        )
        .route(
            "/api/game/v1/stickers/assets/{asset}/download",
            get(crate::stickers::account_download),
        )
        .route(
            "/api/game/v1/roles/{role_id}/stickers",
            get(crate::stickers::role_list),
        )
        .route(
            "/api/game/v1/roles/{role_id}/stickers/{id}",
            put(crate::stickers::role_edit).delete(crate::stickers::role_edit),
        )
        .route(
            "/api/game/v1/roles/{role_id}/stickers/order",
            put(crate::stickers::reorder),
        )
        .route(
            "/api/game/v1/roles/{role_id}/stickers/uploads/{id}",
            post(crate::stickers::role_upload).put(crate::stickers::role_upload),
        )
        .route(
            "/api/game/v1/roles/{role_id}/stickers/assets/{asset}/download",
            get(crate::stickers::role_download),
        )
        .route(
            "/api/game/v1/roles/{role_id}/changes",
            get(crate::changes::changes),
        )
        .route(
            "/api/game/v1/roles/{role_id}/timeline",
            get(crate::content_api::timeline),
        )
        .route("/api/game/v1/roles/{role_id}/card-seeds", get(crate::content_api::card_seeds))
        .route("/api/game/v1/roles/{role_id}/cognition",
            get(crate::cognition::read).put(crate::cognition::change))
        .route("/api/game/v1/roles/{role_id}/developer/{section}",
            get(crate::role_developer::read).put(crate::role_developer::write))
        .route(
            "/api/game/v1/roles/{role_id}/plans",
            get(crate::content_api::plans),
        )
        .route(
            "/api/game/v1/roles/{role_id}/context",
            get(crate::content_api::context).put(crate::content_api::update_context),
        )
        .route(
            "/api/game/v1/roles/{role_id}/facts/{fact_id}",
            put(crate::content_api::revise),
        )
        .layer(axum::extract::DefaultBodyLimit::max(128 * 1024))
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            crate::metrics::http,
        ))
        .with_state(app)
}

pub fn readiness_router(app: App) -> Router {
    Router::new()
        .route("/internal/game/v1/metrics", get(crate::metrics::snapshot))
        .route("/api/game/v1/ready", get(ready))
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            crate::metrics::http,
        ))
        .with_state(app)
}

pub fn internal_router(app: App) -> Router {
    Router::new()
        .route(
            "/internal/game/v1/accounts/{account_id}/purge",
            put(crate::account_purge::purge),
        )
        .route("/internal/game/v1/metrics", get(crate::metrics::snapshot))
        .route(
            "/internal/game/v1/notification-events/{event_id}/validate",
            post(crate::contact::validate_notice),
        )
        .layer(axum::extract::DefaultBodyLimit::max(1024))
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            crate::metrics::http,
        ))
        .with_state(app)
}

pub(crate) fn require_notice_key(app: &App, headers: &HeaderMap) -> Result<(), ApiError> {
    let key = headers
        .get("X-T2-Game-Service")
        .and_then(|value| value.to_str().ok());
    if key.is_some_and(|key| app.platform.accepts_notice_key(key)) {
        return Ok(());
    }
    Err(ApiError(StatusCode::UNAUTHORIZED, "game_service_required"))
}

#[cfg(test)]
mod rich_message_tests {
    use super::*;

    fn parse(parts: Value, quoted_part: Option<i16>) -> SendMessage {
        serde_json::from_value(json!({"request_id":Uuid::new_v4(),"parts":parts,
            "reply_to":quoted_part.map(|_|json!({"cursor":23,"part":2})),"reply_on_part":quoted_part})).unwrap()
    }

    #[test]
    fn ordered_scene_parts_require_quote_on_the_text_bubble() {
        let parts =
            json!([{"type":"action","text":"把相册放下"},{"type":"text","text":"你记得吗"}]);
        let (payload, segments, assets) = parse(parts.clone(), Some(1)).normalized().ok().unwrap();
        assert_eq!(segments[0]["type"], "action");
        assert_eq!(segments[1]["type"], "text");
        assert_eq!(payload["reply_to"], json!({"cursor":23,"part":2}));
        assert_eq!(payload["reply_on_part"], 1);
        assert!(assets.is_empty());
        assert!(matches!(
            parse(parts, Some(0)).normalized(),
            Err(ApiError(_, "CHAT-3010"))
        ));
    }

    #[test]
    fn photos_preserve_order_and_empty_caption_and_reject_duplicates() {
        let ids: Vec<_> = (0..9).map(|_| Uuid::new_v4()).collect();
        let parts = json!([{"type":"photo","attachment_ids":ids,"caption":""}]);
        let (payload, segments, assets) = parse(parts, None).normalized().ok().unwrap();
        assert_eq!(ids, assets);
        assert_eq!(payload["attachment_ids"], json!(ids));
        assert_eq!(segments[0]["caption"], "");
        let duplicate = json!([{"type":"photo","attachment_ids":[ids[0],ids[0]],"caption":""}]);
        assert!(parse(duplicate, None).normalized().is_err());
    }
}

#[cfg(test)]
mod shared_rules_matrix {
    use super::*;

    #[test]
    fn shared_rules_profile_and_gallery() {
        let mut profile = Vec::new();
        for (field, limit) in [
            ("background", 4000), ("appearance", 4000), ("world_setting", 4000),
            ("speech_pattern", 3000), ("extra_rules", 2500), ("source_work", 120),
        ] {
            for count in [0, limit - 1, limit, limit + 1] {
                let value = json!({(field):"角".repeat(count)});
                let accepted = valid_role_profile(&value);
                assert_eq!(accepted, count <= limit, "{field}:{count}");
                profile.push(accepted);
            }
        }
        for (value, accepted) in [
            (json!({"summaries":{"world_setting":"角".repeat(200)}}), true),
            (json!({"summaries":{"world_setting":"角".repeat(201)}}), false),
            (json!({"summaries":{"absent":""}}), false),
            (json!({"background":"行一\n行二\t文字"}), true),
            (json!({"background":"文字\u{1}"}), false),
            (json!({"base_values":{"trust":-0.5}}), true),
        ] {
            assert_eq!(valid_role_profile(&value), accepted);
            profile.push(accepted);
        }

        let mut gallery = Vec::new();
        for len in 0..=10 {
            for duplicate in [false, true] {
                for caption in ["", "  说明  ", "坏\u{1}"] {
                    let mut assets: Vec<_> = (1..=len).map(Uuid::from_u128).collect();
                    if duplicate && len >= 2 {
                        assets[len as usize - 1] = assets[0];
                    }
                    let request: SendMessage = serde_json::from_value(json!({
                        "request_id":Uuid::from_u128(100),
                        "parts":[{"type":"photo","attachment_ids":assets,"caption":caption}]
                    })).unwrap();
                    let value = request.normalized();
                    let accepted = (1..=9).contains(&len)
                        && !(duplicate && len >= 2) && !caption.contains('\u{1}');
                    assert_eq!(value.is_ok(), accepted);
                    if let Ok((payload, segments, returned)) = value {
                        assert_eq!(assets, returned);
                        assert_eq!(payload["attachment_ids"], json!(assets));
                        assert_eq!(segments[0]["caption"], caption);
                    }
                    gallery.push(accepted);
                }
            }
        }
        println!("SHARED_RULES server-profile-gallery: {}", json!([profile, gallery]));
    }
}
