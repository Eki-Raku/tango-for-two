use crate::postgres::{PgConnection, Row};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use jiff::civil::Time;
use jiff::tz::TimeZone;
use jiff::SignedDuration;
use jiff::Timestamp;
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use t2_rules::policy::{
    contact_block, contact_daily_limit, Availability, ContactBlock, ContactContext, QuietHours,
};
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    planning,
    store::{self, Job, JobScope, Outcome, StoreError},
};

pub(crate) const NOTICE_SECONDS: i64 = 300;
const CONTACT_FRESHNESS_HOURS: i64 = 12;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ContactPreferences {
    contact_enabled: bool,
    contact_frequency: String,
    quiet_hours_enabled: bool,
    quiet_start: String,
    quiet_end: String,
    allow_intimate_relationship: Option<bool>,
    expected_profile_revision: i32,
    expected_lineage_id: Option<Uuid>,
    expected_boundary_version: Option<i32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EnableIntimacy {
    expected_lineage_id: Uuid,
    expected_boundary_version: i32,
    expected_profile_revision: i32,
}

const STALE: ApiError = ApiError(StatusCode::CONFLICT, "COMMON-9006");
const MISSING: ApiError = ApiError(StatusCode::NOT_FOUND, "role_not_found");

async fn contact_data(db: &mut PgConnection, owner: &str, role: Uuid) -> Result<Value, ApiError> {
    Ok(crate::postgres::query_scalar(
        "SELECT jsonb_build_object('contact_enabled',profile->'contact_enabled',
                   'contact_frequency',profile->'contact_frequency',
                   'quiet_hours_enabled',profile->'quiet_hours_enabled',
                   'quiet_start',profile->'quiet_start','quiet_end',profile->'quiet_end',
                   'profile_revision',profile_revision,'relationship',jsonb_build_object(
                     'allow_intimate_relationship',allow_intimate_relationship,'lineage_id',role_id,'boundary_version',boundary_version))
         FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL",
    ).bind(owner).bind(role).fetch_optional(db).await?.ok_or(MISSING)?)
}

async fn save_preferences(
    db: &mut PgConnection,
    owner: &str,
    role: Uuid,
    profile: Value,
    expected_revision: Option<i32>,
    enable: Option<EnableIntimacy>,
) -> Result<Value, ApiError> {
    let (revision, boundary, allowed): (i32, i32, bool) = crate::postgres::query_as(
        "SELECT profile_revision,boundary_version,allow_intimate_relationship FROM game_role
         WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
    )
    .bind(owner)
    .bind(role)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(MISSING)?;
    if expected_revision.is_some_and(|expected| expected != revision)
        || enable.as_ref().is_some_and(|expected| {
            allowed
                || expected.expected_lineage_id != role
                || expected.expected_boundary_version != boundary
                || expected.expected_profile_revision != revision
        })
    {
        return Err(STALE);
    }
    crate::postgres::query(
        "UPDATE game_role SET profile=profile || $3,
           profile_revision=profile_revision+CASE WHEN $4 OR profile IS DISTINCT FROM profile || $3 THEN 1 ELSE 0 END,
           allow_intimate_relationship=allow_intimate_relationship OR $4,
           boundary_version=boundary_version+CASE WHEN $4 THEN 1 ELSE 0 END,
           sharing_revision=sharing_revision+CASE WHEN sharing_enabled IS NULL AND $3::jsonb ? 'contact_enabled'
              AND (profile->'contact_enabled') IS DISTINCT FROM ($3::jsonb->'contact_enabled') THEN 1 ELSE 0 END
         WHERE account_id=$1 AND role_id=$2",
    ).bind(owner).bind(role).bind(&profile).bind(enable.is_some()).execute(&mut *db).await?;
    crate::postgres::query(
        "UPDATE game_job SET run_after=least(run_after,now()) WHERE account_id=$1 AND role_id=$2
            AND kind='contact' AND state='queued' AND result ? 'waiting_for'",
    )
    .bind(owner)
    .bind(role)
    .execute(&mut *db)
    .await?;
    contact_data(db, owner, role).await
}

pub(crate) async fn preferences(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.view"]).await?;
    Ok(success(
        contact_data(&mut *app.pool.acquire().await?, &user.account_id, role).await?,
    ))
}

