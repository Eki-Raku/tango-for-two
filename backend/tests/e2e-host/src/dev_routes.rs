use super::{
    blocking, dev_workshop, life_routes, memory_routes, success, ApiResult, Host, JsonPayload,
};
use axum::{
    extract::{MatchedPath, Path, Query, State},
    routing::{get, post},
    Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use t2_core::{
    life,
    role_assets::RoleAssets,
    storage::{local_chat, task_center},
    workshop, DomainResult, T2Error,
};

pub(super) fn router() -> Router<Host> {
    Router::new()
        .route("/api/role/delete", post(delete_role))
        .route("/api/role/{role}/personality-debug", get(personality))
        .route("/api/role/personality", get(personality_query))
        .route("/api/role/{role}/card", get(export_card))
        .route("/api/role/card/{role}", get(export_card))
        .route(
            "/api/role/avatar/generate/start",
            post(dev_workshop::start_avatar_raw),
        )
        .route("/api/role/avatar/delete", post(delete_avatar))
        .route("/api/role/preset", get(|| async { success(json!([])) }))
        .route(
            "/api/character/workshop/tasks/{id}/cancel",
            post(dev_workshop::cancel),
        )
        .route(
            "/api/character/workshop/tasks/{id}/skip-search",
            post(dev_workshop::skip_search),
        )
        .route(
            "/api/character/workshop/avatar/start",
            post(dev_workshop::start_avatar),
        )
        .route("/api/relationship/aggregate", get(relationship_read))
        .route("/api/relationship/cognition", get(relationship_read))
        .route(
            "/api/relationship/cognition/history",
            get(relationship_read),
        )
        .route("/api/relationship/debug", get(relationship_read))
        .route(
            "/api/relationship/cognition/correct",
            post(change_cognition),
        )
        .route("/api/relationship/cognition/forget", post(change_cognition))
        .route(
            "/api/relationship/cognition/hypotheses/confirm",
            post(change_cognition),
        )
        .route(
            "/api/relationship/cognition/audit/{action}/undo",
            post(undo_cognition),
        )
        .route("/api/character/{role}/bond", get(character_read))
        .route(
            "/api/character/{role}/relationship-debug",
            get(character_read),
        )
        .route("/api/character/{role}/life-snapshot", get(character_read))
        .route("/api/chat/chapters", get(chapters))
        .route("/api/chat/history/search", post(chat_query))
        .route("/api/chat/search", post(chat_query))
        .route("/api/chat/history/days", post(chat_query))
        .route("/api/chat/message/delete-failed", post(delete_failed))
        .route("/api/chat/typing", post(typing))
        .merge(memory_routes::dev_router())
        .route("/api/schedule/day", get(life_routes::day))
        .route(
            "/api/schedule/today/ensure",
            post(life_routes::ensure_today),
        )
        .route("/api/proactive/status", get(proactive_read))
        .route(
            "/api/proactive/preferences",
            get(proactive_read).put(proactive_write),
        )
        .route(
            "/api/proactive/life-intensity",
            get(proactive_read).put(proactive_write),
        )
        .route(
            "/api/proactive/interest-project",
            get(proactive_read).put(proactive_write),
        )
        .route(
            "/api/proactive/sharing-capability",
            get(proactive_read).put(proactive_write),
        )
        .route(
            "/api/proactive/deep-recall",
            get(proactive_read).put(proactive_write),
        )
        .route("/api/proactive/cost-preview", get(proactive_read))
        .route("/api/proactive/cost-estimate", get(proactive_read))
        .route("/api/proactive/usage", get(proactive_read))
        .route("/api/proactive/capability-tree", get(proactive_read))
        .route("/api/proactive/life-snapshot", get(proactive_read))
        .route("/api/proactive/feedback", post(feedback))
        .route("/api/tasks", get(tasks))
        .route("/api/tasks/workshop/{id}/recovery", get(workshop_recovery))
        .route("/api/tasks/workshop/{id}/cancel", post(cancel_task))
        .route("/api/tasks/avatar/{id}/cancel", post(cancel_avatar))
        .route(
            "/api/tasks/avatar/{id}/retry",
            post(dev_workshop::retry_avatar),
        )
        .route(
            "/api/tasks/embedding/{id}/memories",
            get(embedding_memories),
        )
        .route("/api/tasks/embedding/{id}/retry", post(embedding_retry))
        .route(
            "/api/features/availability",
            get(|| async { success(json!({"schema_version":1,"features":{}})) }),
        )
}

pub(super) fn id(value: &Value, field: &str) -> DomainResult<i64> {
    value[field]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or_else(|| T2Error::Validation(format!("invalid {field}")))
}

fn assets(account: &super::LocalAccount) -> RoleAssets<'_> {
    RoleAssets::new(&account.db, &account.gate, &account.stamp)
}

