use std::time::Duration;

use crate::postgres::{PgListener, PgPool};
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::time;
use uuid::Uuid;

use crate::api::{identity, success, ApiError, App};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct RoleChange {
    account_id: String,
    role_id: Uuid,
}

pub async fn listen(app: App, lane: crate::runtime::Lane) {
    async fn receive(app: &App, lane: &crate::runtime::Lane) -> Result<(), crate::postgres::Error> {
        let mut listener = PgListener::connect_with(&app.pool).await?;
        listener.listen("t2_game_change").await?;
        lane.tick();
        loop {
            match time::timeout(Duration::from_secs(8), listener.try_recv()).await {
                Ok(Ok(Some(event))) => {
                    if let Ok(change) = serde_json::from_str(event.payload()) {
                        let _ = app.changes.send(change);
                    }
                }
                Ok(Ok(None)) | Err(_) => {
                    crate::postgres::query("SELECT 1")
                        .execute(&mut listener)
                        .await?;
                }
                Ok(Err(error)) => return Err(error),
            }
            lane.tick();
        }
    }
    tokio::select! {
        _ = app.runtime.stopping() => {},
        result = receive(&app, &lane) => {
            if let Err(error) = result {
                let error = crate::store::StoreError::from(error);
                eprintln!("{}", json!({"event":"change_listener_failed","error":error.code()}));
            }
        },
    }
}

#[derive(Deserialize)]
pub(crate) struct Cursor {
    #[serde(default)]
    after: i64,
    timeline: Option<i64>,
}

pub(crate) async fn account_snapshot(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    crate::timezone::apply_identity(&app.pool, &user).await?;
    // A single statement sees the same committed snapshot for the role list and its high-water mark.
    let data = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('position',coalesce((SELECT position FROM game_account_position WHERE account_id=$1),0),
                'deleted_roles',coalesce((SELECT jsonb_agg(role_id) FROM game_deleted_role WHERE account_id=$1),'[]'::jsonb),
                'roles',coalesce((SELECT jsonb_agg(role.data || jsonb_build_object('message_head',
                                      coalesce((SELECT cursor FROM game_message msg WHERE msg.account_id=role.account_id
                                      AND msg.role_id=role.role_id ORDER BY cursor DESC LIMIT 1),0))
                                      ORDER BY role.created_at,role.role_id) FROM game_shared_role role
                                  WHERE role.account_id=$1 AND role.data->>'archived_at' IS NULL),'[]'::jsonb))",
    )
    .bind(&user.account_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(success(data))
}

#[derive(Deserialize)]
pub(crate) struct AccountPosition {
    #[serde(default)]
    after: i64,
}

