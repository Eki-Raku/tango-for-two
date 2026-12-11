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
    postgres::{self, PgConnection},
};

const MISSING: ApiError = ApiError(StatusCode::NOT_FOUND, "role_not_found");
const STALE: ApiError = ApiError(StatusCode::CONFLICT, "COMMON-9006");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Setting {
    lineage_id: Uuid,
    enabled: bool,
    expected_revision: i64,
}

async fn interest_data(db: &mut PgConnection, owner: &str, role: Uuid) -> Result<Value, ApiError> {
    let (profile, revision, timezone, date, last): (Value,i64,String,String,Option<Value>) = postgres::query_as(
        "SELECT profile,interest_revision,timezone,to_char(now() AT TIME ZONE timezone,'YYYY-MM-DD'),
          (SELECT jsonb_build_object('state',state,'reason',result->>'reason') FROM game_job
           WHERE account_id=$1 AND role_id=$2 AND kind='life' AND state IN ('succeeded','failed') ORDER BY finished_at DESC LIMIT 1)
         FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL",
    ).bind(owner).bind(role).fetch_optional(&mut *db).await?.ok_or(MISSING)?;
    let facts: Vec<Value> = postgres::query_scalar(
        "SELECT jsonb_build_object('goal',body->>'interest','stage',body->'interest_progress','revision',revision,
                'date',local_day,'time',to_char(created_at AT TIME ZONE $3,'HH24:MI'))
         FROM game_fact WHERE account_id=$1 AND role_id=$2 AND kind='life' AND NOT forgotten
           AND jsonb_typeof(body->'interest_progress')='object' AND body ? 'interest'
         ORDER BY created_at DESC,fact_id DESC",
    ).bind(owner).bind(role).bind(&timezone).fetch_all(db).await?;
    let enabled = profile["interest_enabled"] == true;
    let active_goal = profile["interest"]
        .as_str()
        .filter(|goal| !goal.trim().is_empty());
    let mut goals = Vec::new();
    goals.extend(active_goal);
    for goal in facts.iter().filter_map(|fact| fact["goal"].as_str()) {
        if goals.len() == 3 {
            break;
        }
        if !goals.contains(&goal) {
            goals.push(goal);
        }
    }
    let projects: Vec<_> = goals.into_iter().map(|goal| {
        let recent: Vec<_> = facts.iter().filter(|fact| fact["goal"]==goal).take(6).collect();
        let completed=recent.first().is_some_and(|fact| fact["stage"]["status"]=="completed");
        let results: Vec<_> = recent.iter().map(|fact| {
            let stage=&fact["stage"];
            let decision=if stage["status"]=="completed" { "complete" } else { "continue" };
            json!({"seq":stage["number"],"title":goal,"summary":stage["result"],"date":fact["date"],"time":fact["time"],
                "outcome":stage["status"],"corrected":fact["revision"].as_i64().unwrap_or(1)>1,
                "review":{"stage":goal,"learned":stage["review"],"remaining":"","next_reason":stage["next_step"].as_str().unwrap_or_default(),"decision":decision}})
        }).collect();
        json!({"title":goal,"active":enabled && Some(goal)==active_goal && !completed,
            "paused":!enabled && Some(goal)==active_goal && !completed,"candidate":false,"needs_revision":false,
            "end_reason":completed.then_some("complete"),"project":null,"current_step":null,"results":results})
    }).collect();
    let state = last.as_ref().map(
        |last| match (last["state"].as_str(), last["reason"].as_str()) {
            (_, Some("budget_paused")) => "budget_paused",
            (Some("failed"), _) => "model_failed",
            _ => "ready",
        },
    );
    Ok(
        json!({"enabled":enabled,"lineage_id":role,"revision":revision,"projects":projects,
        "waiting_for_activity":enabled && active_goal.is_none(),"date":date,"timezone":timezone,
        "life":{"reason":state.filter(|state| *state=="budget_paused").unwrap_or(""),"last_outcome":state.map(|state|json!({"state":state}))}}),
    )
}

pub(crate) async fn interest(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.view"]).await?;
    Ok(success(
        interest_data(&mut *app.pool.acquire().await?, &user.account_id, role).await?,
    ))
}

