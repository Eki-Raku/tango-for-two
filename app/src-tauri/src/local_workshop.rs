//! Native workshop text generation on the account-scoped scheduler.
use std::{future::Future, sync::Arc, time::Duration};

use jiff::SignedDuration;
use jiff::Timestamp;
use rusqlite::Transaction;
use serde_json::{json, Value};
use t2_core::{
    domain::billing::{BillingSource, OfficialRequestState, RequestId},
    providers::gateway::{OfficialGateway, OfficialOutcome, ProviderError},
    runtime::lease::{self, Claim},
    storage::{
        model_gateway::{self, GatewayDispatchError, StoredGatewayRequest},
        task_center,
    },
    workshop::{self, generation, Kind, Shard, ShardState, ShardUpdate, LANE},
    DomainResult, T2Error,
};
use tauri::AppHandle;
use tokio::{
    task::JoinSet,
    time::{interval_at, Instant, MissedTickBehavior},
};

use super::ChatAccount;
use crate::local_personal_settings::{dispatch_custom_chat_with_result, AccountSecrets};

const LEASE: SignedDuration = SignedDuration::from_secs(60);
const LEASE_RENEWAL: Duration = Duration::from_secs(20);
const CANCELLATION_CHECK: Duration = Duration::from_millis(200);
const RETRY_DELAY: SignedDuration = SignedDuration::from_secs(2);
const RETRY_WINDOW_MS: i64 = 300_000;
const MAX_CONCURRENT_SHARDS: usize = 3;
const OFFICIAL_WORKSHOP_MAX_TOKENS: u32 = 4096;

pub(super) fn operation(chat: &ChatAccount, action: &str, payload: &Value) -> DomainResult<Value> {
    let owner = chat.owner();
    let now = Timestamp::now();
    let task_id = || {
        payload["task_id"]
            .as_str()
            .ok_or_else(|| T2Error::Validation("missing workshop task ID".into()))
    };
    if action == "workshop_reference_upload" {
        let (_, bytes) = super::decode_role_file(payload, 5 * 1024 * 1024)?;
        let data = chat
            .session
            .while_current(&chat.identity, || {
                t2_core::role_assets::RoleAssets::new(&chat.database, &chat.gate, &chat.stamp)
                    .upload_workshop_reference(&bytes)
            })
            .map_err(|_| T2Error::LocalSessionChanged)??;
        return Ok(json!({"status":"ok","data":data}));
    }
    let data = match action {
        "workshop_profile_start" => {
            chat.write(|tx| workshop::create(tx, owner, Kind::Profile, payload, now))
        }
        "workshop_memory_start" => {
            chat.write(|tx| workshop::create(tx, owner, Kind::Memory, payload, now))
        }
        "workshop_task" => chat.read(|conn| workshop::read(conn, owner, task_id()?, now)),
        "workshop_cancel" => chat.write(|tx| workshop::cancel(tx, owner, task_id()?, now)),
        "workshop_cancel_from_tasks" => {
            return chat.write(|tx| {
                let id = task_id()?;
                workshop::cancel(tx, owner, id, now)?;
                task_center::workshop_item(tx, owner, id)
            });
        }
        "workshop_skip_search" => {
            chat.write(|tx| workshop::skip_search(tx, owner, task_id()?, now))
        }
        _ => return Err(T2Error::Validation("unknown workshop operation".into())),
    }?;
    Ok(json!({"code":200,"data":{"status":"ok","data":data},"trace_id":null}))
}