pub(crate) async fn account_changes(
    State(app): State<App>,
    headers: HeaderMap,
    Query(position): Query<AccountPosition>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view", "chat.view"]).await?;
    if position.after < 0 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_cursor"));
    }
    crate::timezone::apply_identity(&app.pool, &user).await?;
    let mut changes: Vec<Value> = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('position',change.position,'role_id',change.role_id,'kind',CASE WHEN erased.role_id IS NULL THEN change.kind ELSE 'role' END,
                    'message_cursor',CASE WHEN erased.role_id IS NULL THEN change.message_cursor END,
                    'role',CASE WHEN erased.role_id IS NULL THEN role.data ELSE jsonb_build_object(
                         'role_id',erased.role_id,'deleted',true,'archived_at',erased.deleted_at,
                         'name','已删除','profile_revision',1,'media_revision',0,'profile','{}'::jsonb) END,
                    'message',CASE WHEN msg.cursor IS NULL THEN NULL ELSE jsonb_build_object('cursor',msg.cursor,
                        'request_id',msg.request_id,'speaker',msg.speaker,'segments',msg.segments,'created_at',msg.created_at,
                        'reply_to',CASE WHEN msg.reply_cursor IS NOT NULL THEN msg.reply_snapshot || jsonb_build_object('cursor',msg.reply_cursor,'part',msg.reply_part) END,
                        'reply_on_part',msg.reply_on_part,
                        'notice_expires_at',CASE WHEN msg.origin='contact' AND msg.speaker='role'
                         AND active_role.background_enabled AND active_role.archived_at IS NULL
                         AND active_role.sharing_enabled IS DISTINCT FROM false
                         AND active_role.profile->'contact_enabled'='true'::jsonb
                         AND NOT EXISTS(SELECT 1 FROM game_message newer
                             WHERE newer.account_id=msg.account_id AND newer.role_id=msg.role_id
                               AND newer.speaker='player' AND newer.cursor>msg.cursor)
                         AND msg.created_at>now()-make_interval(secs=>$3)
                         THEN floor(extract(epoch FROM msg.created_at))::bigint+$3::bigint END,
                        'attempt',CASE WHEN attempt.job_id IS NULL THEN NULL ELSE jsonb_build_object('job_id',attempt.job_id,
                            'turn_request_id',attempt.turn_request_id,'state',attempt.state,'can_regenerate',attempt.can_regenerate) END) END)
         FROM game_account_change change
         LEFT JOIN game_deleted_role erased ON erased.account_id=change.account_id AND erased.role_id=change.role_id
         LEFT JOIN game_shared_role role ON role.account_id=change.account_id AND role.role_id=change.role_id
                                         AND change.kind='role'
         LEFT JOIN game_message msg ON msg.account_id=change.account_id AND msg.role_id=change.role_id
                                   AND msg.cursor=change.message_cursor
         LEFT JOIN game_role active_role ON active_role.account_id=msg.account_id AND active_role.role_id=msg.role_id
         LEFT JOIN LATERAL (
             SELECT job_id,turn_request_id,state,can_regenerate FROM game_chat_attempt
             WHERE account_id=msg.account_id AND role_id=msg.role_id AND turn_request_id=msg.request_id AND msg.speaker='player'
             ORDER BY created_at DESC,job_id DESC LIMIT 1
         ) attempt ON true
         WHERE change.account_id=$1 AND change.position>$2 ORDER BY change.position LIMIT 101",
    )
    .bind(&user.account_id)
    .bind(position.after)
    .bind(crate::contact::NOTICE_SECONDS as f64)
    .fetch_all(&app.pool)
    .await?;
    let has_more = changes.len() > 100;
    changes.truncate(100);
    let next = changes
        .last()
        .and_then(|row| row["position"].as_i64())
        .unwrap_or(position.after);
    Ok(success(
        json!({"position":next,"changes":changes,"has_more":has_more}),
    ))
}

async fn head(
    pool: &PgPool,
    role: &RoleChange,
    timeline: bool,
) -> Result<(i64, Option<i64>), ApiError> {
    crate::postgres::query_as(
        "SELECT coalesce((SELECT cursor FROM game_message WHERE account_id=$1 AND role_id=$2
                         ORDER BY cursor DESC LIMIT 1),0),
                CASE WHEN $3 THEN coalesce(marker.version,0) END
         FROM game_role LEFT JOIN game_timeline_version marker USING (account_id,role_id)
         WHERE account_id=$1 AND role_id=$2",
    )
    .bind(&role.account_id)
    .bind(role.role_id)
    .bind(timeline)
    .fetch_optional(pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))
}

pub(crate) async fn changes(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Query(cursor): Query<Cursor>,
) -> Result<Json<Value>, ApiError> {
    let mut required = vec!["chat.view"];
    if cursor.timeline.is_some() {
        required.push("roles.view");
    }
    let (_, user) = identity(&app, &headers, &required).await?;
    let scope = RoleChange {
        account_id: user.account_id,
        role_id,
    };
    let mut signal = app.changes.subscribe();
    let deadline = time::Instant::now() + Duration::from_secs(24);
    loop {
        let (messages, timeline) = head(&app.pool, &scope, cursor.timeline.is_some()).await?;
        if messages > cursor.after.max(0)
            || timeline != cursor.timeline
            || time::Instant::now() >= deadline
            || app.runtime.is_stopping()
        {
            return Ok(success(json!({"cursor":messages,"timeline":timeline})));
        }
        tokio::select! {
            _ = app.runtime.stopping() => {},
            _ = time::timeout_at(deadline, async {
                loop {
                    match signal.recv().await {
                        Ok(changed) if changed != scope => continue,
                        _ => break,
                    }
                }
            }) => {},
        }
    }
}
