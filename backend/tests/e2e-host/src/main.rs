//! Development-only loopback adapter for the native SQLite repositories.
use std::{convert::Infallible, io::Write, net::Ipv4Addr, sync::Arc, time::Duration};

use axum::{
    extract::{rejection::QueryRejection, DefaultBodyLimit, FromRequest, Query, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive},
        IntoResponse, Response, Sse,
    },
    routing::{get, post, put},
    Json, Router,
};
use futures_util::stream;
use serde::Deserialize;
use serde_json::{json, Value};
use t2_core::{
    runtime::{instance::RuntimeInstance, scheduler},
    storage::local_chat,
    AccountDb, AccountGate, AccountScope, AccountStatus, DomainResult, SessionStamp, T2Error,
};
use tokio::net::TcpListener;
use tower_http::cors::{AllowOrigin, CorsLayer};
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
struct Host(Arc<LocalAccount>);

#[cfg(test)]
mod browser_dev_tests;
mod dev_media;
mod dev_routes;
mod dev_workshop;
mod life_routes;
mod memory_routes;
mod roles_workshop;
mod worker;

struct LocalAccount {
    scope: AccountScope,
    stamp: SessionStamp,
    gate: AccountGate,
    db: AccountDb,
    origin: HeaderValue,
    authorization: HeaderValue,
    fixture_replies: bool,
    browser_dev: bool,
}

type ApiResult = Result<Json<Value>, ApiError>;

struct ApiError(StatusCode, i32);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.0,
            Json(json!({"code": self.1, "msg": "本机测试请求失败", "data": null, "trace_id": Uuid::new_v4().simple().to_string()})),
        )
            .into_response()
    }
}

impl From<T2Error> for ApiError {
    fn from(error: T2Error) -> Self {
        let code = error.error_code();
        let status =
            StatusCode::from_u16((code / 100) as u16).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        Self(status, code)
    }
}

struct JsonPayload(Value);

impl FromRequest<Host> for JsonPayload {
    type Rejection = ApiError;

    async fn from_request(request: Request, host: &Host) -> Result<Self, Self::Rejection> {
        Json::<Value>::from_request(request, host)
            .await
            .map(|Json(mut value)| {
                if host.0.browser_dev {
                    dev_media::map_references(&mut value, false);
                }
                Self(value)
            })
            .map_err(|error| {
                let status = error.status();
                ApiError(status, i32::from(status.as_u16()) * 100 + 1)
            })
    }
}

async fn authorized(State(host): State<Host>, request: Request, next: Next) -> Response {
    if request.headers().get(header::ORIGIN) != Some(&host.0.origin) {
        return ApiError(StatusCode::FORBIDDEN, 40301).into_response();
    }
    if request.headers().get(header::AUTHORIZATION) != Some(&host.0.authorization) {
        return ApiError(StatusCode::UNAUTHORIZED, 40101).into_response();
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn blocking(
    host: Host,
    f: impl FnOnce(&LocalAccount) -> DomainResult<Value> + Send + 'static,
) -> Result<Value, ApiError> {
    Ok(tokio::task::spawn_blocking(move || {
        let mut value = f(&host.0)?;
        if host.0.browser_dev {
            dev_media::map_references(&mut value, true);
        }
        Ok::<_, T2Error>(value)
    })
    .await
    .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, 50001))??)
}

fn success(data: Value) -> Json<Value> {
    Json(json!({"code":200,"msg":"操作成功","data":data}))
}

#[derive(Deserialize)]
struct RoleScope {
    role_id: i64,
}

async fn send(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.0;
            account.db.write(&account.gate, &account.stamp, |tx| {
                local_chat::enqueue(tx, account.scope.user_id(), &input, now)
            })
        })
        .await?,
    ))
}

async fn stop(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.0;
            account.db.write(&account.gate, &account.stamp, |tx| {
                local_chat::stop(tx, account.scope.user_id(), &input, now)
            })
        })
        .await?,
    ))
}

async fn history(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                local_chat::history(conn, account.scope.user_id(), &input)
            })
        })
        .await?,
    ))
}

async fn active_reply(State(host): State<Host>, JsonPayload(input): JsonPayload) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                local_chat::active_reply(conn, account.scope.user_id(), &input)
            })
        })
        .await?,
    ))
}

async fn unread_summary(State(host): State<Host>) -> ApiResult {
    Ok(success(
        blocking(host, |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                local_chat::unread_summary(conn, account.scope.user_id())
            })
        })
        .await?,
    ))
}

async fn advance_read_cursor(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            t2_core::role_assets::RoleAssets::new(&account.db, &account.gate, &account.stamp)
                .advance_read_cursor(&input)
        })
        .await?,
    ))
}

#[derive(Deserialize)]
struct EventScope {
    role_id: Option<i64>,
    chapter_id: Option<i64>,
}