pub(super) async fn recover(chat: &ChatAccount, payload: &Value) -> DomainResult<Value> {
    let id = payload["task_id"].as_str()
        .ok_or_else(|| T2Error::Validation("missing workshop task ID".into()))?
        .to_owned();
    let recovery_id = id.clone();
    let restore = payload["restore_candidates"] == true;
    let now = Timestamp::now();
    let (mut recovery, official) = chat.blocking(move |chat| chat.read(|conn| {
        let mut recovery = workshop::recovery(conn, chat.owner(), &id, now)?;
        let mut pending_reads = Vec::new();
        let mut failures = Vec::new();
        if matches!(recovery["state"].as_str(), Some("failed" | "succeeded")) {
            let task = workshop::read(conn, chat.owner(), &id, now)?;
            for shard in task["shards"].as_array().into_iter().flatten() {
                if shard["state"] != "failed" {
                    continue;
                }
                let key = shard["key"].as_str().ok_or(T2Error::LocalStorage("invalid workshop shard"))?;
                let request_id = workshop::shard_request_id(&id, key)?;
                let platform = model_gateway::load_gateway_request(conn, &request_id)?
                    .is_some_and(|request| request.route.source == BillingSource::Platform);
                let failure_index = failures.len();
                let mut failure = json!({
                    "label": shard["label"], "error_code": shard["error_code"], "official": platform,
                    "request_id": if platform { Some(request_id.as_str()) } else { None },
                });
                if let Some(reason) = shard["diagnostic"]["parse_reason"].as_str() {
                    failure["parse_reason"] = json!(reason);
                }
                failures.push(failure);
                if platform && shard["error_code"] != "WS-3009" {
                    pending_reads.push((failure_index, request_id));
                }
            }
        }
        if !failures.is_empty() {
            recovery["failures"] = failures.into();
        }
        Ok((recovery, pending_reads))
    })).await?;
    if official.is_empty() {
        return Ok(recovery);
    }
    let current = chat.current()?;
    let client = OfficialGateway::for_backend(&chat.identity.scope.backend);
    if let Ok(client) = client {
        if restore && recovery["can_restore_candidates"] == true {
            let request_id = &official[0].1;
            let token = &current.tokens.access_token;
            let lookup = async {
                let detail = client.workshop_failure(token, request_id.as_str()).await?;
                if detail["result_available"] != true {
                    return Ok::<_, ProviderError>(None);
                }
                match client.lookup(token, request_id.as_str()).await? {
                    OfficialOutcome::Succeeded(result) => Ok(Some(result)),
                    _ => Ok(None),
                }
            };
            let result = tokio::time::timeout(Duration::from_secs(5), lookup).await;
            if let Ok(Ok(Some(result))) = result {
                let candidate = chat.read(|conn| {
                    workshop::recover_memory_candidates(conn, chat.owner(), &recovery_id, &result, now)
                });
                if let Ok(candidate) = candidate {
                    recovery["memories"] = candidate;
                }
            }
            chat.current()?;
            return Ok(recovery);
        }
        let client = Arc::new(client);
        let mut reads = JoinSet::new();
        for (index, id) in official {
            let client = Arc::clone(&client);
            let token = current.tokens.access_token.clone();
            reads.spawn(async move {
                let detail = tokio::time::timeout(
                    Duration::from_secs(4), client.workshop_failure(&token, id.as_str()),
                ).await.ok().and_then(Result::ok);
                (index, detail)
            });
        }
        while let Some(result) = reads.join_next().await {
            if let Ok((index, Some(detail))) = result {
                recovery["failures"][index]["receipt"] = detail;
            }
        }
    }
    chat.current()?;
    Ok(recovery)
}

pub(super) async fn run_next(app: &AppHandle, chat: &ChatAccount) -> DomainResult<bool> {
    let owner = chat.owner();
    let Some(claim) = chat.write(|tx| lease::claim(tx, owner, LANE, Timestamp::now(), LEASE))?
    else {
        return Ok(false);
    };
    match run_generation(app, chat, &claim).await {
        Ok(()) | Err(T2Error::LocalRoleConflict) => Ok(true),
        Err(error) => Err(error),
    }
}