pub(crate) async fn save_interest(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(input): Json<Setting>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.manage"]).await?;
    if input.lineage_id != role {
        return Err(STALE);
    }
    let mut tx = app.pool.begin().await?;
    let updated=postgres::query(
        "UPDATE game_role SET profile=jsonb_set(profile,'{interest_enabled}',to_jsonb($3::boolean)),
            interest_revision=interest_revision+1,capability_revision=capability_revision+1,profile_revision=profile_revision+1
         WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL AND interest_revision=$4",
    ).bind(&user.account_id).bind(role).bind(input.enabled).bind(input.expected_revision).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(STALE);
    }
    let data = interest_data(&mut tx, &user.account_id, role).await?;
    tx.commit().await?;
    Ok(success(data))
}

async fn sharing_data(db: &mut PgConnection, owner: &str, role: Uuid) -> Result<Value, ApiError> {
    let row: Value = postgres::query_scalar(
        "SELECT jsonb_build_object('profile',profile,'enabled',coalesce(sharing_enabled, profile->'contact_enabled'='true',false),
                 'background',background_enabled,'revision',sharing_revision,
                 'time',to_char(now() AT TIME ZONE player_timezone,'HH24:MI'),
                 'role_time',to_char(now() AT TIME ZONE timezone,'HH24:MI'),
                 'blocks',(SELECT plan.blocks FROM game_plan plan WHERE plan.account_id=$1 AND plan.role_id=$2
                           AND plan.local_day=(now() AT TIME ZONE game_role.timezone)::date),
                 'chat_waiting',EXISTS(SELECT 1 FROM game_job WHERE account_id=$1 AND role_id=$2 AND kind='chat'
                            AND state IN ('queued','leased') AND reconcile_until IS NULL),
                 'delivered',(SELECT count(*) FROM game_message WHERE account_id=$1 AND role_id=$2 AND origin='contact'
                       AND (created_at AT TIME ZONE player_timezone)::date=(now() AT TIME ZONE player_timezone)::date),
                 'work',(SELECT contact.state FROM game_job contact WHERE account_id=$1 AND role_id=$2 AND kind='contact'
                       AND state IN ('queued','leased','uncertain')
                       AND (contact.payload->>'expires_at')::bigint>extract(epoch FROM now())
                       AND (contact.payload->>'player_cursor')::bigint=coalesce(
                          (SELECT max(cursor) FROM game_message WHERE account_id=$1 AND role_id=$2 AND speaker='player'),0)
                       AND EXISTS (SELECT 1 FROM game_fact WHERE account_id=$1 AND role_id=$2
                          AND fact_id::text=contact.payload->>'fact_id' AND revision=1 AND NOT forgotten)
                       ORDER BY created_at DESC LIMIT 1),
                 'outcome',(SELECT jsonb_build_object('result',job.result,'state',job.state,
                       'at',floor(extract(epoch FROM job.finished_at))::bigint,
                       'text',(SELECT segments->0->>'text' FROM game_message
                            WHERE account_id=$1 AND role_id=$2 AND origin='contact' AND request_id=job.request_id))
                       FROM game_job job WHERE account_id=$1 AND role_id=$2 AND kind='contact'
                         AND state IN ('failed','succeeded') AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1))
         FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL",
    ).bind(owner).bind(role).fetch_optional(db).await?.ok_or(MISSING)?;
    let profile = &row["profile"];
    let enabled = row["enabled"] == true;
    let frequency = profile["contact_frequency"].as_str().unwrap_or("standard");
    let limit = t2_rules::policy::contact_daily_limit(frequency).map(i64::from);
    let delivered = row["delivered"].as_i64().unwrap_or_default();
    let remaining = limit.map(|limit| (limit - delivered).max(0));
    use jiff::civil::Time;
    use t2_rules::policy::{contact_block, Availability, ContactBlock, ContactContext, QuietHours};
    let parse = |clock: &str| Time::strptime("%H:%M", clock).ok();
    let clock = row["role_time"].as_str().unwrap_or_default();
    let availability = row["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|block| t2_rules::schedule::contains_clock(block, clock))
        .map_or(Availability::Unknown, crate::contact::role_availability);
    let policy = ContactContext {
        archived: false,
        enabled: enabled && profile["contact_enabled"] == true,
        quiet_hours: (profile["quiet_hours_enabled"] != false).then(|| QuietHours {
            start: parse(profile["quiet_start"].as_str().unwrap_or("23:00"))
                .unwrap_or(Time::constant(23, 0, 0, 0)),
            end: parse(profile["quiet_end"].as_str().unwrap_or("07:00"))
                .unwrap_or(Time::constant(7, 0, 0, 0)),
        }),
        account_local_time: row["time"].as_str().and_then(parse).unwrap_or(Time::MIN),
        feedback_reduce_today: false,
        availability,
        reply_in_progress: row["chat_waiting"] == true,
        contact_in_progress: matches!(row["work"].as_str(), Some("leased" | "uncertain")),
        sent_by_role: u32::try_from(delivered).unwrap_or(u32::MAX),
        role_daily_limit: limit.and_then(|limit| u32::try_from(limit).ok()),
    };
    let reason = if !enabled {
        Some("sharing_disabled")
    } else if row["background"] != true {
        Some("proactive_disabled")
    } else {
        match contact_block(&policy) {
            Some(ContactBlock::Disabled) => Some("role_proactive_disabled"),
            Some(ContactBlock::QuietHours) => Some("quiet_hours"),
            Some(ContactBlock::ScheduleNotFree) => Some("schedule_not_free"),
            Some(ContactBlock::ReplyInProgress) => Some("humanized_active"),
            Some(ContactBlock::ContactInProgress) => Some("proactive_active"),
            Some(ContactBlock::RoleDailyLimit) => Some("daily_event_limit"),
            Some(_) => Some("role_proactive_disabled"),
            None if row["work"].is_null() => Some("no_new_experience"),
            None => None,
        }
    };
    let latest = &row["outcome"];
    let outcome = latest["at"].as_i64().map(|at| {
        let reason = latest["result"]["contact"]
            .as_str()
            .or_else(|| latest["result"]["reason"].as_str())
            .unwrap_or_default();
        let (kind, message) = match reason {
            "saved" => ("fired", latest["text"].as_str().unwrap_or("已保存分享")),
            "not_needed" => ("held_silence", "这次近况无需主动分享"),
            "budget_paused" => ("budget_denied", "额度不足，暂未分享"),
            "model_rejected"
            | "model_request_rejected"
            | "invalid_model_reply"
            | "authorization_rejected" => ("technical_failure", "这次分享处理失败"),
            _ => ("cancelled", "这次分享已取消"),
        };
        json!({"kind":kind,"reason":reason,"message":message,"at":at})
    });
    let mut result = json!({"enabled":enabled,"lineage_id":role,"revision":row["revision"],"effective":reason.is_none(),
        "reason":reason,"frequency":frequency,"recent_outcome":outcome});
    if let Some(limit) = limit {
        result["role_limits"] =
            json!({"role_limit":limit,"delivered":delivered,"remaining":remaining});
    }
    Ok(result)
}

