use std::future::Future;

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::Value;

use crate::{
    domain::billing::{
        AttemptOutcome, BillingSource, FallbackFailure, LocalUsageFact, OfficialAction,
        OfficialRequestState, OfficialStatus, RequestId, UsageObservation,
    },
    providers::gateway::{
        ByokClient, OfficialFailureDetail, OfficialGateway, OfficialOutcome, ProviderError,
    },
    runtime::blocking_io,
    storage::{AccountDb, AccountGate, SessionStamp},
    DomainResult, T2Error,
};

const BAD_REQUEST: T2Error = T2Error::LocalStorage("invalid stored gateway request");

mod anthropic;
pub use anthropic::{anthropic_to_openai_response, openai_to_anthropic_body};

#[derive(Debug, thiserror::Error)]
pub enum GatewayDispatchError {
    #[error(transparent)]
    Storage(#[from] T2Error),
    #[error(transparent)]
    Provider(#[from] ProviderError),
}

/// Invoke a user-selected OpenAI-compatible chat route. The caller supplies a
/// scoped native secret reader, never a key originating in a renderer payload.
pub async fn dispatch_custom_chat(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    request_id: &RequestId,
    payload: &serde_json::Value,
    read_key: impl FnOnce(i64, &str) -> DomainResult<Option<String>>,
) -> Result<serde_json::Value, GatewayDispatchError> {
    dispatch_custom_chat_checked(db, gate, stamp, request_id, payload, |_| Ok(()), read_key).await
}

pub async fn dispatch_custom_chat_checked(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    request_id: &RequestId,
    payload: &serde_json::Value,
    guard: impl Fn(&Connection) -> DomainResult<()>,
    read_key: impl FnOnce(i64, &str) -> DomainResult<Option<String>>,
) -> Result<serde_json::Value, GatewayDispatchError> {
    dispatch_custom_chat_with_result(
        db,
        gate,
        stamp,
        request_id,
        payload,
        guard,
        read_key,
        |_, _| Ok(()),
    )
    .await
}

/// Finalize the provider outcome and apply a successful response in the same write.
pub async fn dispatch_custom_chat_with_result(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    request_id: &RequestId,
    payload: &serde_json::Value,
    guard: impl Fn(&Connection) -> DomainResult<()>,
    read_key: impl FnOnce(i64, &str) -> DomainResult<Option<String>>,
    apply: impl FnOnce(&Transaction<'_>, &serde_json::Value) -> DomainResult<()>,
) -> Result<serde_json::Value, GatewayDispatchError> {
    let body = payload
        .as_object()
        .cloned()
        .ok_or(ProviderError::InvalidRequest)?;
    if body
        .get("stream")
        .is_some_and(|stream| stream.as_bool() != Some(false))
    {
        return Err(ProviderError::InvalidRequest.into());
    }
    let connection = blocking_io(|| {
        db.read(gate, stamp, |conn| {
            guard(conn)?;
            custom_connection(conn, request_id)
        })
    })?;
    let client = ByokClient::new(&connection.address)
        .map_err(|_| T2Error::Validation("个人模型连接地址无效".into()))?;
    let key = blocking_io(|| read_key(connection.id, &connection.key_ref))?
        .ok_or_else(|| T2Error::Validation("个人模型连接缺少可用密钥".into()))?;
    let claim = || {
        blocking_io(|| {
            db.write(gate, stamp, |tx| {
                guard(tx)?;
                if !claim_gateway_dispatch(tx, request_id)? {
                    return Ok(false);
                }
                if custom_connection(tx, request_id)? != connection {
                    return Err(T2Error::LocalRoleConflict);
                }
                Ok(true)
            })
        })
    };
    if !claim()? {
        return Err(T2Error::LocalRoleConflict.into());
    }
    let route = &connection.route;
    let is_anthropic = connection.protocol == "anthropic";
    let image = route.purpose == "image";
    if image && is_anthropic {
        let fact = LocalUsageFact {
            request_id: request_id.clone(),
            outcome: AttemptOutcome::NotSent,
            usage: UsageObservation::Unknown,
        };
        blocking_io(|| db.write(gate, stamp, |tx| finalize_custom_attempt(tx, &fact, false)))?;
        return Err(T2Error::Validation(
            "Anthropic 协议连接不支持图像生成接口，请改用 OpenAI 兼容连接".into(),
        )
        .into());
    }
    let body = custom_request_body(body, route, is_anthropic);
    let send = || async {
        if image {
            let res = client
                .generate_image(&key, &body, || {
                    blocking_io(|| db.read(gate, stamp, |conn| guard(conn)))
                        .map_err(|_| ProviderError::InvalidRequest)
                })
                .await;
            let usage = res
                .as_ref()
                .map(UsageObservation::from_openai)
                .unwrap_or(UsageObservation::Unknown);
            (res, usage)
        } else if is_anthropic {
            let res = client.complete_anthropic(&key, &body).await;
            match res {
                Ok(raw) => {
                    let usage = UsageObservation::from_anthropic(&raw);
                    (Ok(anthropic_to_openai_response(&raw)), usage)
                }
                Err(err) => (Err(err), UsageObservation::Unknown),
            }
        } else {
            let res = client.complete_openai(&key, &body).await;
            let usage = res
                .as_ref()
                .map(UsageObservation::from_openai)
                .unwrap_or(UsageObservation::Unknown);
            (res, usage)
        }
    };
    let (mut result, mut usage) = send().await;
    if result
        .as_ref()
        .is_err_and(|error| error.transient_before_send())
    {
        blocking_io(|| db.write(gate, stamp, |tx| release_unsent_dispatch(tx, request_id)))?;
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if !claim()? {
            return Err(T2Error::LocalRoleConflict.into());
        }
        (result, usage) = send().await;
    }
    let outcome = match &result {
        Ok(_) => AttemptOutcome::Succeeded,
        Err(error) if error.definitely_not_sent() => AttemptOutcome::NotSent,
        Err(ProviderError::Http(408)) if image => AttemptOutcome::Uncertain,
        Err(ProviderError::Http(400..=499)) => AttemptOutcome::Failed,
        Err(_) => AttemptOutcome::Uncertain,
    };
    let fact = LocalUsageFact {
        request_id: request_id.clone(),
        outcome,
        usage,
    };
    let retry_unsent = result
        .as_ref()
        .is_err_and(|error| error.transient_before_send());
    match result {
        Ok(response) => {
            blocking_io(|| {
                settle_custom_response(db, gate, stamp, &fact, |tx| {
                    guard(tx).and_then(|()| apply(tx, &response))
                })
            })?;
            Ok(response)
        }
        Err(error) => {
            blocking_io(|| {
                db.write(gate, stamp, |tx| {
                    finalize_custom_attempt(tx, &fact, retry_unsent)
                })
            })?;
            Err(error.into())
        }
    }
}

fn settle_custom_response(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    fact: &LocalUsageFact,
    apply: impl FnOnce(&Transaction<'_>) -> DomainResult<()>,
) -> DomainResult<()> {
    db.write_with_savepoint(
        gate,
        stamp,
        |tx| finalize_custom_attempt(tx, fact, false),
        apply,
        |error| {
            matches!(
                error,
                T2Error::LocalRoleConflict | T2Error::Validation(_) | T2Error::NotFound(_)
            )
        },
    )?
}

#[derive(PartialEq, Eq)]
struct CustomConnection {
    route: ModelRouteSnapshot,
    id: i64,
    address: String,
    key_ref: String,
    protocol: String,
}

fn custom_connection(conn: &Connection, request_id: &RequestId) -> DomainResult<CustomConnection> {
    let request = stored_request(conn, request_id)?.ok_or(BAD_REQUEST)?;
    if request.route.source != BillingSource::Custom {
        return Err(BAD_REQUEST);
    }
    let id = request.route.connection_id.ok_or(BAD_ROUTE)?;
    conn.query_row(
        "SELECT base_url,key_ref,protocol FROM local_model_connection
         WHERE id=?1 AND enabled=1 AND key_ref IS NOT NULL",
        [id],
        |row| {
            Ok(CustomConnection {
                route: request.route,
                id,
                address: row.get(0)?,
                key_ref: row.get(1)?,
                protocol: row.get(2)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| T2Error::Validation("个人模型连接不可用".into()))
}

fn custom_request_body(
    mut body: serde_json::Map<String, serde_json::Value>,
    route: &ModelRouteSnapshot,
    anthropic: bool,
) -> serde_json::Value {
    body.insert("model".into(), route.model.clone().into());
    if route.purpose == "image" {
        return serde_json::Value::Object(body);
    }
    if anthropic {
        let mut request = openai_to_anthropic_body(&route.model, &serde_json::Value::Object(body));
        if route.thinking {
            request["thinking"] = serde_json::json!({"type":"adaptive"});
            request["output_config"] = serde_json::json!({"effort":"medium"});
            if let Some(fields) = request.as_object_mut() {
                fields.remove("temperature");
            }
        }
        return request;
    }
    body.insert("stream".into(), false.into());
    if route.thinking {
        body.insert("reasoning_effort".into(), "medium".into());
        if let Some(limit) = body.remove("max_tokens") {
            body.entry("max_completion_tokens").or_insert(limit);
        }
        body.remove("temperature");
    }
    serde_json::Value::Object(body)
}

fn finalize_custom_attempt(
    tx: &Transaction<'_>,
    fact: &LocalUsageFact,
    retry_unsent: bool,
) -> DomainResult<()> {
    let request_id = &fact.request_id;
    record_custom_usage(tx, request_id, fact)?;
    set_state(
        tx,
        request_id,
        match fact.outcome {
            AttemptOutcome::Succeeded => OfficialRequestState::Succeeded,
            AttemptOutcome::NotSent if retry_unsent => OfficialRequestState::Ready,
            AttemptOutcome::Failed | AttemptOutcome::NotSent => OfficialRequestState::Failed,
            AttemptOutcome::Uncertain => OfficialRequestState::Uncertain,
        },
    )
}

/// After the dispatch workers have stopped, settle custom calls whose delivery
/// cannot be determined. Platform requests still need their original receipt lookup.
pub fn settle_aborted_custom_requests(
    tx: &Transaction<'_>,
    request_ids: &[RequestId],
) -> DomainResult<usize> {
    let mut awaiting = tx.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM local_gateway_request
         WHERE request_id=?1 AND billing_source='custom' AND state='awaiting_status')",
    )?;
    let mut settled = 0;
    for id in request_ids {
        if awaiting.query_row([id.as_str()], |row| row.get::<_, bool>(0))? {
            finalize_custom_attempt(
                tx,
                &LocalUsageFact {
                    request_id: id.clone(),
                    outcome: AttemptOutcome::Uncertain,
                    usage: UsageObservation::Unknown,
                },
                false,
            )?;
            settled += 1;
        }
    }
    Ok(settled)
}

/// Unauthorized dispatches are resolved with a fresh credential and a status lookup.
pub async fn with_official_session<F>(
    access_token: String,
    dispatch: impl Fn(String, bool) -> F,
    refresh: impl Future<Output = Option<String>>,
) -> Result<OfficialOutcome, GatewayDispatchError>
where
    F: Future<Output = Result<OfficialOutcome, GatewayDispatchError>>,
{
    let outcome = dispatch(access_token, false).await;
    if matches!(
        outcome,
        Err(GatewayDispatchError::Provider(ProviderError::Http(401)))
    ) {
        if let Some(token) = refresh.await {
            return dispatch(token, true).await.map_err(|error| match error {
                GatewayDispatchError::Provider(ProviderError::Http(401)) => {
                    ProviderError::DeliveryUnknown.into()
                }
                error => error,
            });
        }
        return Err(ProviderError::DeliveryUnknown.into());
    }
    outcome
}

/// Only a committed dispatch claim authorizes submission. An ambiguous response
/// leaves the original request available for receipt lookup, including after restart.
pub async fn dispatch_official_checked(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    access_token: &str,
    request_id: &RequestId,
    payload: Option<&serde_json::Value>,
    guard: impl Fn(&Connection) -> DomainResult<()>,
) -> Result<OfficialOutcome, GatewayDispatchError> {
    dispatch_official_with(
        db,
        gate,
        stamp,
        request_id,
        payload.is_some(),
        guard,
        |purpose: Option<String>| async move {
            let client = OfficialGateway::for_backend(db.scope().backend_origin())?;
            match purpose {
                Some(purpose) => {
                    let payload = payload.ok_or(ProviderError::InvalidRequest)?;
                    client
                        .submit(access_token, request_id.as_str(), &purpose, payload)
                        .await
                }
                None => client.lookup(access_token, request_id.as_str()).await,
            }
        },
    )
    .await
}

async fn dispatch_official_with<F>(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    request_id: &RequestId,
    can_submit: bool,
    guard: impl Fn(&Connection) -> DomainResult<()>,
    send: impl Fn(Option<String>) -> F,
) -> Result<OfficialOutcome, GatewayDispatchError>
where
    F: Future<Output = Result<OfficialOutcome, ProviderError>>,
{
    let load = || {
        blocking_io(|| {
            db.read(gate, stamp, |conn| {
                guard(conn)?;
                stored_request(conn, request_id)?.ok_or(BAD_REQUEST)
            })
        })
    };
    let request = load()?;
    if request.route.source != BillingSource::Platform {
        return Err(BAD_REQUEST.into());
    }
    let purpose = request.route.purpose.clone();
    let claim = || {
        blocking_io(|| {
            db.write(gate, stamp, |tx| {
                guard(tx)?;
                claim_gateway_dispatch(tx, request_id)
            })
        })
    };
    let release =
        || blocking_io(|| db.write(gate, stamp, |tx| release_unsent_dispatch(tx, request_id)));
    let lookup = || async {
        send(None).await.map_err(|error| match error {
            ProviderError::Http(401) => error,
            _ => ProviderError::DeliveryUnknown,
        })
    };
    let mut request = request;
    let mut retried_connect = false;
    let (outcome, recovering_success) = loop {
        match request.state.next_action() {
            OfficialAction::Submit => {
                if !can_submit {
                    return Err(BAD_REQUEST.into());
                }
                if !claim()? {
                    request = load()?;
                    continue;
                }
                let sent = send(Some(purpose.clone())).await;
                if let Err(error) = &sent {
                    if error.definitely_not_sent() {
                        release()?;
                        if error.transient_before_send() && !retried_connect {
                            retried_connect = true;
                            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                            request = load()?;
                            continue;
                        }
                    }
                }
                break (sent, false);
            }
            OfficialAction::Lookup => break (lookup().await, false),
            OfficialAction::None => match request.state {
                OfficialRequestState::Succeeded => break (lookup().await, true),
                OfficialRequestState::Failed => return Ok(request.failed_outcome()),
                OfficialRequestState::Uncertain => return Ok(OfficialOutcome::Uncertain),
                _ => unreachable!("in-flight gateway request has no next action"),
            },
        }
    };
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => match load()? {
            StoredGatewayRequest {
                state: OfficialRequestState::Uncertain,
                ..
            } => return Ok(OfficialOutcome::Uncertain),
            request if request.state == OfficialRequestState::Failed => {
                return Ok(request.failed_outcome());
            }
            _ => return Err(error.into()),
        },
    };
    let status = match &outcome {
        OfficialOutcome::Pending => OfficialStatus::Pending,
        OfficialOutcome::Succeeded(_) => OfficialStatus::Succeeded,
        OfficialOutcome::Failed(_) | OfficialOutcome::BudgetPaused => OfficialStatus::Failed,
        OfficialOutcome::NotFound => OfficialStatus::NotFound,
        OfficialOutcome::Uncertain => OfficialStatus::Uncertain,
    };
    blocking_io(|| {
        db.write(gate, stamp, |tx| {
            merge_official_outcome(tx, request_id, status, outcome, recovering_success)
        })
    })
    .map_err(Into::into)
}

fn merge_official_outcome(
    tx: &Transaction<'_>,
    request_id: &RequestId,
    status: OfficialStatus,
    outcome: OfficialOutcome,
    recovering_success: bool,
) -> DomainResult<OfficialOutcome> {
    let mut current = stored_request(tx, request_id)?.ok_or(BAD_REQUEST)?;
    let next = if recovering_success
        && current.state == OfficialRequestState::Succeeded
        && status == OfficialStatus::Uncertain
    {
        OfficialRequestState::Uncertain
    } else {
        current.state.observe(status)
    };
    if next != current.state {
        set_state(tx, request_id, next)?;
    }
    if next == OfficialRequestState::Failed {
        match outcome {
            OfficialOutcome::BudgetPaused if !current.budget_paused => {
                tx.execute(
                    "INSERT INTO local_gateway_request_meta(request_id,budget_paused) VALUES(?1,1)
                     ON CONFLICT(request_id) DO UPDATE SET budget_paused=1",
                    [request_id.as_str()],
                )?;
                current.budget_paused = true;
            }
            OfficialOutcome::Failed(Some(detail))
                if !current.budget_paused && current.failure_detail.is_none() =>
            {
                let value = serde_json::to_value(detail)?;
                if let Some(detail) = OfficialFailureDetail::from_receipt(&value) {
                    tx.execute(
                        "INSERT INTO local_gateway_failure_detail(request_id,detail_json) VALUES(?1,?2)
                         ON CONFLICT(request_id) DO UPDATE SET detail_json=excluded.detail_json",
                        params![request_id.as_str(), serde_json::to_string(&detail)?],
                    )?;
                    current.failure_detail = Some(detail);
                }
            }
            _ => {}
        }
        return Ok(current.failed_outcome());
    }
    Ok(match (next, outcome) {
        (OfficialRequestState::Uncertain, _) => OfficialOutcome::Uncertain,
        (OfficialRequestState::Succeeded, outcome @ OfficialOutcome::Succeeded(_)) => outcome,
        (OfficialRequestState::Succeeded, OfficialOutcome::NotFound) => OfficialOutcome::NotFound,
        (OfficialRequestState::Succeeded, _) => OfficialOutcome::Pending,
        (_, outcome) => outcome,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredGatewayRequest {
    pub route: ModelRouteSnapshot,
    pub state: OfficialRequestState,
    pub fallback_parent: Option<RequestId>,
    pub budget_paused: bool,
    failure_detail: Option<OfficialFailureDetail>,
}

impl StoredGatewayRequest {
    fn failed_outcome(self) -> OfficialOutcome {
        if self.budget_paused {
            OfficialOutcome::BudgetPaused
        } else {
            OfficialOutcome::Failed(self.failure_detail)
        }
    }
}

fn state_text(state: OfficialRequestState) -> DomainResult<String> {
    let value = serde_json::to_value(state).map_err(|_| BAD_REQUEST)?;
    value.as_str().map(str::to_owned).ok_or(BAD_REQUEST)
}

fn stored_request(
    db: &Connection,
    request_id: &RequestId,
) -> DomainResult<Option<StoredGatewayRequest>> {
    db.query_row(
        "SELECT r.route_snapshot,r.state,r.fallback_parent,coalesce(m.budget_paused,0),f.detail_json
         FROM local_gateway_request r LEFT JOIN local_gateway_request_meta m ON m.request_id=r.request_id
         LEFT JOIN local_gateway_failure_detail f ON f.request_id=r.request_id
         WHERE r.request_id=?1",
        [request_id.as_str()],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, bool>(3)?, r.get::<_, Option<String>>(4)?)),
    )
    .optional()?
    .map(|(route, state, fallback_parent, budget_paused, failure_detail)| {
        Ok(StoredGatewayRequest {
            route: serde_json::from_str(&route).map_err(|_| BAD_REQUEST)?,
            state: serde_json::from_value(state.into()).map_err(|_| BAD_REQUEST)?,
            budget_paused,
            fallback_parent: fallback_parent.map(|id| id.parse()).transpose().map_err(|_| BAD_REQUEST)?,
            failure_detail: failure_detail.as_deref()
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                .and_then(|value| OfficialFailureDetail::from_receipt(&value)),
        })
    })
    .transpose()
}

pub fn official_dispatch_started_at(
    db: &Connection,
    request_id: &RequestId,
) -> DomainResult<Option<f64>> {
    Ok(db
        .query_row(
            "SELECT dispatch_started_at FROM local_gateway_request_meta WHERE request_id=?1",
            [request_id.as_str()],
            |row| row.get::<_, Option<f64>>(0),
        )
        .optional()?
        .flatten())
}

pub fn load_gateway_request(
    db: &Connection,
    request_id: &RequestId,
) -> DomainResult<Option<StoredGatewayRequest>> {
    stored_request(db, request_id)
}

/// Reuse the original route for an existing receipt. A new request with no
/// configured route can be reported to its domain without recording a charge.
pub fn prepare_gateway_request(
    tx: &Transaction<'_>,
    request_id: &RequestId,
    purpose: &str,
) -> DomainResult<Option<StoredGatewayRequest>> {
    if let Some(request) = load_gateway_request(tx, request_id)? {
        return Ok(Some(request));
    }
    match resolve_model_route(tx, purpose) {
        Ok(route) => register_gateway_request(tx, request_id, &route).map(Some),
        Err(T2Error::Validation(_)) => Ok(None),
        Err(error) => Err(error),
    }
}

/// Persist the original decision once. A retry for the same logical operation
/// must reuse its identity and look up the saved state without rebinding.
pub fn register_gateway_request(
    tx: &Transaction<'_>,
    request_id: &RequestId,
    route: &ModelRouteSnapshot,
) -> DomainResult<StoredGatewayRequest> {
    if let Some(current) = stored_request(tx, request_id)? {
        return if current.route == *route {
            Ok(current)
        } else {
            Err(T2Error::Validation("请求已绑定其他模型路由".into()))
        };
    }
    verify_model_route(tx, route)?;
    let state = OfficialRequestState::Ready;
    let source = match route.source {
        BillingSource::Platform => "platform",
        BillingSource::Custom => "custom",
    };
    tx.execute(
        "INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at)
         VALUES (?1,?2,?3,?4,?5,CURRENT_TIMESTAMP)",
        params![request_id.as_str(), route.purpose, source,
                serde_json::to_string(route).map_err(|_| BAD_REQUEST)?, state_text(state)?],
    )?;
    Ok(StoredGatewayRequest {
        route: route.clone(),
        state,
        fallback_parent: None,
        budget_paused: false,
        failure_detail: None,
    })
}

pub fn register_platform_fallback(
    tx: &Transaction<'_>,
    parent_id: &RequestId,
    failure: FallbackFailure,
) -> DomainResult<RequestId> {
    let parent = stored_request(tx, parent_id)?.ok_or(BAD_REQUEST)?;
    let child_id = parent_id.platform_fallback();
    if let Some(child) = stored_request(tx, &child_id)? {
        return if child.fallback_parent.as_ref() == Some(parent_id) {
            Ok(child_id)
        } else {
            Err(BAD_REQUEST)
        };
    }
    let fact: String = tx
        .query_row(
            "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
            [parent_id.as_str()],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(BAD_REQUEST)?;
    let fact: LocalUsageFact = serde_json::from_str(&fact).map_err(|_| BAD_REQUEST)?;
    let current = resolve_model_route(tx, &parent.route.purpose)?;
    if !matches!(
        fact.outcome,
        AttemptOutcome::Failed | AttemptOutcome::Uncertain
    ) || !parent
        .route
        .fallback_authorization()
        .is_some_and(|auth| auth.permits(current.fallback_authorization(), failure, false))
    {
        return Err(T2Error::Validation("当前请求未获平台回退授权".into()));
    }
    let platform = ModelRouteSnapshot {
        purpose: current.purpose,
        source: BillingSource::Platform,
        route_epoch: current.route_epoch,
        connection_id: None,
        connection_revision: None,
        model: String::new(),
        thinking: false,
        allows_platform_fallback: false,
    };
    tx.execute(
        "INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at,fallback_parent)
         VALUES (?1,?2,'platform',?3,'ready',CURRENT_TIMESTAMP,?4)",
        params![child_id.as_str(), platform.purpose, serde_json::to_string(&platform).map_err(|_| BAD_REQUEST)?,parent_id.as_str()],
    )?;
    Ok(child_id)
}

fn set_state(
    tx: &Transaction<'_>,
    request_id: &RequestId,
    state: OfficialRequestState,
) -> DomainResult<()> {
    tx.execute(
        "UPDATE local_gateway_request SET state=?2,updated_at=CURRENT_TIMESTAMP WHERE request_id=?1",
        params![request_id.as_str(), state_text(state)?],
    )?;
    Ok(())
}

/// A true result is an exclusive grant to send the request once. Commit the
/// surrounding AccountDb write before calling the upstream.
pub fn claim_gateway_dispatch(tx: &Transaction<'_>, request_id: &RequestId) -> DomainResult<bool> {
    let current = stored_request(tx, request_id)?.ok_or(BAD_REQUEST)?;
    let Some(next) = current.state.begin_submit() else {
        return Ok(false);
    };
    if let Some(parent_id) = &current.fallback_parent {
        let parent = stored_request(tx, parent_id)?.ok_or(BAD_REQUEST)?;
        verify_model_route(tx, &parent.route)?;
    } else {
        verify_model_route(tx, &current.route)?;
    }
    set_state(tx, request_id, next)?;
    if current.route.source == BillingSource::Platform {
        let started = jiff::Timestamp::now().as_millisecond() as f64 / 1000.0;
        tx.execute(
            "INSERT INTO local_gateway_request_meta(request_id,dispatch_started_at) VALUES(?1,?2)
             ON CONFLICT(request_id) DO UPDATE SET
                dispatch_started_at=coalesce(local_gateway_request_meta.dispatch_started_at,excluded.dispatch_started_at)",
            params![request_id.as_str(), started],
        )?;
    }
    Ok(true)
}

/// Fail a request that no worker has claimed for dispatch.
pub fn fail_unsent_request(tx: &Transaction<'_>, request_id: &RequestId) -> DomainResult<bool> {
    let Some(request) = stored_request(tx, request_id)? else {
        return Ok(false);
    };
    if request.state != OfficialRequestState::Ready {
        return Ok(false);
    }
    match request.route.source {
        BillingSource::Custom => {
            set_state(tx, request_id, OfficialRequestState::AwaitingStatus)?;
            finalize_custom_attempt(
                tx,
                &LocalUsageFact {
                    request_id: request_id.clone(),
                    outcome: AttemptOutcome::NotSent,
                    usage: UsageObservation::Unknown,
                },
                false,
            )?;
        }
        BillingSource::Platform => set_state(tx, request_id, OfficialRequestState::Failed)?,
    }
    Ok(true)
}

fn release_unsent_dispatch(tx: &Transaction<'_>, request_id: &RequestId) -> DomainResult<()> {
    if tx.execute(
        "UPDATE local_gateway_request SET state='ready',updated_at=CURRENT_TIMESTAMP
         WHERE request_id=?1 AND state='awaiting_status'",
        [request_id.as_str()],
    )? != 1
    {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(())
}

pub fn observe_official_status(
    tx: &Transaction<'_>,
    request_id: &RequestId,
    status: OfficialStatus,
) -> DomainResult<OfficialRequestState> {
    let current = stored_request(tx, request_id)?.ok_or(BAD_REQUEST)?;
    if current.route.source != BillingSource::Platform
        || current.state == OfficialRequestState::Ready
    {
        return Err(BAD_REQUEST);
    }
    let next = current.state.observe(status);
    if next != current.state {
        set_state(tx, request_id, next)?;
    }
    Ok(next)
}

pub fn record_custom_usage(
    tx: &Transaction<'_>,
    request_id: &RequestId,
    fact: &LocalUsageFact,
) -> DomainResult<()> {
    let current = stored_request(tx, request_id)?.ok_or(BAD_REQUEST)?;
    if current.route.source != BillingSource::Custom || current.state == OfficialRequestState::Ready
    {
        return Err(BAD_REQUEST);
    }
    if &fact.request_id != request_id {
        return Err(BAD_REQUEST);
    }
    let serialized = serde_json::to_string(fact).map_err(|_| BAD_REQUEST)?;
    tx.execute(
        "INSERT INTO local_gateway_usage(request_id,fact,created_at) VALUES (?1,?2,CURRENT_TIMESTAMP)
         ON CONFLICT(request_id) DO NOTHING",
        params![request_id.as_str(), serialized],
    )?;
    let saved: String = tx.query_row(
        "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
        [request_id.as_str()],
        |r| r.get(0),
    )?;
    if saved == serialized {
        return Ok(());
    }
    let previous: LocalUsageFact = serde_json::from_str(&saved).map_err(|_| BAD_REQUEST)?;
    if previous.request_id == fact.request_id
        && (previous.outcome == AttemptOutcome::NotSent
            && current.state == OfficialRequestState::AwaitingStatus
            || previous.outcome == fact.outcome
                && previous.usage.total_tokens().is_none()
                && fact.usage.total_tokens().is_some())
    {
        tx.execute(
            "UPDATE local_gateway_usage SET fact=?2 WHERE request_id=?1",
            params![request_id.as_str(), serialized],
        )?;
        return Ok(());
    }
    Err(T2Error::Validation("请求用量已结算".into()))
}

mod routes;
use routes::BAD_ROUTE;
pub use routes::{resolve_model_route, verify_model_route, ModelRouteSnapshot};

#[cfg(test)]
#[path = "model_gateway_tests.rs"]
mod tests;

/// The cached balance supports offline display only. Authorization and
/// settlement are always performed by the official gateway.
pub struct CachedAccountUsage {
    pub report: crate::domain::billing::AccountUsage,
    pub fetched_at: jiff::Timestamp,
}

pub const CURRENT_METERING_VERSION: u64 = 3;

impl CachedAccountUsage {
    pub fn has_valid_cycle(&self) -> bool {
        let cycle = &self.report.cycle;
        !cycle.id.is_empty()
            && cycle.group_id.is_none_or(|id| id > 0)
            && cycle.starts_at < cycle.ends_at
    }
}

pub fn hide_legacy_platform_pricing(
    group: &mut serde_json::Value,
    platform_package: Option<&mut serde_json::Value>,
) {
    if let Some(grant) = group.get_mut("credits_per_cycle") {
        *grant = serde_json::Value::Null;
    }
    if let Some(routes) = platform_package
        .and_then(|package| package.get_mut("routes"))
        .and_then(serde_json::Value::as_array_mut)
    {
        for route in routes.iter_mut().filter_map(serde_json::Value::as_object_mut) {
            route.remove("pricing");
        }
    }
}

pub fn cache_account_usage(tx: &Transaction<'_>, value: &CachedAccountUsage) -> DomainResult<bool> {
    if value.report.metering_version != Some(CURRENT_METERING_VERSION) || !value.has_valid_cycle() {
        return Err(BAD_REQUEST);
    }
    // A current cloud snapshot supersedes legacy data even if the device clock moved back.
    let changed = tx.execute(
        "INSERT INTO local_account_usage_cache(id,snapshot,fetched_at) VALUES (1,?1,?2)
         ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot,fetched_at=excluded.fetched_at
         WHERE json_extract(local_account_usage_cache.snapshot, '$.metering_version') IS NOT ?3
            OR excluded.fetched_at > local_account_usage_cache.fetched_at",
        params![
            serde_json::to_string(&value.report).map_err(|_| BAD_REQUEST)?,
            value.fetched_at.as_microsecond(),
            CURRENT_METERING_VERSION,
        ],
    )?;
    Ok(changed == 1)
}

pub fn load_account_usage(db: &Connection) -> DomainResult<Option<CachedAccountUsage>> {
    db.query_row(
        "SELECT snapshot,fetched_at FROM local_account_usage_cache WHERE id=1",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
    )
    .optional()?
    .map(|(snapshot, fetched_at)| {
        use crate::domain::billing::{AccountUsage, Credits};

        let mut report: AccountUsage = serde_json::from_str(&snapshot)?;
        if report.metering_version != Some(CURRENT_METERING_VERSION) {
            hide_legacy_platform_pricing(&mut report.group, report.platform_package.as_mut());
            report.cycle.configured = false;
            report.cycle.grant = Credits::ZERO;
            report.cycle.settled = Credits::ZERO;
            report.cycle.ledger_remaining = None;
            report.cycle.available = None;
            report.cycle.balance_state = Some("stale".into());
            report.cycle.balance_as_of = None;
            for totals in std::iter::once(&mut report.usage)
                .chain(report.totals.iter_mut())
                .chain(report.items.iter_mut().map(|item| &mut item.totals))
            {
                totals.credits = Credits::ZERO;
                totals.unattributed_credits = Credits::ZERO;
            }
            for item in &mut report.items {
                item.fallback_credits = Credits::ZERO;
            }
        }
        Ok(CachedAccountUsage {
            report,
            fetched_at: jiff::Timestamp::from_microsecond(fetched_at).map_err(|_| BAD_REQUEST)?,
        })
    })
    .transpose()
}