async fn run_generation(app: &AppHandle, chat: &ChatAccount, claim: &Claim) -> DomainResult<()> {
    let owner = chat.owner();
    let work = chat.write(|tx| workshop::open_claim(tx, owner, claim, Timestamp::now(), LEASE))?;
    let Some(first) = work.shards.iter().find(|shard| needs_dispatch(shard)) else {
        return chat.write(|tx| finish_fan_out(tx, owner, claim));
    };

    let sources = if work.kind == Kind::Profile {
        if let Some(sources) =
            chat.read(|conn| workshop::cached_sources(conn, owner, &claim.key))?
        {
            sources
        } else {
            let Some(sources) = prepare_sources(app, chat, claim, &first.key, &work).await? else {
                return Ok(());
            };
            sources
        }
    } else {
        Vec::new()
    };
    let shards = chat.write(|tx| prepare_shards(tx, owner, claim))?;
    let work = Arc::new(work);
    let sources = Arc::new(sources);
    run_fan_out(
        shards,
        |shard| {
            let (app, chat, claim) = (app.clone(), chat.clone(), claim.clone());
            let (work, sources) = (Arc::clone(&work), Arc::clone(&sources));
            async move { dispatch_shard(&app, &chat, &claim, &work, &sources, shard).await }
        },
        || chat.read(|conn| claim.verify(conn, owner, Timestamp::now())),
        || chat.write(|tx| claim.renew(tx, owner, Timestamp::now(), LEASE)),
        |ids| chat.write(|tx| model_gateway::settle_aborted_custom_requests(tx, ids).map(|_| ())),
    )
    .await?;
    chat.write(|tx| finish_fan_out(tx, owner, claim))
}

fn needs_dispatch(shard: &Shard) -> bool {
    matches!(shard.state, ShardState::Pending | ShardState::Running)
}

struct ShardDispatch {
    key: String,
    id: RequestId,
    started_at_ms: Option<i64>,
    request: Option<StoredGatewayRequest>,
}

fn prepare_shards(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
) -> DomainResult<Vec<ShardDispatch>> {
    claim.verify(tx, owner, Timestamp::now())?;
    let work = workshop::read_work(tx, owner, &claim.key)?;
    work.shards
        .iter()
        .filter(|shard| needs_dispatch(shard))
        .map(|shard| {
            let key = &shard.key;
            let id = workshop::shard_request_id(&claim.key, key)?;
            let request = model_gateway::prepare_gateway_request(tx, &id, "workshop")?;
            Ok(ShardDispatch {
                key: key.clone(),
                id,
                started_at_ms: shard.started_at_ms,
                request,
            })
        })
        .collect()
}

async fn run_fan_out<F>(
    shards: Vec<ShardDispatch>,
    dispatch: impl Fn(ShardDispatch) -> F,
    verify: impl Fn() -> DomainResult<()>,
    renew: impl Fn() -> DomainResult<()>,
    settle_aborted: impl FnOnce(&[RequestId]) -> DomainResult<()>,
) -> DomainResult<()>
where
    F: Future<Output = DomainResult<()>> + Send + 'static,
{
    let request_ids: Vec<_> = shards.iter().map(|shard| shard.id.clone()).collect();
    let mut pending = shards.into_iter();
    let mut tasks = JoinSet::new();
    for shard in pending.by_ref().take(MAX_CONCURRENT_SHARDS) {
        tasks.spawn(dispatch(shard));
    }
    let now = Instant::now();
    // An in-flight provider may remain silent well beyond a cancellation.
    let mut cancellation = interval_at(now + CANCELLATION_CHECK, CANCELLATION_CHECK);
    let mut heartbeat = interval_at(now + LEASE_RENEWAL, LEASE_RENEWAL);
    cancellation.set_missed_tick_behavior(MissedTickBehavior::Skip);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut first_shard_error = None;

    while !tasks.is_empty() {
        let result = tokio::select! {
            _ = heartbeat.tick() => renew(),
            _ = cancellation.tick() => verify(),
            Some(joined) = tasks.join_next() => {
                let result = joined.unwrap_or(Err(T2Error::LocalStorage("workshop shard worker unavailable")));
                match result {
                    Ok(()) => {
                        if let Some(shard) = pending.next() {
                            tasks.spawn(dispatch(shard));
                        }
                        Ok(())
                    }
                    Err(error @ (
                        T2Error::LocalRoleConflict
                        | T2Error::LocalSessionChanged
                        | T2Error::LocalAccountRestricted
                        | T2Error::InvalidLocalScope
                    )) => Err(error),
                    Err(error) => {
                        // Let already-dispatched siblings commit before returning the error.
                        first_shard_error.get_or_insert(error);
                        pending = Default::default();
                        Ok(())
                    }
                }
            }
        };
        if let Err(error) = result {
            tasks.abort_all();
            while tasks.join_next().await.is_some() {}
            settle_aborted(&request_ids)?;
            return Err(error);
        }
    }
    first_shard_error.map_or(Ok(()), Err)
}