async fn read_events(host: Host, scope: &EventScope, cursor: i64) -> Result<Vec<Value>, ApiError> {
    let explicit = scope.role_id.zip(scope.chapter_id);
    let data = blocking(host, move |account| {
        account.db.read(&account.gate, &account.stamp, |conn| {
            let input = match explicit {
                Some((role, chapter)) => {
                    json!({"role_id":role,"chapter_id":chapter,"after_event_id":cursor})
                }
                None => json!({"after_event_id":cursor}),
            };
            local_chat::events_since(conn, account.scope.user_id(), &input)
        })
    })
    .await?;
    data.as_array()
        .cloned()
        .ok_or(ApiError(StatusCode::INTERNAL_SERVER_ERROR, 50001))
}

async fn events(
    State(host): State<Host>,
    query: Result<Query<EventScope>, QueryRejection>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let Query(scope) = query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    if scope.role_id.is_some() != scope.chapter_id.is_some() {
        return Err(ApiError(StatusCode::BAD_REQUEST, 40001));
    }
    let cursor = match headers.get("last-event-id") {
        Some(value) => value
            .to_str()
            .ok()
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|value| *value >= 0)
            .ok_or(ApiError(StatusCode::BAD_REQUEST, 40001))?,
        None => 0,
    };
    let account = if host.0.browser_dev {
        headers
            .get("x-t2-dev-event-account")
            .and_then(|value| value.to_str().ok())
            .unwrap_or(host.0.scope.user_id())
            .to_owned()
    } else {
        host.0.scope.user_id().to_owned()
    };
    let initial = read_events(host.clone(), &scope, cursor).await?;
    let stream = stream::unfold(
        (
            host,
            account,
            scope,
            cursor,
            std::collections::VecDeque::from(initial),
        ),
        |(host, account, scope, mut cursor, mut pending)| async move {
            loop {
                if let Some(data) = pending.pop_front() {
                    cursor = data["event_id"].as_i64()?;
                    let kind = match data["event_type"].as_str()? {
                        "humanized_typing" => "humanized_reply_typing",
                        "humanized_message" => "humanized_reply_part",
                        "humanized_failed" => "humanized_reply_failed",
                        "humanized_stopped" => "humanized_reply_stopped",
                        _ => continue,
                    };
                    let event = Event::default()
                        .id(cursor.to_string())
                        .event(kind)
                        .json_data(json!({
                            "schema_version":2, "event_type":kind,
                            "event_id":cursor.to_string(), "account_id":account,
                            "payload":data["data"],
                        }))
                        .ok()?;
                    return Some((
                        Ok::<_, Infallible>(event),
                        (host, account, scope, cursor, pending),
                    ));
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
                pending = read_events(host.clone(), &scope, cursor).await.ok()?.into();
            }
        },
    );
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

fn browser_origin(value: &str) -> Option<HeaderValue> {
    let url = Url::parse(value).ok()?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || url.origin().ascii_serialization() != value
    {
        return None;
    }
    value.parse().ok()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let origin = args.next().and_then(|value| browser_origin(&value)).ok_or(
        "usage: t2-e2e-host http://127.0.0.1:<frontend-port> [--fixture-replies | --browser-dev]",
    )?;
    let (fixture_replies, browser_dev) = match args.next().as_deref() {
        None => (false, false),
        Some("--fixture-replies") if args.next().is_none() => (true, false),
        Some("--browser-dev") if args.next().is_none() => (true, true),
        _ => return Err("unsupported host arguments".into()),
    };
    let persistent_data = std::env::var_os("T2_E2E_DATA_DIR")
        .filter(|path| !path.is_empty())
        .map(std::path::PathBuf::from);
    let temporary_data = if persistent_data.is_none() {
        Some(tempfile::tempdir()?)
    } else {
        None
    };
    let data = temporary_data
        .as_ref()
        .map(|dir| dir.path())
        .or(persistent_data.as_deref())
        .ok_or("missing test data directory")?;
    if browser_dev && persistent_data.is_some() {
        std::fs::create_dir_all(data)?;
    }
    let instance = RuntimeInstance::try_acquire(data)?
        .ok_or("the isolated test data directory is already in use")?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let address = listener.local_addr()?;
    let backend = format!("http://{address}");
    let token = Uuid::new_v4().simple().to_string();
    let mut authorization = HeaderValue::from_str(&format!("Bearer {token}"))?;
    authorization.set_sensitive(true);
    let host = open_account(data, origin, authorization, fixture_replies, browser_dev)?;
    worker::recover(&host.0)?;
    let worker_account = host.0.clone();
    let router = http_router(host);
    // The parent test runner reads this line from a private stdout pipe.
    println!("{}", json!({"backend":backend,"token":token}));
    std::io::stdout().flush()?;
    let (stop, receiver) = tokio::sync::watch::channel(false);
    let run = scheduler::run(instance, Duration::from_millis(50), receiver, || {
        worker::tick(worker_account.clone())
    });
    let (parent_closed, parent) = tokio::sync::oneshot::channel();
    if browser_dev {
        std::thread::spawn(move || {
            // Vite holds stdin open for the lifetime of the bridge.
            let _ = std::io::Read::read(&mut std::io::stdin(), &mut [0]);
            let _ = parent_closed.send(());
        });
    }
    let web = axum::serve(listener, router).with_graceful_shutdown(async move {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = parent, if browser_dev => {},
        }
        let _ = stop.send(true);
    });
    tokio::select! {
        result = run => result?,
        result = web => result?,
    }
    Ok(())
}