pub(crate) async fn update_preferences(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(settings): Json<ContactPreferences>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.manage"]).await?;
    let time_valid = |value: &str| {
        Time::strptime("%H:%M", value).is_ok_and(|time| time.strftime("%H:%M").to_string() == value)
    };
    if !matches!(
        settings.contact_frequency.as_str(),
        "standard" | "balanced" | "low"
    ) || !time_valid(&settings.quiet_start)
        || !time_valid(&settings.quiet_end)
        || settings.allow_intimate_relationship == Some(false)
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "invalid_contact_preferences",
        ));
    }
    let enable = match (
        settings.allow_intimate_relationship,
        settings.expected_lineage_id,
        settings.expected_boundary_version,
    ) {
        (Some(true), Some(expected_lineage_id), Some(expected_boundary_version)) => {
            Some(EnableIntimacy {
                expected_lineage_id,
                expected_boundary_version,
                expected_profile_revision: settings.expected_profile_revision,
            })
        }
        (None, None, None) => None,
        _ => return Err(STALE),
    };
    let mut tx = app.pool.begin().await?;
    let profile = save_preferences(&mut tx,&user.account_id,role,json!({
        "contact_enabled":settings.contact_enabled,"contact_frequency":settings.contact_frequency,
        "quiet_hours_enabled":settings.quiet_hours_enabled,"quiet_start":settings.quiet_start,"quiet_end":settings.quiet_end,
    }),Some(settings.expected_profile_revision),enable).await?;
    tx.commit().await?;
    Ok(success(profile))
}

fn relationship_view(data: &Value) -> Value {
    let relationship = &data["relationship"];
    let allowed = relationship["allow_intimate_relationship"] == true;
    json!({
        "allow_intimate_relationship":allowed,"lineage_id":relationship["lineage_id"],
        "boundary_version":relationship["boundary_version"],"profile_revision":data["profile_revision"],
        "intimacy_setting_locked":allowed,
        "relationship_policy":{"stage":"stranger","relationship_track":{"type":"undetermined","source":"fallback","locked":false,"warnings":[]},
            "source":"fallback","allow_intimate_relationship":allowed,
            "expression_boundary":{"allow_romantic_expression":false},"memory_depth":{},
            "proactive_boundary":{},"event_plan_event_types":[],"warnings":[]},
        "relationship_summary":{"text":"","source":"conservative_fallback","is_fallback":true,"warnings":[]},
        "relationship_health":{"status":"fallback","blockers":[],"warnings":[]}
    })
}

pub(crate) async fn relationship_policy(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &[]).await?;
    if !user
        .permissions
        .iter()
        .any(|permission| matches!(permission.as_str(), "chat.view" | "roles.view"))
    {
        return Err(ApiError(StatusCode::FORBIDDEN, "permission_denied"));
    }
    let data = contact_data(&mut *app.pool.acquire().await?, &user.account_id, role).await?;
    Ok(success(relationship_view(&data)))
}

pub(crate) async fn enable_intimacy(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(command): Json<EnableIntimacy>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let mut tx = app.pool.begin().await?;
    let data = save_preferences(
        &mut tx,
        &user.account_id,
        role,
        json!({}),
        None,
        Some(command),
    )
    .await?;
    tx.commit().await?;
    Ok(success(relationship_view(&data)))
}

pub async fn cancel_after_reply(
    db: &mut PgConnection,
    scope: &JobScope,
    cursor: i64,
) -> Result<(), StoreError> {
    crate::postgres::query(
        "UPDATE game_job SET state='succeeded',result=jsonb_build_object('contact','player_replied'),
           model_payload=NULL,payload=compact_game_job_input(payload),finished_at=now(),
           lease_id=NULL,lease_until=NULL,reconcile_until=NULL
         WHERE account_id=$1 AND role_id=$2 AND kind='contact'
          AND state IN ('queued','leased','uncertain') AND (payload->>'player_cursor')::bigint<$3",
    ).bind(&scope.account_id).bind(scope.role_id).bind(cursor).execute(db).await?;
    Ok(())
}