fn start_shard(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    shard: &ShardDispatch,
    now: Timestamp,
) -> DomainResult<i64> {
    workshop::record_shard(
        tx,
        owner,
        claim,
        &shard.key,
        ShardUpdate::Running { phase: "fan_out" },
        now,
        LEASE,
    )?;
    Ok(shard.started_at_ms.unwrap_or(now.as_millisecond()))
}

async fn dispatch_shard(
    app: &AppHandle,
    chat: &ChatAccount,
    claim: &Claim,
    work: &workshop::Work,
    sources: &[Value],
    shard: ShardDispatch,
) -> DomainResult<()> {
    let owner = chat.owner();
    let messages = generation::messages(work.kind, &shard.key, &work.request, sources)?;
    let started_at_ms = chat.write(|tx| start_shard(tx, owner, claim, &shard, Timestamp::now()))?;
    let ShardDispatch {
        ref key,
        ref id,
        ref request,
        ..
    } = shard;
    let fail_unsent = || chat.write(|tx| fail_unsent_shard(tx, owner, claim, work, key, id));

    let response = match request {
        Some(request) if request.route.source == BillingSource::Platform => {
            let body = json!({
                "messages": messages,
                "max_tokens": OFFICIAL_WORKSHOP_MAX_TOKENS
            });
            let outcome = chat
                .dispatch_official(id, Some(&body), |conn, _| {
                    claim.verify(conn, owner, Timestamp::now())
                })
                .await;
            return chat.write(|tx| {
                apply_official_shard(
                    tx,
                    owner,
                    claim,
                    work,
                    &shard,
                    started_at_ms,
                    Timestamp::now(),
                    outcome,
                )
            });
        }
        Some(request) if request.state == OfficialRequestState::Ready => {
            let body = json!({"messages": messages});
            let result = dispatch_custom_chat_with_result(
                app,
                &chat.identity,
                &chat.database,
                &chat.gate,
                &chat.stamp,
                id,
                &body,
                |conn| claim.verify(conn, owner, Timestamp::now()),
                |tx, response| record_shard_response(tx, owner, claim, work, key, Some(response)),
            )
            .await;
            if custom_shard_settled(result, fail_unsent)? {
                return Ok(());
            }
            None
        }
        Some(request) if request.state == OfficialRequestState::AwaitingStatus => {
            // A recovered lease may inherit a custom dispatch interrupted before cleanup.
            chat.write(|tx| {
                claim.verify(tx, owner, Timestamp::now())?;
                model_gateway::settle_aborted_custom_requests(tx, std::slice::from_ref(id))
            })?;
            None
        }
        _ => None,
    };
    chat.write(|tx| record_shard_response(tx, owner, claim, work, key, response.as_ref()))
}

