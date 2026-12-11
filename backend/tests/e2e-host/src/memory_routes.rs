use super::{blocking, success, ApiError, ApiResult, Host, JsonPayload, RoleScope};
use axum::{
    extract::{rejection::QueryRejection, Query, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::json;
use t2_core::{life, role_assets::RoleAssets, storage::memory_recall, T2Error};

pub(super) async fn sync_memory(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let scope =
        RoleScope::deserialize(&input).map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            let owner = account.scope.user_id();
            account.db.write(&account.gate, &account.stamp, |tx| {
                let snapshot = life::consolidation_snapshot(tx, owner, scope.role_id)?;
                let messages = snapshot["sources"]["messages"]
                    .as_array()
                    .ok_or(T2Error::LocalRoleConflict)?;
                if messages.is_empty() || (messages.len() < 6 && input["force"] != true) {
                    return Ok(json!({"status":"idle","processed":0,"short_term":0,"long_term":0}));
                }
                let facts: Vec<_> = messages
                    .iter()
                    .filter(|message| message["role"] == "user")
                    .filter_map(|message| message["text"].as_str())
                    .take(6)
                    .collect();
                life::save_consolidation(
                    tx,
                    owner,
                    scope.role_id,
                    &snapshot,
                    &serde_json::to_string(&facts)?,
                )
            })
        })
        .await?,
    ))
}

pub(super) async fn memory_dashboard(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let scope =
        RoleScope::deserialize(&input).map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            let owner = account.scope.user_id();
            let policy = RoleAssets::new(&account.db, &account.gate, &account.stamp)
                .relationship_overview(scope.role_id, true)?;
            let lineage = policy["lineage_id"]
                .as_str()
                .ok_or(T2Error::LocalRoleConflict)?;
            account.db.read(&account.gate, &account.stamp, |conn| {
                memory_recall::memory_dashboard(
                    conn,
                    memory_recall::RecallScope {
                        owner,
                        role_id: scope.role_id,
                        lineage_id: lineage,
                    },
                )
            })
        })
        .await?,
    ))
}

#[derive(Deserialize)]
pub(super) struct DiaryQuery {
    role_id: i64,
    date: Option<String>,
    month: Option<String>,
}

pub(super) async fn read_diary(
    State(host): State<Host>,
    query: Result<Query<DiaryQuery>, QueryRejection>,
) -> ApiResult {
    let Query(scope) = query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                life::read_diaries(
                    conn,
                    account.scope.user_id(),
                    scope.role_id,
                    &json!({"date":scope.date,"month":scope.month}),
                )
            })
        })
        .await?,
    ))
}

pub(super) async fn generate_diary(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let scope =
        RoleScope::deserialize(&input).map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(blocking(host, move |account| {
        let owner = account.scope.user_id();
        account.db.write(&account.gate, &account.stamp, |tx| {
            let snapshot = life::diary_snapshot(tx, owner, scope.role_id, &input)?;
            if snapshot["sources"]["messages"] == json!([]) && snapshot["sources"]["life"] == json!([]) {
                return Ok(json!({"status":"skipped","reason":"insufficient_history","date":snapshot["date"]}));
            }
            let mut text = "今天我记下了几件事。".to_owned();
            if account.browser_dev {
                if let Some(message) = snapshot["sources"]["messages"].as_array()
                    .into_iter().flatten().rev()
                    .find(|message| message["role"] == "user")
                    .and_then(|message| message["text"].as_str())
                {
                    text = format!("今天的对话里，对方提到：{}", message.chars().take(220).collect::<String>());
                }
            } else {
                text = "今天我听对方说，图书馆的书架整理好了。".to_owned();
            }
            life::save_diary(tx, owner, scope.role_id, &snapshot, &text)
        })
    }).await?))
}

use axum::{
    extract::{MatchedPath, Path},
    routing::{get, post},
    Router,
};

pub(super) fn dev_router() -> Router<Host> {
    Router::new()
        .route("/api/memory/history", get(history))
        .route("/api/memory/diary/{id}", get(diary_entry))
        .route("/api/memory/entry/{id}/provenance", get(provenance))
        .route(
            "/api/memory/entry/{id}/provenance/memories",
            get(provenance),
        )
        .route(
            "/api/memory/entry/{id}/provenance/messages",
            get(provenance),
        )
        .route("/api/memory/update-entry", post(mutate))
        .route("/api/memory/forget-entry", post(mutate))
        .route("/api/memory/entry-action", post(mutate))
}