async fn delete_role(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            assets(account).delete_role(id(&input, "role_id")?)
        })
        .await?,
    ))
}

async fn delete_avatar(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            assets(account).set_role_images(id(&input, "role_id")?, None, None, None)
        })
        .await?,
    ))
}

async fn export_card(State(host): State<Host>, Path(role): Path<i64>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| assets(account).export_card(role)).await?,
    ))
}

async fn personality(State(host): State<Host>, Path(role): Path<i64>) -> ApiResult {
    read_personality(host, role).await
}

async fn personality_query(
    State(host): State<Host>,
    Query(scope): Query<super::RoleScope>,
) -> ApiResult {
    read_personality(host, scope.role_id).await
}

async fn read_personality(host: Host, role: i64) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let role = assets(account).role_config(role)?;
            Ok(json!({"base_point":role["base_point"],"event_deltas":role["event_deltas"]}))
        })
        .await?,
    ))
}

#[derive(Deserialize)]
struct RoleQuery {
    role_id: i64,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn relationship_read(
    State(host): State<Host>,
    path: MatchedPath,
    Query(query): Query<RoleQuery>,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let assets = assets(account);
            let role = query.role_id;
            match path.as_str() {
                "/api/relationship/aggregate" => assets.relationship_overview(role, false),
                "/api/relationship/cognition" => assets.relationship_cognition(role),
                "/api/relationship/cognition/history" => {
                    assets.cognition_history(role, query.limit.unwrap_or(40))
                }
                "/api/relationship/debug" => assets.relationship_debug(role),
                _ => unreachable!(),
            }
        })
        .await?,
    ))
}

async fn change_cognition(
    State(host): State<Host>,
    path: MatchedPath,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let kind = match path.as_str() {
        "/api/relationship/cognition/correct" => "correct",
        "/api/relationship/cognition/forget" => "forget",
        "/api/relationship/cognition/hypotheses/confirm" => "confirm_hypothesis",
        _ => unreachable!(),
    };
    Ok(success(
        blocking(host, move |account| {
            assets(account).change_cognition(id(&input, "role_id")?, &input, kind)
        })
        .await?,
    ))
}

async fn undo_cognition(
    State(host): State<Host>,
    Path(action): Path<String>,
    JsonPayload(mut input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let role = id(&input, "role_id")?;
            input["action_id"] = json!(action);
            assets(account).change_cognition(role, &input, "undo")
        })
        .await?,
    ))
}

async fn character_read(
    State(host): State<Host>,
    path: MatchedPath,
    Path(role): Path<i64>,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| match path.as_str() {
            "/api/character/{role}/bond" => assets(account).relationship_overview(role, false),
            "/api/character/{role}/relationship-debug" => assets(account).relationship_debug(role),
            "/api/character/{role}/life-snapshot" => {
                account.db.read(&account.gate, &account.stamp, |conn| {
                    life::companion_snapshot(
                        conn,
                        account.scope.user_id(),
                        role,
                        jiff::Timestamp::now(),
                    )
                })
            }
            _ => unreachable!(),
        })
        .await?,
    ))
}