fn apply_official_shard(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    work: &workshop::Work,
    shard: &ShardDispatch,
    started_at_ms: i64,
    now: Timestamp,
    outcome: Result<OfficialOutcome, GatewayDispatchError>,
) -> DomainResult<()> {
    let key = &shard.key;
    match outcome {
        Ok(OfficialOutcome::Succeeded(result)) => {
            record_shard_response(tx, owner, claim, work, key, Some(&result))
        }
        Ok(OfficialOutcome::Failed(Some(detail))) => workshop::record_shard(
            tx,
            owner,
            claim,
            key,
            ShardUpdate::FailedWithDetail("WS-3011", &json!(detail)),
            now,
            LEASE,
        ),
        Ok(OfficialOutcome::Failed(None) | OfficialOutcome::BudgetPaused) => {
            workshop::record_shard(
                tx,
                owner,
                claim,
                key,
                ShardUpdate::Failed("WS-3011"),
                now,
                LEASE,
            )
        }
        Ok(OfficialOutcome::Uncertain) => record_unknown_delivery(tx, owner, claim, key, now),
        Err(GatewayDispatchError::Storage(error)) => settle_shard_storage_error(error, || {
            fail_unsent_shard(tx, owner, claim, work, key, &shard.id)
        }),
        Err(GatewayDispatchError::Provider(error)) if error.rejects_official_request() => {
            workshop::record_shard(
                tx,
                owner,
                claim,
                key,
                ShardUpdate::Failed("WS-3011"),
                now,
                LEASE,
            )
        }
        outcome => {
            if outcome.is_err_and(|error| {
                matches!(
                    error, GatewayDispatchError::Provider(error) if error.definitely_not_sent()
                )
            }) && model_gateway::fail_unsent_request(tx, &shard.id)?
            {
                return workshop::record_shard(
                    tx,
                    owner,
                    claim,
                    key,
                    ShardUpdate::Failed("WS-3009"),
                    now,
                    LEASE,
                );
            }
            if now.as_millisecond().saturating_sub(started_at_ms) >= RETRY_WINDOW_MS {
                return record_unknown_delivery(tx, owner, claim, key, now);
            }
            Ok(())
        }
    }
}

fn record_unknown_delivery(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    key: &str,
    now: Timestamp,
) -> DomainResult<()> {
    workshop::record_shard(
        tx,
        owner,
        claim,
        key,
        ShardUpdate::Failed("WS-3010"),
        now,
        LEASE,
    )
}

fn settle_shard_storage_error(
    error: T2Error,
    fail_unsent: impl FnOnce() -> DomainResult<()>,
) -> DomainResult<()> {
    match error {
        T2Error::Validation(_) => fail_unsent(),
        error => Err(error),
    }
}

fn fail_unsent_shard(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    work: &workshop::Work,
    key: &str,
    id: &RequestId,
) -> DomainResult<()> {
    model_gateway::fail_unsent_request(tx, id)?;
    // record_shard_response verifies the lease and rolls back both writes if stale.
    record_shard_response(tx, owner, claim, work, key, None)
}

fn custom_shard_settled(
    result: Result<Value, GatewayDispatchError>,
    fail_unsent: impl FnOnce() -> DomainResult<()>,
) -> DomainResult<bool> {
    match result {
        Ok(_) => Ok(true),
        Err(GatewayDispatchError::Provider(_)) => Ok(false),
        Err(GatewayDispatchError::Storage(error)) => {
            settle_shard_storage_error(error, fail_unsent).map(|()| true)
        }
    }
}

fn record_shard_response(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    work: &workshop::Work,
    key: &str,
    response: Option<&Value>,
) -> DomainResult<()> {
    let record =
        |update| workshop::record_shard(tx, owner, claim, key, update, Timestamp::now(), LEASE);
    let Some(response) = response else {
        return record(ShardUpdate::Failed("WS-3005"));
    };
    match generation::parse_shard_response(work.kind, key, &work.request, response) {
        Ok(candidate) => record(ShardUpdate::Succeeded(&candidate)),
        Err(reason) => record(ShardUpdate::FailedWithDetail(
            "WS-3012",
            &json!({"parse_reason": reason}),
        )),
    }
}