fn open_account(
    data: &std::path::Path,
    origin: HeaderValue,
    authorization: HeaderValue,
    fixture_replies: bool,
    browser_dev: bool,
) -> DomainResult<Host> {
    let scope = if browser_dev {
        AccountScope::new("https://browser-dev.invalid", "local-dev-player")?
    } else {
        AccountScope::new("https://sqlite-fixture.invalid", "isolated-e2e-player")?
    };
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active)?;
    let db = AccountDb::open(data, scope.clone())?;
    db.write(&gate, &stamp, |tx| {
        tx.execute(
            "INSERT INTO user(user_id,role,account_status,theme,theme_accent,
             is_verified,is_active,created_at,updated_at) VALUES(?1,'user','active','light','',1,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
             ON CONFLICT(user_id) DO NOTHING",
            [scope.user_id()],
        )?;
        Ok(())
    })?;
    Ok(Host(Arc::new(LocalAccount {
        scope,
        stamp,
        gate,
        db,
        origin: origin.clone(),
        authorization,
        fixture_replies,
        browser_dev,
    })))
}

fn http_router(host: Host) -> Router {
    let origin = host.0.origin.clone();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |incoming, _| {
            incoming == origin
        }))
        .allow_methods([Method::GET, Method::POST, Method::PUT])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::HeaderName::from_static("last-event-id"),
        ]);
    let router = Router::new()
        .route("/api/role/list", get(roles_workshop::roles))
        .route(
            "/api/system/config",
            post(roles_workshop::game_config).put(roles_workshop::select_role),
        )
        .route("/api/role/save", post(roles_workshop::save_role))
        .route("/api/role/detail", post(roles_workshop::role_detail))
        .route(
            "/api/character/workshop/profile-candidates/start",
            post(roles_workshop::start_profile),
        )
        .route(
            "/api/character/workshop/memory-candidates/start",
            post(roles_workshop::start_memories),
        )
        .route(
            "/api/character/workshop/tasks/{id}",
            get(roles_workshop::workshop_task),
        )
        .route(
            "/api/character/workshop/create",
            post(roles_workshop::create_workshop_role),
        )
        .route(
            "/api/role/avatar/generate/status",
            get(roles_workshop::avatar_status),
        )
        .route(
            "/api/relationship/policy",
            get(roles_workshop::relationship_policy),
        )
        .route(
            "/api/relationship/intimacy",
            put(roles_workshop::enable_intimacy),
        )
        .route(
            "/api/relationship/lifecycle/preview",
            post(roles_workshop::preview_lifecycle),
        )
        .route(
            "/api/relationship/lifecycle/execute",
            post(roles_workshop::execute_lifecycle),
        )
        .route("/api/chat/send", post(send))
        .route("/api/chat/stop", post(stop))
        .route("/api/chat/history", post(history))
        .route("/api/chat/active-reply", post(active_reply))
        .route("/api/chat/unread-summary", get(unread_summary))
        .route("/api/chat/read-cursor", post(advance_read_cursor))
        .route("/api/memory/sync", post(memory_routes::sync_memory))
        .route(
            "/api/memory/dashboard",
            post(memory_routes::memory_dashboard),
        )
        .route("/api/memory/diaries", get(memory_routes::read_diary))
        .route(
            "/api/memory/generate-diary",
            post(memory_routes::generate_diary),
        )
        .route("/api/schedule/calendar", get(life_routes::calendar))
        .route(
            "/api/schedule/calendar/ensure",
            post(life_routes::ensure_calendar),
        )
        .route("/api/schedule/today", get(life_routes::today))
        .route("/api/events/stream", get(events));
    let router = if host.0.browser_dev {
        router
            .merge(dev_routes::router())
            .merge(dev_media::router())
    } else {
        router
    };
    router
        .layer(DefaultBodyLimit::max(64 * 1024))
        .route_layer(middleware::from_fn_with_state(host.clone(), authorized))
        .layer(cors)
        .with_state(host)
}