async fn chapters(State(host): State<Host>, Query(scope): Query<super::RoleScope>) -> ApiResult {
    Ok(success(blocking(host, move |account| {
        assets(account).role_config(scope.role_id)?;
        account.db.read(&account.gate, &account.stamp, |conn| {
            let mut stmt = conn.prepare(
                "SELECT id,lineage_id,title,status,active_marker='active',created_at,updated_at,
                        parent_chapter_id,forked_from_history_id,archived_at
                 FROM chat_chapter WHERE user_id=?1 AND role_id=?2 ORDER BY id DESC",
            )?;
            let items = stmt.query_map((account.scope.user_id(), scope.role_id), |row| {
                Ok(json!({
                    "id":row.get::<_,i64>(0)?,"role_id":scope.role_id,
                    "lineage_id":row.get::<_,Option<String>>(1)?,"title":row.get::<_,String>(2)?,
                    "status":row.get::<_,String>(3)?,"is_active":row.get::<_,Option<bool>>(4)?.unwrap_or(false),
                    "created_at":row.get::<_,String>(5)?,"updated_at":row.get::<_,String>(6)?,
                    "parent_chapter_id":row.get::<_,Option<i64>>(7)?,
                    "forked_from_history_id":row.get::<_,Option<i64>>(8)?,"archived_at":row.get::<_,Option<f64>>(9)?,
                }))
            })?.collect::<Result<Vec<_>, _>>()?;
            Ok(json!({"active_chapter_id":items.iter().find(|item|item["is_active"] == true).map(|item| &item["id"]), "items":items}))
        })
    }).await?))
}

async fn chat_query(
    State(host): State<Host>,
    path: MatchedPath,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                let owner = account.scope.user_id();
                if path.as_str() == "/api/chat/history/days" {
                    local_chat::history_days(conn, owner, &input)
                } else {
                    local_chat::search_history(conn, owner, &input)
                }
            })
        })
        .await?,
    ))
}

async fn delete_failed(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                local_chat::delete_failed(tx, account.scope.user_id(), &input, now_seconds())
            })
        })
        .await?,
    ))
}

fn now_seconds() -> f64 {
    jiff::Timestamp::now().as_millisecond() as f64 / 1000.0
}

async fn typing(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let role = id(&input, "role_id")?;
            let chapter = id(&input, "chapter_id")?;
            let state = input["state"]
                .as_str()
                .filter(|state| matches!(*state, "typing" | "idle"))
                .ok_or_else(|| T2Error::Validation("invalid typing state".into()))?;
            account.db.read(&account.gate, &account.stamp, |conn| {
                let active: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM chat_chapter WHERE user_id=?1 AND role_id=?2
                    AND id=?3 AND active_marker='active' AND status='active')",
                    (account.scope.user_id(), role, chapter),
                    |row| row.get(0),
                )?;
                if !active {
                    return Err(T2Error::LocalRoleConflict);
                }
                Ok(json!({"accepted":true,"role_id":role,"chapter_id":chapter,"state":state}))
            })
        })
        .await?,
    ))
}

async fn proactive_read(
    State(host): State<Host>,
    path: MatchedPath,
    Query(scope): Query<super::RoleScope>,
) -> ApiResult {
    Ok(success(blocking(host, move |account| {
        let owner = account.scope.user_id();
        let role = scope.role_id;
        let now = jiff::Timestamp::now();
        account.db.read(&account.gate, &account.stamp, |conn| match path.as_str() {
            "/api/proactive/status" => {
                let snapshot = life::companion_snapshot(conn, owner, role, now)?;
                let (kind, label) = match snapshot["presence_state"].as_str() {
                    Some("available") => ("available", "有空"),
                    Some("occupied") => ("blocked", "忙碌中"),
                    Some("quiet") => ("sleeping", "休息中"),
                    _ => ("unknown", "状态待确认"),
                };
                Ok(json!({"role_id":role,"kind":kind,"status":kind,"label":label}))
            }
            "/api/proactive/preferences" => life::contact_preferences(conn, owner, role),
            "/api/proactive/life-intensity" => life::life_intensity_status(conn, owner, role, now),
            "/api/proactive/interest-project" => life::interest_status(conn, owner, role),
            "/api/proactive/sharing-capability" => life::sharing_status(conn, owner, role),
            "/api/proactive/deep-recall" => life::deep_recall_status(conn, owner, role),
            "/api/proactive/life-snapshot" => life::companion_snapshot(conn, owner, role, now),
            "/api/proactive/cost-preview" | "/api/proactive/cost-estimate" => {
                let intensity = life::life_intensity_status(conn, owner, role, now)?;
                let interest = life::interest_status(conn, owner, role)?;
                Ok(json!({
                    "role_id":role,"lineage_id":intensity["lineage_id"],"cycle":{"grant":null},
                    "saved":{"intensity":intensity["intensity"],"interest":interest["enabled"]},
                    "nodes":{},"basis":"本机开发宿主没有计价模型","notes":[]
                }))
            }
            "/api/proactive/usage" | "/api/proactive/capability-tree" => {
                life::life_intensity_status(conn, owner, role, now)?;
                // Show a local calendar window without implying a platform billing cycle.
                let date = now.to_zoned(jiff::tz::TimeZone::UTC).date();
                let start = date.with().day(1).build().map_err(|_| T2Error::LocalRoleConflict)?;
                let end = start.checked_add(jiff::Span::new().months(1)).map_err(|_| T2Error::LocalRoleConflict)?;
                Ok(json!({
                    "role_id":role,"scope":"local_dev","unattributed_calls":0,
                    "cycle":{"id":"","configured":false,"starts_at":format!("{start}T00:00:00Z"),
                        "ends_at":format!("{end}T00:00:00Z"),"grant":"0",
                        "settled":"0","reserved":"0","available":"0"},
                    "total":{"calls":0,"credits":"0","reserved":"0","measured_tokens":0,
                        "unknown_calls":0,"byok_calls":0,"byok_tokens":0},
                    "nodes":[{"id":"life","label":"生活","shared_with":null,"usage":null},
                        {"id":"chat","label":"对话","shared_with":null,"usage":null},
                        {"id":"memory","label":"记忆","shared_with":null,"usage":null}],
                    "recent_calls":[]
                }))
            }
            _ => unreachable!(),
        })
    }).await?))
}