fn finish_fan_out(tx: &Transaction<'_>, owner: &str, claim: &Claim) -> DomainResult<()> {
    let now = Timestamp::now();
    claim.verify(tx, owner, now)?;
    let work = workshop::read_work(tx, owner, &claim.key)?;
    if work.shards.iter().any(needs_dispatch) {
        return claim.retry(tx, owner, now, now + RETRY_DELAY);
    }
    settle_generation(tx, owner, claim, &work, now)
}

fn settle_generation(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    work: &workshop::Work,
    now: Timestamp,
) -> DomainResult<()> {
    let all_unsent = work
        .shards
        .iter()
        .all(|shard| shard.error_code.as_deref() == Some("WS-3009"));
    let any_unknown = work
        .shards
        .iter()
        .any(|shard| shard.error_code.as_deref() == Some("WS-3010"));
    let all_officially_rejected = work
        .shards
        .iter()
        .all(|shard| shard.error_code.as_deref() == Some("WS-3011"));
    let all_invalid_output = work.shards.iter().all(|shard| {
        shard.state == ShardState::Failed && shard.error_code.as_deref() == Some("WS-3012")
    });
    let (result, error_code) = if all_unsent {
        (None, "WS-3009")
    } else if all_officially_rejected {
        (None, "WS-3011")
    } else if any_unknown
        && !work
            .shards
            .iter()
            .any(|shard| shard.state == ShardState::Succeeded)
    {
        (None, "WS-3010")
    } else if all_invalid_output {
        (None, "WS-3012")
    } else if work.kind == Kind::Profile
        && !work.request["regenerate_field"].is_string()
        && work
            .shards
            .iter()
            .all(|shard| shard.state == ShardState::Failed)
    {
        (None, "WS-3004")
    } else {
        let error = work
            .shards
            .first()
            .and_then(|shard| shard.error_code.as_deref())
            .unwrap_or("WS-3005");
        (generation::result(work).ok(), error)
    };
    let mut error = json!({
        "status": "error",
        "error_code": error_code,
        "error_message": match error_code {
            "WS-3009" => "未能连接官方模型服务，请求未发出，本次未扣费。",
            "WS-3010" => "暂未确认官方模型的处理结果，请保留原任务号，避免重复提交。",
            "WS-3011" => "官方模型请求未成功，请在任务中心查看原请求的状态与费用。",
            "WS-3012" => "模型已返回，但本机未能保存可用候选，请在任务中心查看费用。",
            _ => "未能生成候选"
        }
    });
    let diagnostic = work
        .shards
        .iter()
        .filter(|shard| {
            shard.state == ShardState::Failed
                && (error_code == "WS-3004" || shard.error_code.as_deref() == Some(error_code))
        })
        .find_map(|shard| shard.diagnostic.as_ref());
    if let Some(diagnostic) = diagnostic {
        error["diagnostic"] = diagnostic.clone();
    }
    workshop::settle(
        tx,
        owner,
        claim,
        result.as_ref().ok_or(&error),
        &[],
        now,
    )?;
    Ok(())
}