async fn latest_player_cursor(db: &mut PgConnection, job: &Job) -> Result<i64, StoreError> {
    Ok(crate::postgres::query_scalar(
        "SELECT coalesce(max(cursor), 0) FROM game_message WHERE account_id=$1 AND role_id=$2 AND speaker='player'",
    ).bind(&job.scope.account_id).bind(job.scope.role_id).fetch_one(db).await?)
}

pub async fn maybe_enqueue(
    db: &mut PgConnection,
    job: &Job,
    body: &Value,
) -> Result<(), StoreError> {
    let enabled: bool = crate::postgres::query_scalar(
        "SELECT coalesce(profile->'contact_enabled' = 'true'::jsonb, false) AND sharing_enabled IS DISTINCT FROM false
         FROM game_role WHERE account_id=$1 AND role_id=$2",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .fetch_one(&mut *db)
    .await?;
    if enabled {
        let cursor = latest_player_cursor(db, job).await?;
        store::enqueue(
            db,
            &job.scope,
            "contact",
            job.job_id,
            &json!({
                "experience":body["experience"], "player_cursor":cursor,
                "fact_id":job.job_id, "expires_at":(Timestamp::now() + SignedDuration::from_hours(CONTACT_FRESHNESS_HOURS)).as_second(),
            }),
        )
        .await?;
    }
    Ok(())
}

pub(crate) fn role_availability(block: &Value) -> Availability {
    match (
        block["activity_type"].as_str(),
        block["interruptibility"].as_str(),
    ) {
        (Some("sleep"), _) | (_, Some("blocked")) => Availability::Blocked,
        (_, Some("delayed")) => Availability::Delayed,
        (_, Some("free")) => Availability::Free,
        _ => Availability::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::Date;

    #[test]
    fn bundled_iana_zone_preserves_contact_clock_at_dst_edges() {
        let zone = TimeZone::get("America/New_York").unwrap();
        for (local, expected) in [
            (
                Date::constant(2026, 3, 8).at(2, 30, 0, 0),
                "2026-03-08T07:00:00Z",
            ),
            (
                Date::constant(2026, 11, 1).at(1, 30, 0, 0),
                "2026-11-01T05:30:00Z",
            ),
        ] {
            assert_eq!(
                t2_rules::time::first_available_local_instant(&zone, local),
                Some(expected.parse().unwrap())
            );
        }
    }
}

enum Gate {
    Send,
    Wait(Timestamp, &'static str),
    Cancel(&'static str),
}

fn expiry(job: &Job) -> Option<Timestamp> {
    Timestamp::from_second(job.payload["expires_at"].as_i64()?).ok()
}

async fn evaluate(db: &mut PgConnection, job: &Job) -> Result<Gate, StoreError> {
    let row = crate::postgres::query(
        "SELECT profile, sharing_enabled, timezone, player_timezone, now() AS current_time,
                EXISTS (SELECT 1 FROM game_fact WHERE account_id=$1 AND role_id=$2
                   AND fact_id=$3::text::uuid AND NOT forgotten AND revision=1) AS valid_experience,
                EXISTS (SELECT 1 FROM game_job WHERE account_id=$1 AND role_id=$2 AND kind='chat'
                   AND state IN ('queued','leased') AND reconcile_until IS NULL) AS reply_in_progress
         FROM game_role WHERE account_id=$1 AND role_id=$2 AND grant_revision=$4
            AND background_enabled AND archived_at IS NULL FOR UPDATE",
    ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(job.payload["fact_id"].as_str()).bind(job.grant_revision)
       .fetch_optional(&mut *db).await?;
    let Some(row) = row else {
        return Ok(Gate::Cancel("grant_changed"));
    };
    let now = row
        .try_get::<jiff_sqlx::Timestamp, _>("current_time")?
        .to_jiff();
    let Some(expires) = expiry(job).filter(|expires| *expires > now) else {
        return Ok(Gate::Cancel("expired"));
    };
    if job.payload["player_cursor"].as_i64() != Some(latest_player_cursor(db, job).await?) {
        return Ok(Gate::Cancel("player_replied"));
    }
    if !row.try_get::<bool, _>("valid_experience")? {
        return Ok(Gate::Cancel("source_changed"));
    }
    let profile: Value = row.try_get("profile")?;
    let player_zone = TimeZone::get(&row.try_get::<String, _>("player_timezone")?)
        .map_err(|_| StoreError::Schema)?;
    let role_zone =
        TimeZone::get(&row.try_get::<String, _>("timezone")?).map_err(|_| StoreError::Schema)?;
    let player_now = now.to_zoned(player_zone.clone());
    let role_now = now.to_zoned(role_zone.clone());
    let day_start = t2_rules::time::local_date_boundary(&player_zone, player_now.date())
        .ok_or(StoreError::Schema)?
        .first;
    let count: i64 = crate::postgres::query_scalar(
        "SELECT count(*) FROM game_message WHERE account_id=$1 AND role_id=$2 AND origin='contact'
         AND created_at >= $3 AND created_at <= $4 AND (created_at AT TIME ZONE $5)::date=$6",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(day_start.to_sqlx())
    .bind(now.to_sqlx())
    .bind(player_zone.iana_name().ok_or(StoreError::Schema)?)
    .bind(player_now.date().to_sqlx())
    .fetch_one(&mut *db)
    .await?;
    let parse_hour = |key: &str, default| {
        profile[key]
            .as_str()
            .and_then(|text| Time::strptime("%H:%M", text).ok())
            .unwrap_or(default)
    };
    let quiet_hours = (profile["quiet_hours_enabled"] != false).then(|| QuietHours {
        start: parse_hour("quiet_start", Time::constant(23, 0, 0, 0)),
        end: parse_hour("quiet_end", Time::constant(7, 0, 0, 0)),
    });
    let plan = planning::day_plan(&mut *db, &job.scope, role_now.date()).await?;
    let blocks: &[Value] = plan
        .as_ref()
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let clock = role_now.strftime("%H:%M").to_string();
    let current = blocks.iter().find(|block| t2_rules::schedule::contains_clock(block, &clock));
    let policy = ContactContext {
        archived: false,
        enabled: profile["contact_enabled"] == true
            && row.try_get::<Option<bool>, _>("sharing_enabled")? != Some(false),
        quiet_hours,
        account_local_time: player_now.time(),
        feedback_reduce_today: false,
        availability: current.map_or(Availability::Unknown, role_availability),
        reply_in_progress: row.try_get("reply_in_progress")?,
        contact_in_progress: false,
        sent_by_role: u32::try_from(count).unwrap_or(u32::MAX),
        role_daily_limit: contact_daily_limit(
            profile["contact_frequency"].as_str().unwrap_or("standard"),
        ),
    };
    let Some(block) = contact_block(&policy) else {
        return Ok(Gate::Send);
    };
    let time = match block {
        ContactBlock::Disabled => return Ok(Gate::Cancel("disabled")),
        ContactBlock::QuietHours => quiet_hours
            .and_then(|hours| {
                let mut day = player_now.date();
                if hours.start > hours.end && player_now.time() >= hours.start {
                    day = day.tomorrow().ok()?;
                }
                t2_rules::time::first_available_local_instant(&player_zone, day.to_datetime(hours.end))
            })
            .map(|time| (time, "quiet_hours")),
        ContactBlock::RoleDailyLimit => {
            t2_rules::time::next_local_day_start(&player_zone, player_now.date()).map(|time| (time, "daily_limit"))
        }
        ContactBlock::ScheduleNotFree => blocks
            .iter()
            .filter(|block| role_availability(block) != Availability::Blocked)
            .filter_map(|block| {
                block["start"]
                    .as_str()
                    .and_then(|s| Time::strptime("%H:%M", s).ok())
            })
            .filter(|time| *time > role_now.time())
            .min()
            .and_then(|time| t2_rules::time::first_available_local_instant(&role_zone, role_now.date().to_datetime(time)))
            .or_else(|| t2_rules::time::next_local_day_start(&role_zone, role_now.date()))
            .map(|time| (time, "role_unavailable")),
        ContactBlock::ReplyInProgress => return Ok(Gate::Wait(expires, "player_reply_pending")),
        _ => return Ok(Gate::Cancel("policy_changed")),
    };
    Ok(match time {
        Some((when, reason)) if when > now && when < expires => Gate::Wait(when, reason),
        _ => Gate::Cancel("stale_opportunity"),
    })
}

async fn intercept(db: &mut PgConnection, job: &Job, gate: Gate) -> Result<bool, StoreError> {
    match gate {
        Gate::Send => Ok(false),
        Gate::Wait(when, reason) => {
            store::defer(db, job, when, reason).await?;
            Ok(true)
        }
        Gate::Cancel(reason) => {
            store::finish(db, job, Outcome::Completed(json!({"contact":reason}))).await?;
            Ok(true)
        }
    }
}

pub async fn prepare_clock(app: &App, job: &Job) -> Result<bool, StoreError> {
    let clock = app.platform.contact_timezone(job).await;
    let mut tx = app.pool.begin().await?;
    let gate = match clock {
        Ok(clock) => {
            crate::timezone::apply_contact(&mut tx, &job.scope, job.grant_revision, &clock).await?;
            evaluate(&mut tx, job).await?
        }
        Err(error)
            if matches!(
                error.status,
                Some(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
            ) =>
        {
            Gate::Cancel("grant_changed")
        }
        Err(_) => {
            let retry = Timestamp::now() + SignedDuration::from_secs(90);
            if expiry(job).is_some_and(|expiry| retry < expiry) {
                Gate::Wait(retry, "player_clock_unavailable")
            } else {
                Gate::Cancel("stale_opportunity")
            }
        }
    };
    let blocked = intercept(&mut tx, job, gate).await?;
    tx.commit().await?;
    Ok(blocked)
}

pub async fn check_before_model(db: &mut PgConnection, job: &Job) -> Result<bool, StoreError> {
    let gate = evaluate(db, job).await?;
    intercept(db, job, gate).await
}

pub async fn recent_conversation(
    db: &mut PgConnection,
    job: &Job,
) -> Result<Vec<Value>, StoreError> {
    let rows: Vec<Value> = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('speaker',message.speaker,'segments',message.segments,
             'cursor',message.cursor,'reply_cursor',message.reply_cursor,
             'descriptions',coalesce(fact.body->'image_descriptions',
                  CASE WHEN fact.body->>'image_description' IS NOT NULL THEN jsonb_build_array(fact.body->>'image_description') END),
             'source',CASE WHEN fact.fact_id IS NOT NULL THEN jsonb_build_object('id',fact.fact_id,'revision',fact.revision) END)
         FROM game_message AS message
         LEFT JOIN game_job source ON source.account_id=message.account_id AND source.role_id=message.role_id
              AND source.turn_request_id=message.request_id AND source.kind='chat' AND source.state='succeeded' AND message.origin='chat'
         LEFT JOIN game_fact fact ON fact.account_id=message.account_id AND fact.role_id=message.role_id
              AND fact.fact_id=CASE WHEN message.origin='contact' THEN message.request_id ELSE source.job_id END
         WHERE message.account_id=$1 AND message.role_id=$2 AND coalesce(NOT fact.forgotten AND fact.revision=1,true)
         ORDER BY message.cursor DESC LIMIT 8",
    ).bind(&job.scope.account_id).bind(job.scope.role_id).fetch_all(&mut *db).await?;
    let mut conversation = Vec::new();
    for row in rows.into_iter().rev() {
        let text = crate::worker::format_background_segments(&row["segments"]);
        if text.is_empty() {
            continue;
        }
        let mut item = json!({"speaker":row["speaker"],"text":text,"source":row["source"]});
        if row["descriptions"].is_array() {
            item["photo_descriptions"] = row["descriptions"].clone();
        }
        if row["reply_cursor"].is_number() {
            if let Some((part, source)) = crate::worker::trusted_quote(
                db,
                &job.scope,
                row["cursor"].as_i64().ok_or(StoreError::Schema)?,
            )
            .await?
            {
                let quote = crate::worker::format_background_segments(&json!([part]));
                if !quote.is_empty() {
                    item["quote"] = json!(quote.chars().take(400).collect::<String>());
                    item["quote_source"] = json!(source);
                }
            }
        }
        conversation.push(item);
    }
    Ok(conversation)
}

pub async fn persist(db: &mut PgConnection, job: &Job, text: &str) -> Result<(), StoreError> {
    let gate = evaluate(db, job).await?;
    if intercept(db, job, gate).await? {
        return Ok(());
    }
    if !store::finish(db, job, Outcome::Completed(json!({"contact": "saved"}))).await? {
        return Ok(());
    }
    let row = crate::postgres::query(
        "INSERT INTO game_message (account_id,role_id,request_id,speaker,segments,origin)
         VALUES ($1,$2,$3,'role',$4,'contact') RETURNING cursor",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(job.request_id)
    .bind(json!([{"type":"text","text":text,"delay_seconds":0}]))
    .fetch_one(&mut *db)
    .await?;
    let cursor: i64 = row.try_get("cursor")?;
    store::enqueue(
        db,
        &job.scope,
        "push",
        Uuid::new_v5(&job.request_id, b"push"),
        &json!({"cursor":cursor}),
    )
    .await?;
    Ok(())
}

pub(crate) async fn dispatch(app: &crate::api::App, job: &Job) -> Result<(), StoreError> {
    let cursor = job.payload["cursor"].as_i64();
    let item = crate::postgres::query(
        "SELECT role.name, message.segments->0->>'text' AS preview,
                floor(extract(epoch from message.created_at))::bigint + $5 AS expires_at
         FROM game_role role JOIN game_message message USING (account_id, role_id)
         WHERE role.account_id=$1 AND role.role_id=$2 AND role.grant_revision=$3
             AND role.archived_at IS NULL AND role.background_enabled AND role.sharing_enabled IS DISTINCT FROM false
             AND role.profile->'contact_enabled'='true'::jsonb
             AND message.cursor=$4 AND message.origin='contact'",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(job.grant_revision)
    .bind(cursor)
    .bind(NOTICE_SECONDS)
    .fetch_optional(&app.pool)
    .await?;
    let outcome = if let Some(item) = item {
        let name: String = item.try_get("name")?;
        let preview: String = item.try_get("preview")?;
        let expires_at: i64 = item.try_get("expires_at")?;
        match app
            .platform
            .notify(job, cursor.unwrap_or_default(), expires_at, &name, &preview)
            .await
        {
            Ok(receipt) => Outcome::Completed(
                json!({"registration_status":receipt.status,"targets":receipt.targets}),
            ),
            Err(error) if error.status.is_some_and(|status| status.is_client_error()) => {
                Outcome::Failed("push_rejected")
            }
            Err(_) => Outcome::Retry,
        }
    } else {
        Outcome::Failed("contact_unavailable")
    };
    let mut connection = app.pool.acquire().await?;
    store::finish(&mut connection, job, outcome).await?;
    Ok(())
}

#[derive(serde::Deserialize)]
pub(crate) struct NoticeScope {
    account_id: String,
    role_id: Uuid,
    grant_revision: i32,
    message_cursor: i64,
    expires_at: i64,
}

pub(crate) async fn validate_notice(
    axum::extract::State(app): axum::extract::State<crate::api::App>,
    axum::extract::Path(event): axum::extract::Path<Uuid>,
    headers: axum::http::HeaderMap,
    axum::Json(scope): axum::Json<NoticeScope>,
) -> Result<axum::Json<Value>, crate::api::ApiError> {
    crate::api::require_notice_key(&app, &headers)?;
    let allowed: bool = crate::postgres::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM game_job AS job
             JOIN game_role AS role USING (account_id, role_id)
             JOIN game_message AS message USING (account_id, role_id)
             WHERE job.account_id=$1 AND job.role_id=$2 AND job.request_id=$3 AND job.kind='push'
               AND job.grant_revision=$4 AND role.grant_revision=$4 AND role.archived_at IS NULL
               AND role.background_enabled AND role.sharing_enabled IS DISTINCT FROM false AND role.profile->'contact_enabled' = 'true'::jsonb
               AND job.payload->'cursor' = to_jsonb($5::bigint)
               AND message.cursor=$5 AND message.origin='contact'
               AND floor(extract(epoch from message.created_at))::bigint + $6 = $7
               AND $7 > extract(epoch from now())
               AND NOT EXISTS (
                    SELECT 1 FROM game_message AS newer
                    WHERE newer.account_id=$1 AND newer.role_id=$2
                      AND newer.speaker='player' AND newer.cursor>$5
               )
         )",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(event)
    .bind(scope.grant_revision)
    .bind(scope.message_cursor)
    .bind(NOTICE_SECONDS)
    .bind(scope.expires_at)
    .fetch_one(&app.pool)
    .await?;
    Ok(crate::api::success(json!({"allowed":allowed})))
}