pub(crate) async fn sharing(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.view"]).await?;
    Ok(success(
        sharing_data(&mut *app.pool.acquire().await?, &user.account_id, role).await?,
    ))
}

pub(crate) async fn save_sharing(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(input): Json<Setting>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.manage"]).await?;
    if input.lineage_id != role {
        return Err(STALE);
    }
    let mut tx = app.pool.begin().await?;
    let updated=postgres::query(
        "UPDATE game_role SET sharing_enabled=$3,sharing_revision=sharing_revision+1,capability_revision=capability_revision+1
         WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL AND sharing_revision=$4",
    ).bind(&user.account_id).bind(role).bind(input.enabled).bind(input.expected_revision).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(STALE);
    }
    if !input.enabled {
        postgres::query(
            "UPDATE game_job SET state='succeeded',result=jsonb_build_object('contact','disabled'),finished_at=now(),
                 lease_id=NULL,lease_until=NULL,model_payload=NULL,reconcile_until=NULL,payload=compact_game_job_input(payload)
             WHERE account_id=$1 AND role_id=$2 AND kind='contact' AND state IN ('queued','leased','uncertain')",
        ).bind(&user.account_id).bind(role).execute(&mut *tx).await?;
    }
    let data = sharing_data(&mut tx, &user.account_id, role).await?;
    tx.commit().await?;
    Ok(success(data))
}