async fn prepare_sources(
    app: &AppHandle,
    chat: &ChatAccount,
    claim: &Claim,
    shard: &str,
    work: &workshop::Work,
) -> DomainResult<Option<Vec<Value>>> {
    let owner = chat.owner();
    chat.write(|tx| {
        workshop::record_shard(
            tx,
            owner,
            claim,
            shard,
            ShardUpdate::Running { phase: "search" },
            Timestamp::now(),
            LEASE,
        )
    })?;
    let source_work = work.request["source_work"]
        .as_str()
        .unwrap_or_default()
        .trim();
    let name = work.request["name"].as_str().unwrap_or_default().trim();
    let query = format!("{name} {source_work}");
    let reused = if work.skip_search || !work.request["regenerate_field"].is_string() {
        None
    } else {
        work.request["source_profile_task_id"]
            .as_str()
            .map(|id| {
                chat.read(|conn| {
                    workshop::reusable_sources(conn, owner, id, name, source_work, Timestamp::now())
                })
            })
            .transpose()?
            .flatten()
    };
    let result = if work.skip_search || source_work.is_empty() {
        Ok((Vec::new(), Timestamp::now().as_millisecond()))
    } else if let Some(sources) = reused {
        Ok(sources)
    } else {
        tokio::select! {
            result = fetch_sources(app, chat, claim, &query) => result.map(|sources| (sources, Timestamp::now().as_millisecond())),
            result = wait_for_skip(chat, claim) => result.map(|_| (Vec::new(), Timestamp::now().as_millisecond())).map_err(SearchFailure::Storage),
        }
    };
    chat.write(|tx| finish_search(tx, owner, claim, result, Timestamp::now()))
}

fn finish_search(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &Claim,
    result: Result<(Vec<Value>, i64), SearchFailure>,
    now: Timestamp,
) -> DomainResult<Option<Vec<Value>>> {
    let (sources, at) = match result {
        Ok(sources) => sources,
        Err(SearchFailure::NotConfigured) => (Vec::new(), now.as_millisecond()),
        Err(SearchFailure::Storage(error)) => return Err(error),
        Err(SearchFailure::Provider(code)) => {
            claim.verify(tx, owner, now)?;
            if !workshop::read_work(tx, owner, &claim.key)?.skip_search {
                let error = json!({
                    "status": "error",
                    "error_code": code,
                    "error_message": "检索暂未取得可用来源"
                });
                workshop::settle(tx, owner, claim, Err(&error), &[], now)?;
                return Ok(None);
            }
            (Vec::new(), now.as_millisecond())
        }
    };
    workshop::save_sources(tx, owner, claim, &sources, at, now)?;
    workshop::cached_sources(tx, owner, &claim.key)
}

enum SearchFailure {
    NotConfigured,
    Storage(T2Error),
    Provider(&'static str),
}

async fn wait_for_skip(chat: &ChatAccount, claim: &Claim) -> DomainResult<()> {
    loop {
        tokio::time::sleep(CANCELLATION_CHECK).await;
        if chat.read(|conn| {
            claim.verify(conn, chat.owner(), Timestamp::now())?;
            Ok(workshop::read_work(conn, chat.owner(), &claim.key)?.skip_search)
        })? {
            return Ok(());
        }
    }
}

#[cfg(test)]
#[path = "local_workshop/tests.rs"]
mod tests;

async fn fetch_sources(
    app: &AppHandle,
    chat: &ChatAccount,
    claim: &Claim,
    query: &str,
) -> Result<Vec<Value>, SearchFailure> {
    let (provider, key) = chat
        .read(|conn| {
            claim.verify(conn, chat.owner(), Timestamp::now())?;
            let (provider, reference) = t2_core::personal_settings::stored_search(conn)?;
            let scope = t2_core::AccountScope::new(&chat.identity.scope.backend, chat.owner())?;
            let store = AccountSecrets::new(app, &scope);
            let key = reference
                .map(|reference| store.read_search_key(&provider, &reference))
                .transpose()?
                .flatten();
            Ok((provider, key))
        })
        .map_err(SearchFailure::Storage)?;
    let key = key.ok_or(SearchFailure::NotConfigured)?;
    t2_core::providers::search::web_search(&provider, &key, query)
        .await
        .map_err(|error| {
            SearchFailure::Provider(match error {
                ProviderError::Http(401 | 403) => "WS-2004",
                ProviderError::Http(429) => "WS-3003",
                _ => "WS-3001",
            })
        })
}
