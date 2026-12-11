use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    body::HttpBody,
    extract::{MatchedPath, Request, State},
    http::{HeaderMap, HeaderValue},
    middleware::Next,
    response::Response,
    Json,
};
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    api::{success, ApiError, App},
    postgres::Error,
};

tokio::task_local! { static REQUEST_ID: Uuid; }

#[derive(Clone, Copy, Default, Serialize)]
struct Timing {
    samples: u64,
    total_ms: u64,
    max_ms: u64,
}

impl Timing {
    fn record(&mut self, time: Duration) {
        let ms = u64::try_from(time.as_millis()).unwrap_or(u64::MAX);
        self.samples += 1;
        self.total_ms = self.total_ms.saturating_add(ms);
        self.max_ms = self.max_ms.max(ms);
    }
}

#[derive(Clone, Copy, Default, Serialize)]
pub(crate) struct Totals {
    http: Timing,
    http_errors: u64,
    response_bytes: u64,
    upstream_request_bytes: u64,
    queue: Timing,
    execution: Timing,
    model: Timing,
    model_input_tokens: u64,
    model_output_tokens: u64,
    model_usage_samples: u64,
    first_bubble_saved: Timing,
}

#[derive(Clone, Default)]
pub(crate) struct Metrics(Arc<Mutex<Totals>>);

impl Metrics {
    pub fn queued(&self, elapsed: Duration) {
        self.0.lock().unwrap().queue.record(elapsed);
    }

    pub fn executed(&self, elapsed: Duration) {
        self.0.lock().unwrap().execution.record(elapsed);
    }

    pub fn first_bubble(&self, elapsed: Duration) {
        self.0.lock().unwrap().first_bubble_saved.record(elapsed);
    }

    pub fn upstream_bytes(&self, bytes: usize) {
        self.0.lock().unwrap().upstream_request_bytes += bytes as u64;
    }

    pub fn model(&self, elapsed: Duration, usage: Option<&Value>) {
        let mut stats = self.0.lock().unwrap();
        stats.model.record(elapsed);
        if let Some((input, output)) = usage.and_then(|usage| {
            Some((
                usage["prompt_tokens"].as_u64()?,
                usage["completion_tokens"].as_u64()?,
            ))
        }) {
            stats.model_input_tokens = stats.model_input_tokens.saturating_add(input);
            stats.model_output_tokens = stats.model_output_tokens.saturating_add(output);
            stats.model_usage_samples += 1;
        }
    }
}

pub(crate) async fn http(State(app): State<App>, request: Request, next: Next) -> Response {
    let start = Instant::now();
    let id = Uuid::new_v4();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map(|path| path.as_str().to_owned());
    let method = request.method().clone();
    let mut response = REQUEST_ID.scope(id, next.run(request)).await;
    let response_bytes = response.body().size_hint().exact();
    let elapsed = start.elapsed();
    {
        let mut stats = app.platform.metrics.0.lock().unwrap();
        stats.http.record(elapsed);
        stats.http_errors += u64::from(response.status().is_server_error());
        stats.response_bytes += response_bytes.unwrap_or_default();
    }
    response.headers_mut().insert(
        "x-request-id",
        HeaderValue::from_str(&id.to_string()).unwrap(),
    );
    eprintln!(
        "{}",
        json!({"event":"http","request_id":id,"method":method.as_str(),"route":route,
        "status":response.status().as_u16(),"duration_ms":elapsed.as_millis(),"response_bytes":response_bytes})
    );
    response
}

pub(crate) fn database_error(error: &Error) {
    let code = error.as_database_error().and_then(|entry| entry.code());
    let request_id = REQUEST_ID.try_with(|id| *id).ok();
    eprintln!(
        "{}",
        json!({"event":"api_database_error","request_id":request_id,
        "error":code.as_deref().unwrap_or("database_io")})
    );
}

pub(crate) async fn snapshot(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    crate::api::require_notice_key(&app, &headers)?;
    let totals = *app.platform.metrics.0.lock().unwrap();
    Ok(success(json!({"process":totals})))
}