async fn proactive_write(
    State(host): State<Host>,
    path: MatchedPath,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let owner = account.scope.user_id();
            let role = id(&input, "role_id")?;
            let now = jiff::Timestamp::now();
            account
                .db
                .write(&account.gate, &account.stamp, |tx| match path.as_str() {
                    "/api/proactive/preferences" => {
                        life::save_contact_preferences(tx, owner, role, &input)
                    }
                    "/api/proactive/life-intensity" => {
                        life::save_life_intensity(tx, owner, role, &input, now)
                    }
                    "/api/proactive/interest-project" => {
                        life::save_interest_preference(tx, owner, role, &input)
                    }
                    "/api/proactive/sharing-capability" => {
                        life::save_sharing(tx, owner, role, &input)
                    }
                    "/api/proactive/deep-recall" => life::save_deep_recall(tx, owner, role, &input),
                    _ => unreachable!(),
                })
        })
        .await?,
    ))
}

async fn feedback(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                life::submit_proactive_feedback(
                    tx,
                    account.scope.user_id(),
                    &input,
                    jiff::Timestamp::now(),
                )
            })
        })
        .await?,
    ))
}

#[derive(Deserialize)]
struct TaskQuery {
    cursor: Option<String>,
    task_type: Option<String>,
    role_id: Option<i64>,
    limit: Option<i64>,
}

async fn tasks(State(host): State<Host>, Query(query): Query<TaskQuery>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                local_chat::task_report(
                    conn,
                    account.scope.user_id(),
                    &json!({
                        "cursor":query.cursor,"task_type":query.task_type,
                    "role_id":query.role_id,"limit":query.limit,
                    }),
                )
            })
        })
        .await?,
    ))
}

async fn workshop_recovery(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                workshop::recovery(conn, account.scope.user_id(), &id, jiff::Timestamp::now())
            })
        })
        .await?,
    ))
}

async fn cancel_task(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                let owner = account.scope.user_id();
                workshop::cancel(tx, owner, &id, jiff::Timestamp::now())?;
                task_center::workshop_item(tx, owner, &id)
            })
        })
        .await?,
    ))
}

async fn cancel_avatar(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                let owner = account.scope.user_id();
                workshop::avatar::cancel(tx, owner, &id, jiff::Timestamp::now())?;
                task_center::avatar_item(tx, owner, &id)
            })
        })
        .await?,
    ))
}

async fn embedding_memories(
    State(host): State<Host>,
    Path(id): Path<String>,
    Query(query): Query<RoleQuery>,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                task_center::embedding_memories(
                    conn,
                    account.scope.user_id(),
                    query.role_id,
                    &id,
                    query.offset.unwrap_or(0),
                    query.limit.unwrap_or(50),
                )
            })
        })
        .await?,
    ))
}

async fn embedding_retry(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                task_center::embedding_item(conn, account.scope.user_id(), &id)?;
                Err(T2Error::Validation(
                    "本机浏览器开发宿主未连接平台索引服务".into(),
                ))
            })
        })
        .await?,
    ))
}