#[derive(Deserialize)]
struct HistoryQuery {
    role_id: i64,
    offset: Option<i64>,
    limit: Option<i64>,
}

async fn history(State(host): State<Host>, Query(query): Query<HistoryQuery>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let owner = account.scope.user_id();
            account.db.read(&account.gate, &account.stamp, |conn| {
                let lineage: String = conn.query_row(
                    "SELECT lineage_id FROM chat_chapter WHERE user_id=?1 AND role_id=?2
                 AND status='active' AND active_marker='active'",
                    (owner, query.role_id),
                    |row| row.get(0),
                )?;
                let scope = memory_recall::RecallScope {
                    owner,
                    role_id: query.role_id,
                    lineage_id: &lineage,
                };
                memory_recall::memory_history(
                    conn,
                    scope,
                    &json!({"offset":query.offset.unwrap_or(0),"limit":query.limit.unwrap_or(50)}),
                )
            })
        })
        .await?,
    ))
}

async fn diary_entry(State(host): State<Host>, Path(id): Path<i64>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                life::read_diary_entry(conn, account.scope.user_id(), id)
            })
        })
        .await?,
    ))
}

#[derive(Deserialize)]
struct ProvenanceQuery {
    role_id: i64,
    lineage_id: Option<String>,
    revision_id: Option<String>,
    after_index: Option<i64>,
    after_id: Option<i64>,
    limit: Option<i64>,
    snapshot: Option<String>,
}

async fn provenance(
    State(host): State<Host>,
    path: MatchedPath,
    Path(id): Path<i64>,
    Query(query): Query<ProvenanceQuery>,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                let owner = account.scope.user_id();
                let route = path.as_str();
                let lineage = match query.lineage_id {
                    Some(lineage) => lineage,
                    None if route == "/api/memory/entry/{id}/provenance" => conn.query_row(
                        "SELECT lineage_id FROM chat_chapter WHERE user_id=?1 AND role_id=?2
                 AND status='active' AND active_marker='active'",
                        (owner, query.role_id),
                        |row| row.get(0),
                    )?,
                    _ => return Err(T2Error::Validation("missing lineage ID".into())),
                };
                let scope = memory_recall::RecallScope {
                    owner,
                    role_id: query.role_id,
                    lineage_id: &lineage,
                };
                let mut input = json!({"revision_id":query.revision_id});
                for (key, value) in [
                    ("after_index", json!(query.after_index)),
                    ("after_id", json!(query.after_id)),
                    ("limit", json!(query.limit)),
                    ("snapshot", json!(query.snapshot)),
                ] {
                    if !value.is_null() {
                        input[key] = value;
                    }
                }
                match route {
                    "/api/memory/entry/{id}/provenance" => {
                        memory_recall::memory_provenance(conn, scope, id)
                    }
                    "/api/memory/entry/{id}/provenance/memories" => {
                        memory_recall::source_memory_page(conn, scope, id, &input)
                    }
                    "/api/memory/entry/{id}/provenance/messages" => {
                        memory_recall::source_message_page(conn, scope, id, &input)
                    }
                    _ => unreachable!(),
                }
            })
        })
        .await?,
    ))
}

async fn mutate(
    State(host): State<Host>,
    path: MatchedPath,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                let owner = account.scope.user_id();
                let id = super::dev_routes::id(&input, "id")?;
                let role = super::dev_routes::id(&input, "role_id")?;
                let lineage: String = tx.query_row(
                    "SELECT lineage_id FROM chat_chapter WHERE user_id=?1 AND role_id=?2
             AND status='active' AND active_marker='active'",
                    (owner, role),
                    |row| row.get(0),
                )?;
                let scope = memory_recall::RecallScope {
                    owner,
                    role_id: role,
                    lineage_id: &lineage,
                };
                match path.as_str() {
                    "/api/memory/update-entry" => {
                        memory_recall::correct_memory(tx, scope, id, &input)
                    }
                    "/api/memory/forget-entry" => memory_recall::forget_memory(tx, scope, id),
                    "/api/memory/entry-action" => {
                        memory_recall::set_memory_control(tx, scope, id, &input)
                    }
                    _ => unreachable!(),
                }
            })
        })
        .await?,
    ))
}
