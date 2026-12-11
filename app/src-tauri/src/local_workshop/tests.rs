use std::{collections::HashMap, path::PathBuf};

use t2_core::{
    domain::billing::{AttemptOutcome, LocalUsageFact, UsageObservation, UsageTotals},
    providers::gateway::OfficialFailureDetail,
    AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::timeout,
};

use rusqlite::Connection;

use super::*;

const OWNER: &str = "workshop-test";
const TEST_TIMEOUT: Duration = Duration::from_secs(5);
const KEY_REF: &str = "model-1-0123456789abcdef0123456789abcdef";

struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Account {
    db: AccountDb,
    gate: AccountGate,
    stamp: SessionStamp,
    _root: Cleanup,
}

impl Account {
    fn open() -> Self {
        let root = Cleanup(
            std::env::temp_dir().join(format!("t2-workshop-test-{}", uuid::Uuid::new_v4())),
        );
        let scope = AccountScope::new("https://qa.invalid", OWNER).unwrap();
        let db = AccountDb::open(&root.0, scope.clone()).unwrap();
        let gate = AccountGate::default();
        let stamp = SessionStamp::new(scope, 1);
        gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
        Self {
            db,
            gate,
            stamp,
            _root: root,
        }
    }

    fn open_custom() -> Self {
        let account = Self::open();
        account
            .write(|tx| {
                tx.execute(
                    "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
                     VALUES (1,'fixture','https://example.invalid',1,?1)",
                    [KEY_REF],
                )?;
                tx.execute(
                    "INSERT INTO local_model_route VALUES ('workshop','custom',1,'fixture',0,0)",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        account
    }

    fn write<T>(
        &self,
        action: impl FnOnce(&Transaction<'_>) -> DomainResult<T>,
    ) -> DomainResult<T> {
        self.db.write(&self.gate, &self.stamp, action)
    }

    fn read<T>(&self, action: impl FnOnce(&Connection) -> DomainResult<T>) -> DomainResult<T> {
        self.db.read(&self.gate, &self.stamp, action)
    }

    fn view(&self, claim: &Claim) -> Value {
        self.read(|conn| workshop::read(conn, OWNER, &claim.key, Timestamp::now()))
            .unwrap()
    }

    fn prepare_profile(&self) -> (Claim, Arc<workshop::Work>, Vec<ShardDispatch>) {
        self.write(|tx| {
            let now = Timestamp::now();
            workshop::create(tx, OWNER, Kind::Profile, &json!({"name": "测试角色"}), now)?;
            let claim = lease::claim(tx, OWNER, LANE, now, LEASE)?.unwrap();
            let work = workshop::open_claim(tx, OWNER, &claim, now, LEASE)?;
            workshop::save_sources(
                tx,
                OWNER,
                &claim,
                &[json!({"title":"来源"})],
                now.as_millisecond(),
                now,
            )?;
            let shards = prepare_shards(tx, OWNER, &claim)?;
            Ok((claim, Arc::new(work), shards))
        })
        .unwrap()
    }
}

#[test]
fn official_failure_and_missing_candidates_are_different_task_outcomes() {
    let provider_diagnostic = json!({"stage":"provider_model_not_found","http_status":503,
        "provider_error_code":"model_not_found","model_name":"vendor/model"});
    for (outcome, expected, diagnostic) in [
        (
            OfficialOutcome::Failed(OfficialFailureDetail::from_receipt(&provider_diagnostic)),
            "WS-3011",
            provider_diagnostic,
        ),
        (
            OfficialOutcome::Succeeded(json!({"choices":[{"message":{"content":"未返回候选"}}]})),
            "WS-3012",
            json!({"parse_reason":"invalid_json"}),
        ),
    ] {
        let account = Account::open();
        account.write(|tx| {
            let now = Timestamp::now();
            workshop::create(tx, OWNER, Kind::Memory, &json!({
                "name":"测试角色",
                "profile":{"background":"设定"}
            }), now)?;
            let claim = lease::claim(tx, OWNER, LANE, now, LEASE)?.unwrap();
            let work = workshop::open_claim(tx, OWNER, &claim, now, LEASE)?;
            let shard = prepare_shards(tx, OWNER, &claim)?.remove(0);
            let started = start_shard(tx, OWNER, &claim, &shard, now)?;
            apply_official_shard(tx, OWNER, &claim, &work, &shard, started, now, Ok(outcome))?;
            finish_fan_out(tx, OWNER, &claim)?;
            let view = workshop::read(tx, OWNER, &claim.key, now)?;
            assert_eq!(view["error"]["error_code"], expected);
            assert_eq!(view["shards"][0]["error_code"], expected);
            assert_eq!(view["error"]["diagnostic"], diagnostic);
            assert_eq!(view["shards"][0]["diagnostic"], diagnostic);
            if expected == "WS-3012" {
                let response = json!({"choices":[{"message":{"content":[
                    {"type":"text","text":r#"{"memory_candidates":[{"content":"原收据候选"}],"#},
                    {"type":"text","text":r#""seed_tags":[]}"#}
                ]}}]});
                let restored = workshop::recover_memory_candidates(tx, OWNER, &claim.key, &response, now)?;
                assert_eq!(restored["memory_candidates"][0]["content"], "原收据候选");
                assert_eq!(workshop::read(tx, OWNER, &claim.key, now)?, view);
                assert!(workshop::recover_memory_candidates(tx, "other", &claim.key, &response, now).is_err());
            }
            Ok(())
        }).unwrap();
    }
}

#[test]
fn missing_search_key_keeps_the_same_profile_task_runnable() {
    let account = Account::open();
    account
        .write(|tx| {
            let now = Timestamp::now();
            let task = workshop::create(
                tx,
                OWNER,
                Kind::Profile,
                &json!({"name":"鲁滨逊","source_work":"鲁滨逊漂流记"}),
                now,
            )?;
            let id = task["task_id"].as_str().unwrap();
            let claim = lease::claim(tx, OWNER, LANE, now, LEASE)?.unwrap();
            assert_eq!(claim.key, id);
            workshop::open_claim(tx, OWNER, &claim, now, LEASE)?;
            workshop::record_shard(
                tx,
                OWNER,
                &claim,
                "background",
                ShardUpdate::Running { phase: "search" },
                now,
                LEASE,
            )?;

            let sources = finish_search(tx, OWNER, &claim, Err(SearchFailure::NotConfigured), now)?;

            assert_eq!(sources, Some(Vec::new()));
            assert_eq!(workshop::read(tx, OWNER, id, now)?["phase"], "fan_out");
            assert_eq!(workshop::cached_sources(tx, OWNER, id)?, Some(Vec::new()));
            assert_eq!(workshop::read(tx, OWNER, id, now)?["warnings"], json!([]));
            assert_eq!(prepare_shards(tx, OWNER, &claim)?.len(), 5);
            Ok(())
        })
        .unwrap();
}

#[test]
fn all_failed_shards_settle_the_profile_as_failed() {
    let account = Account::open();
    let (claim, work, shards) = account.prepare_profile();
    account
        .write(|tx| {
            for shard in shards {
                record_shard_response(tx, OWNER, &claim, &work, &shard.key, None)?;
            }
            finish_fan_out(tx, OWNER, &claim)
        })
        .unwrap();

    let result = account.view(&claim);
    assert_eq!(result["state"], "failed");
    assert_eq!(result["error"]["error_code"], "WS-3004");
    assert!(result["result"].is_null());
}

#[test]
fn profile_preserves_each_successful_field_regardless_of_completion_order() {
    let fields = [
        "background",
        "speech_pattern",
        "world_setting",
        "extra_rules",
    ];
    let invalid = json!({"choices":[{"message":{"content":"not json"}}]});
    let valid = json!({"choices":[{"message":{"content":[
        {"type":"text","text":r#"{"candidates":["有效候选"]}"#}
    ]}}]});
    let account = Account::open();
    for mask in 0..(1 << fields.len()) {
        for reverse in [false, true] {
            let (claim, work, mut shards) = account.prepare_profile();
            if reverse {
                shards.reverse();
            }
            account
                .write(|tx| {
                    for shard in &shards {
                        let accepted = fields
                            .iter()
                            .position(|field| *field == shard.key)
                            .is_some_and(|i| mask & (1 << i) != 0);
                        let response = if accepted { &valid } else { &invalid };
                        record_shard_response(
                            tx,
                            OWNER,
                            &claim,
                            &work,
                            &shard.key,
                            Some(response),
                        )?;
                    }
                    finish_fan_out(tx, OWNER, &claim)
                })
                .unwrap();
            let task = account.view(&claim);
            assert_eq!(task["warnings"], json!([]));
            if mask == 0 {
                assert_eq!(task["state"], "failed");
                assert_eq!(task["error"]["error_code"], "WS-3012");
                assert_eq!(
                    task["error"]["diagnostic"],
                    json!({"parse_reason":"invalid_json"})
                );
                assert!(task["result"].is_null());
                continue;
            }
            assert_eq!(task["state"], "succeeded");
            let data = &task["result"]["data"];
            for (i, field) in fields.iter().enumerate() {
                if mask & (1 << i) != 0 {
                    assert_eq!(data["candidates_by_field"][*field], json!(["有效候选"]));
                    assert_eq!(data["field_outcomes"][*field]["state"], "succeeded");
                } else {
                    assert_eq!(data["candidates_by_field"][*field], json!([]));
                    assert_eq!(data["field_outcomes"][*field]["reason_code"], "WS-3012");
                }
            }
        }
    }
}

#[tokio::test]
async fn invalidated_route_fails_unsent_shards_and_finishes_the_task() {
    for (source, disable_connection) in [
        (BillingSource::Platform, false),
        (BillingSource::Custom, false),
        (BillingSource::Custom, true),
    ] {
        let account = Account::open();
        account.write(|tx| {
            tx.execute(
                "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
                 VALUES (1,'fixture','https://example.invalid',1,'fixture-reference')",
                [],
            )?;
            if source == BillingSource::Custom {
                tx.execute("INSERT INTO local_model_route VALUES ('workshop','custom',1,'fixture',0,0)", [])?;
            }
            Ok(())
        }).unwrap();
        let (claim, work, shards) = account.prepare_profile();
        account.write(|tx| {
                match (source, disable_connection) {
                    (BillingSource::Platform, _) => tx.execute(
                    "INSERT INTO local_model_route VALUES ('workshop','custom',1,'fixture',0,0)", [],
                )?,
                    (BillingSource::Custom, false) => tx.execute(
                    "UPDATE local_model_route SET model_name='replacement' WHERE purpose='workshop'", [],
                )?,
                    (BillingSource::Custom, true) => tx.execute(
                        "UPDATE local_model_connection SET enabled=0 WHERE id=1", [],
                    )?,
            };
            Ok(())
        }).unwrap();

        for shard in &shards {
            assert_eq!(shard.request.as_ref().unwrap().route.source, source);
            let body = json!({"messages":[{"role":"user","content":"fixture"}]});
            let verify = |conn: &Connection| claim.verify(conn, OWNER, Timestamp::now());
            let error = match source {
                BillingSource::Platform => model_gateway::dispatch_official_checked(
                    &account.db,
                    &account.gate,
                    &account.stamp,
                    "unused-token",
                    &shard.id,
                    Some(&body),
                    verify,
                )
                .await
                .err(),
                BillingSource::Custom => model_gateway::dispatch_custom_chat_checked(
                    &account.db,
                    &account.gate,
                    &account.stamp,
                    &shard.id,
                    &body,
                    verify,
                    |_, _| Ok(Some("unused-key".into())),
                )
                .await
                .err(),
            };
            let Some(GatewayDispatchError::Storage(error @ T2Error::Validation(_))) = error else {
                panic!("expected pre-send route validation error, got {error:?}");
            };
            settle_shard_storage_error(error, || {
                account.write(|tx| {
                    assert_eq!(
                        model_gateway::load_gateway_request(tx, &shard.id)?
                            .unwrap()
                            .state,
                        OfficialRequestState::Ready
                    );
                    fail_unsent_shard(tx, OWNER, &claim, &work, &shard.key, &shard.id)?;
                    assert_eq!(
                        model_gateway::load_gateway_request(tx, &shard.id)?
                            .unwrap()
                            .state,
                        OfficialRequestState::Failed
                    );
                    assert!(!model_gateway::fail_unsent_request(tx, &shard.id)?);
                    let raw: Option<String> = tx.query_row(
                        "SELECT (SELECT fact FROM local_gateway_usage WHERE request_id=?1)",
                        [shard.id.as_str()],
                        |row| row.get(0),
                    )?;
                    if source == BillingSource::Custom {
                        let fact: LocalUsageFact = serde_json::from_str(&raw.unwrap())?;
                        assert_eq!(fact.outcome, AttemptOutcome::NotSent);
                        assert_eq!(fact.usage.total_tokens(), None);
                    } else {
                        assert!(raw.is_none());
                    }
                    Ok(())
                })
            })
            .unwrap();
        }
        account
            .write(|tx| finish_fan_out(tx, OWNER, &claim))
            .unwrap();
        let settled = account.view(&claim);
        assert_eq!(settled["state"], "failed");
        assert_eq!(settled["error"]["error_code"], "WS-3004");
        for shard in settled["shards"].as_array().unwrap() {
            assert_eq!(shard["state"], "failed");
            assert_eq!(shard["error_code"], "WS-3005");
        }
        account
            .write(|tx| {
                assert!(
                    lease::claim(tx, OWNER, LANE, Timestamp::now() + RETRY_DELAY, LEASE)?.is_none()
                );
                Ok(())
            })
            .unwrap();
    }
}

#[tokio::test]
async fn missing_custom_key_fails_unsent_shard_but_keystore_io_error_leaves_it_ready() {
    let account = Account::open_custom();
    let (claim, work, shards) = account.prepare_profile();
    let shard = &shards[0];
    let payload = json!({"messages":[{"role":"user","content":"fixture"}]});
    let dispatch = |key_result| {
        model_gateway::dispatch_custom_chat_with_result(
            &account.db,
            &account.gate,
            &account.stamp,
            &shard.id,
            &payload,
            |conn| claim.verify(conn, OWNER, Timestamp::now()),
            move |id, reference| {
                assert_eq!(id, 1);
                assert_eq!(reference, KEY_REF);
                key_result
            },
            |_, _| panic!("a request without a key must not get a provider response"),
        )
    };

    let io_error = dispatch(Err(T2Error::LocalStorage("keystore I/O"))).await;
    assert!(matches!(
        custom_shard_settled(io_error, || panic!("a keystore I/O error is retryable")),
        Err(T2Error::LocalStorage("keystore I/O"))
    ));
    let missing = dispatch(Ok(None)).await;
    assert!(
        matches!(&missing, Err(GatewayDispatchError::Storage(T2Error::Validation(message)))
            if message == "个人模型连接缺少可用密钥")
    );
    assert!(custom_shard_settled(missing, || {
        account.write(|tx| {
            assert_eq!(
                model_gateway::load_gateway_request(tx, &shard.id)?
                    .unwrap()
                    .state,
                OfficialRequestState::Ready
            );
            fail_unsent_shard(tx, OWNER, &claim, &work, &shard.key, &shard.id)
        })
    })
    .unwrap());

    account
        .read(|conn| {
            assert_eq!(
                model_gateway::load_gateway_request(conn, &shard.id)?
                    .unwrap()
                    .state,
                OfficialRequestState::Failed
            );
            let raw: String = conn.query_row(
                "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
                [shard.id.as_str()],
                |row| row.get(0),
            )?;
            let fact: LocalUsageFact = serde_json::from_str(&raw)?;
            assert_eq!(fact.outcome, AttemptOutcome::NotSent);
            Ok(())
        })
        .unwrap();
    let view = account.view(&claim);
    assert_eq!(view["shards"][0]["state"], "failed");
    assert_eq!(view["shards"][0]["error_code"], "WS-3005");
    let remaining = account
        .write(|tx| prepare_shards(tx, OWNER, &claim))
        .unwrap();
    assert!(remaining.iter().all(|pending| pending.id != shard.id));
}

#[test]
fn cancelling_settles_a_claimed_custom_request_without_worker_cleanup() {
    let account = Account::open_custom();
    let (claim, _, shards) = account.prepare_profile();
    let id = &shards[0].id;
    account
        .write(|tx| {
            assert!(model_gateway::claim_gateway_dispatch(tx, id)?);
            Ok(())
        })
        .unwrap();

    let assert_settled = |conn: &Connection| -> DomainResult<()> {
        let state = model_gateway::load_gateway_request(conn, id)?
            .unwrap()
            .state;
        assert_eq!(state, OfficialRequestState::Uncertain);
        let raw: String = conn.query_row(
            "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
            [id.as_str()],
            |row| row.get(0),
        )?;
        let fact: LocalUsageFact = serde_json::from_str(&raw)?;
        assert_eq!(fact.outcome, AttemptOutcome::Uncertain);
        let mut usage = UsageTotals::default();
        usage.record_local_attempt(state, Some(&fact));
        assert_eq!(usage.pending_calls, 0);
        assert_eq!(usage.unknown_calls, 1);
        Ok(())
    };
    account
        .write(|tx| {
            assert_eq!(
                model_gateway::load_gateway_request(tx, id)?.unwrap().state,
                OfficialRequestState::AwaitingStatus
            );
            let now = Timestamp::now();
            assert_eq!(
                workshop::cancel(tx, OWNER, &claim.key, now)?["state"],
                "cancelled"
            );
            assert!(lease::claim(tx, OWNER, LANE, now, LEASE)?.is_none());
            assert_settled(tx)
        })
        .unwrap();
    account.read(assert_settled).unwrap();
}

struct InFlight {
    key: String,
    respond: oneshot::Sender<DomainResult<Value>>,
    committed: oneshot::Receiver<()>,
}

fn start_fan_out(
    account: Arc<Account>,
    claim: Claim,
    work: Arc<workshop::Work>,
    shards: Vec<ShardDispatch>,
) -> (
    JoinHandle<DomainResult<()>>,
    mpsc::UnboundedReceiver<InFlight>,
) {
    let (entered, calls) = mpsc::unbounded_channel();
    let runner = tokio::spawn(async move {
        run_fan_out(
            shards,
            |shard| {
                let (account, work, claim) = (account.clone(), work.clone(), claim.clone());
                let entered = entered.clone();
                async move {
                    account.write(|tx| start_shard(tx, OWNER, &claim, &shard, Timestamp::now()))?;
                    let custom = shard
                        .request
                        .is_some_and(|request| request.route.source == BillingSource::Custom);
                    if custom {
                        account.write(|tx| {
                            claim.verify(tx, OWNER, Timestamp::now())?;
                            assert!(model_gateway::claim_gateway_dispatch(tx, &shard.id)?);
                            Ok(())
                        })?;
                    }
                    let (respond, response) = oneshot::channel();
                    let (commit, committed) = oneshot::channel();
                    entered
                        .send(InFlight {
                            key: shard.key.clone(),
                            respond,
                            committed,
                        })
                        .unwrap();
                    let response = response.await.unwrap()?;
                    account.write(|tx| {
                        if custom {
                            model_gateway::record_custom_usage(
                                tx,
                                &shard.id,
                                &LocalUsageFact {
                                    request_id: shard.id.clone(),
                                    outcome: AttemptOutcome::Succeeded,
                                    usage: UsageObservation::from_openai(&response),
                                },
                            )?;
                            tx.execute(
                                "UPDATE local_gateway_request SET state='succeeded' WHERE request_id=?1",
                                [shard.id.as_str()],
                            )?;
                        }
                        record_shard_response(tx, OWNER, &claim, &work, &shard.key, Some(&response))
                    })?;
                    let _ = commit.send(());
                    Ok(())
                }
            },
            || account.read(|conn| claim.verify(conn, OWNER, Timestamp::now())),
            || account.write(|tx| claim.renew(tx, OWNER, Timestamp::now(), LEASE)),
            |ids| {
                account
                    .write(|tx| model_gateway::settle_aborted_custom_requests(tx, ids).map(|_| ()))
            },
        )
        .await?;
        account.write(|tx| finish_fan_out(tx, OWNER, &claim))
    });
    (runner, calls)
}

async fn initial_profile_calls(
    calls: &mut mpsc::UnboundedReceiver<InFlight>,
) -> HashMap<String, InFlight> {
    timeout(TEST_TIMEOUT, async {
        let mut in_flight = HashMap::new();
        for _ in 0..3 {
            let call = calls.recv().await.unwrap();
            assert!(in_flight.insert(call.key.clone(), call).is_none());
        }
        in_flight
    })
    .await
    .expect("three handlers must start before any response is released")
}

fn completion(key: &str) -> Value {
    let candidate = if key == "personality" {
        json!({"role_name_en":"Test","base_values":{},"event_deltas":[]})
    } else {
        json!({"candidates":[{"content":key}]})
    };
    json!({
        "choices":[{"message":{"content":candidate.to_string()}}],
        "usage":{"prompt_tokens":8,"completion_tokens":3,"total_tokens":11},
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn five_profile_shards_peak_at_three_and_commit_independently() {
    let account = Arc::new(Account::open());
    let (claim, work, shards) = account.prepare_profile();
    let (runner, mut calls) = start_fan_out(account.clone(), claim.clone(), work, shards);
    let mut in_flight = initial_profile_calls(&mut calls).await;
    let initial = account.view(&claim);
    assert_eq!(initial["phase"], "fan_out");
    assert_eq!(initial["progress"], json!({"completed":0,"total":5}));
    assert_eq!(
        initial["shards"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|shard| shard["state"] == "running")
            .count(),
        3
    );
    assert!(timeout(CANCELLATION_CHECK, calls.recv()).await.is_err());

    let first = in_flight.remove("world_setting").unwrap();
    first.respond.send(Ok(completion(&first.key))).unwrap();
    timeout(TEST_TIMEOUT, first.committed)
        .await
        .unwrap()
        .unwrap();
    let partial = account.view(&claim);
    assert_eq!(partial["state"], "running");
    assert_eq!(partial["progress"]["completed"], 1);
    assert_eq!(partial["shards"][2]["state"], "succeeded");

    let fourth = timeout(TEST_TIMEOUT, calls.recv()).await.unwrap().unwrap();
    assert!(timeout(CANCELLATION_CHECK, calls.recv()).await.is_err());
    fourth.respond.send(Ok(completion(&fourth.key))).unwrap();
    let fifth = timeout(TEST_TIMEOUT, calls.recv()).await.unwrap().unwrap();
    fifth.respond.send(Ok(completion(&fifth.key))).unwrap();
    for (_, call) in in_flight {
        call.respond.send(Ok(completion(&call.key))).unwrap();
    }
    timeout(TEST_TIMEOUT, runner)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let settled = account.view(&claim);
    assert_eq!(settled["state"], "succeeded");
    assert_eq!(settled["progress"]["completed"], 5);
    for key in [
        "background",
        "speech_pattern",
        "world_setting",
        "extra_rules",
    ] {
        assert_eq!(
            settled["result"]["data"]["candidates_by_field"][key],
            json!([key])
        );
    }
    assert_eq!(settled["result"]["data"]["role_name_en"], "Test");
    account
        .read(|conn| {
            assert_eq!(
                workshop::cached_sources(conn, OWNER, &claim.key)?,
                Some(vec![json!({"title":"来源"})])
            );
            Ok(())
        })
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_profile_aborts_in_flight_handlers_and_preserves_committed_shard() {
    let account = Arc::new(Account::open());
    let (claim, work, shards) = account.prepare_profile();
    let (runner, mut calls) = start_fan_out(account.clone(), claim.clone(), work, shards);
    let mut in_flight = initial_profile_calls(&mut calls).await;

    let first = in_flight.remove("background").unwrap();
    first.respond.send(Ok(completion(&first.key))).unwrap();
    timeout(TEST_TIMEOUT, first.committed)
        .await
        .unwrap()
        .unwrap();
    account
        .write(|tx| workshop::cancel(tx, OWNER, &claim.key, Timestamp::now()))
        .unwrap();
    let stopped = timeout(TEST_TIMEOUT, runner).await.unwrap().unwrap();
    assert!(matches!(stopped, Err(T2Error::LocalRoleConflict)));
    for (_, call) in in_flight {
        assert!(call.respond.send(Ok(completion(&call.key))).is_err());
    }
    let cancelled = account.view(&claim);
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(cancelled["progress"]["completed"], 1);
    assert_eq!(cancelled["shards"][0]["state"], "succeeded");
    assert!(cancelled["result"].is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_custom_batch_settles_all_requests_and_aborts_in_flight_handlers() {
    let account = Arc::new(Account::open_custom());
    let (claim, work, shards) = account.prepare_profile();
    let ids: Vec<_> = shards.iter().map(|shard| shard.id.clone()).collect();
    let (runner, mut calls) = start_fan_out(account.clone(), claim.clone(), work.clone(), shards);
    let in_flight = initial_profile_calls(&mut calls).await;

    account
        .write(|tx| {
            for (index, id) in ids.iter().enumerate() {
                assert_eq!(
                    model_gateway::load_gateway_request(tx, id)?.unwrap().state,
                    if index < 3 {
                        OfficialRequestState::AwaitingStatus
                    } else {
                        OfficialRequestState::Ready
                    }
                );
            }
            assert_eq!(
                workshop::cancel(tx, OWNER, &claim.key, Timestamp::now())?["state"],
                "cancelled"
            );
            for (index, id) in ids.iter().enumerate() {
                assert_eq!(
                    model_gateway::load_gateway_request(tx, id)?.unwrap().state,
                    if index < 3 {
                        OfficialRequestState::Uncertain
                    } else {
                        OfficialRequestState::Ready
                    }
                );
                let raw: Option<String> = tx.query_row(
                    "SELECT (SELECT fact FROM local_gateway_usage WHERE request_id=?1)",
                    [id.as_str()],
                    |row| row.get(0),
                )?;
                if index < 3 {
                    let fact: LocalUsageFact = serde_json::from_str(&raw.unwrap())?;
                    assert_eq!(fact.outcome, AttemptOutcome::Uncertain);
                } else {
                    assert!(raw.is_none());
                }
            }
            Ok(())
        })
        .unwrap();

    let stopped = timeout(TEST_TIMEOUT, runner).await.unwrap().unwrap();
    assert!(matches!(stopped, Err(T2Error::LocalRoleConflict)));
    assert!(matches!(
        account.write(|tx| {
            record_shard_response(
                tx,
                OWNER,
                &claim,
                &work,
                "background",
                Some(&completion("background")),
            )
        }),
        Err(T2Error::LocalRoleConflict)
    ));
    for call in in_flight.into_values() {
        assert!(call.respond.send(Ok(completion(&call.key))).is_err());
    }
    assert_eq!(account.view(&claim)["progress"]["completed"], 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_shard_storage_error_preserves_in_flight_siblings() {
    const FAILED_WRITE: &str = "could not begin local write";
    let account = Arc::new(Account::open_custom());
    let (claim, work, shards) = account.prepare_profile();
    let ids: HashMap<_, _> = shards
        .iter()
        .map(|shard| (shard.key.clone(), shard.id.clone()))
        .collect();
    let (mut runner, mut calls) =
        start_fan_out(account.clone(), claim.clone(), work.clone(), shards);
    let mut in_flight = initial_profile_calls(&mut calls).await;
    let failed = in_flight.remove("background").unwrap();
    failed
        .respond
        .send(Err(T2Error::LocalStorage(FAILED_WRITE)))
        .unwrap();
    assert!(timeout(TEST_TIMEOUT, failed.committed)
        .await
        .unwrap()
        .is_err());
    assert!(timeout(CANCELLATION_CHECK * 2, &mut runner).await.is_err());

    for call in in_flight.into_values() {
        call.respond.send(Ok(completion(&call.key))).unwrap();
        timeout(TEST_TIMEOUT, call.committed)
            .await
            .unwrap()
            .unwrap();
    }
    let stopped = timeout(TEST_TIMEOUT, runner).await.unwrap().unwrap();
    assert!(matches!(stopped, Err(T2Error::LocalStorage(FAILED_WRITE))));
    assert_eq!(account.view(&claim)["progress"]["completed"], 2);

    account
        .read(|conn| {
            let saved = workshop::read_work(conn, OWNER, &claim.key)?;
            for shard in &saved.shards {
                let id = &ids[&shard.key];
                let request = model_gateway::load_gateway_request(conn, id)?.unwrap();
                let raw: Option<String> = conn.query_row(
                    "SELECT (SELECT fact FROM local_gateway_usage WHERE request_id=?1)",
                    [id.as_str()],
                    |row| row.get(0),
                )?;
                if shard.key == "background" {
                    assert_eq!(shard.state, ShardState::Running);
                    assert!(shard.error_code.is_none());
                    assert!(saved.outputs[&shard.key].is_null());
                    assert_eq!(request.state, OfficialRequestState::AwaitingStatus);
                    assert!(raw.is_none());
                } else if ["extra_rules", "personality"].contains(&shard.key.as_str()) {
                    assert_eq!(shard.state, ShardState::Pending);
                    assert_eq!(request.state, OfficialRequestState::Ready);
                    assert!(raw.is_none());
                } else {
                    assert_eq!(shard.state, ShardState::Succeeded);
                    let expected = generation::parse_shard_response(
                        work.kind, &shard.key, &work.request, &completion(&shard.key),
                    ).unwrap();
                    assert_eq!(saved.outputs[&shard.key], expected);
                    assert_eq!(request.state, OfficialRequestState::Succeeded);
                    let fact: LocalUsageFact = serde_json::from_str(&raw.unwrap())?;
                    assert_eq!(fact.outcome, AttemptOutcome::Succeeded);
                    assert_eq!(fact.usage.total_tokens(), Some(11));
                }
            }
            Ok(())
        })
        .unwrap();

    account
        .write(|tx| {
            let now = Timestamp::now() + LEASE + RETRY_DELAY;
            let next = lease::claim(tx, OWNER, LANE, now, LEASE)?.unwrap();
            workshop::open_claim(tx, OWNER, &next, now, LEASE)?;
            let pending = prepare_shards(tx, OWNER, &next)?;
            assert_eq!(pending.len(), 3);
            assert_eq!(pending[0].id, ids["background"]);
            Ok(())
        })
        .unwrap();
}

#[test]
fn unfinished_shard_requeues_with_same_request_and_keeps_completed_siblings() {
    let account = Account::open();
    let (claim, work, shards) = account.prepare_profile();
    let retry = &shards[0];
    let started = account
        .write(|tx| start_shard(tx, OWNER, &claim, retry, Timestamp::now()))
        .unwrap();
    assert!(retry.started_at_ms.is_none());
    for shard in &shards[1..] {
        account
            .write(|tx| {
                record_shard_response(
                    tx,
                    OWNER,
                    &claim,
                    &work,
                    &shard.key,
                    Some(&completion(&shard.key)),
                )
            })
            .unwrap();
    }
    account
        .write(|tx| finish_fan_out(tx, OWNER, &claim))
        .unwrap();
    let partial = account.view(&claim);
    assert_eq!(partial["progress"]["completed"], 4);
    assert_eq!(partial["shards"][0]["state"], "running");
    assert!(partial["shards"][0]["error_code"].is_null());

    let (next, pending) = account
        .write(|tx| {
            let now = Timestamp::now();
            assert!(lease::claim(tx, OWNER, LANE, now, LEASE)?.is_none());
            let due = now + RETRY_DELAY;
            let next = lease::claim(tx, OWNER, LANE, due, LEASE)?.unwrap();
            workshop::open_claim(tx, OWNER, &next, due, LEASE)?;
            let pending = prepare_shards(tx, OWNER, &next)?;
            Ok((next, pending))
        })
        .unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, retry.id);
    assert_eq!(pending[0].started_at_ms, Some(started));
    assert_eq!(pending[0].request, retry.request);
    account
        .write(|tx| record_shard_response(tx, OWNER, &next, &work, &retry.key, None))
        .unwrap();
    account
        .write(|tx| finish_fan_out(tx, OWNER, &next))
        .unwrap();
    let settled = account.view(&next);
    assert_eq!(settled["state"], "succeeded");
    assert_eq!(settled["progress"]["completed"], 5);
    assert_eq!(settled["shards"][0]["error_code"], "WS-3005");
    assert_eq!(
        settled["result"]["data"]["candidates_by_field"]["world_setting"],
        json!(["world_setting"])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_503s_keep_their_receipts_recoverable_while_three_slow_siblings_finish() {
    let account = Arc::new(Account::open());
    let (claim, work, shards) = account.prepare_profile();
    let affected: Vec<_> = shards
        .iter()
        .take(2)
        .map(|shard| shard.id.clone())
        .collect();
    let running = Arc::new(tokio::sync::Barrier::new(4));
    let mut work_task = tokio::spawn({
        let (account, claim, work, running) = (
            account.clone(),
            claim.clone(),
            work.clone(),
            running.clone(),
        );
        async move {
            run_fan_out(
                shards,
                |shard| {
                    let (account, claim, work, running) = (
                        account.clone(),
                        claim.clone(),
                        work.clone(),
                        running.clone(),
                    );
                    async move {
                        let started = account.write(|tx| {
                            let start = start_shard(tx, OWNER, &claim, &shard, Timestamp::now())?;
                            assert!(model_gateway::claim_gateway_dispatch(tx, &shard.id)?);
                            Ok(start)
                        })?;
                        let outcome = if ["background", "speech_pattern"]
                            .contains(&shard.key.as_str())
                        {
                            // The backend parser separately verifies that HTTP 503 maps to this error.
                            Err(t2_core::providers::gateway::ProviderError::DeliveryUnknown.into())
                        } else {
                            running.wait().await;
                            Ok(OfficialOutcome::Succeeded(completion(&shard.key)))
                        };
                        account.write(|tx| {
                            apply_official_shard(
                                tx,
                                OWNER,
                                &claim,
                                &work,
                                &shard,
                                started,
                                Timestamp::now(),
                                outcome,
                            )
                        })
                    }
                },
                || account.read(|db| claim.verify(db, OWNER, Timestamp::now())),
                || account.write(|tx| claim.renew(tx, OWNER, Timestamp::now(), LEASE)),
                |_| Ok(()),
            )
            .await?;
            account.write(|tx| finish_fan_out(tx, OWNER, &claim))
        }
    });
    timeout(TEST_TIMEOUT, running.wait()).await.unwrap();
    timeout(TEST_TIMEOUT, &mut work_task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let view = account.view(&claim);
    assert_eq!(view["progress"]["completed"], 3);
    for id in affected {
        assert_eq!(
            account
                .read(|db| model_gateway::load_gateway_request(db, &id))
                .unwrap()
                .unwrap()
                .state,
            OfficialRequestState::AwaitingStatus
        );
    }

    let due = Timestamp::now() + RETRY_DELAY;
    let next = account
        .write(|tx| lease::claim(tx, OWNER, LANE, due, LEASE))
        .unwrap()
        .unwrap();
    let pending = account
        .write(|tx| prepare_shards(tx, OWNER, &next))
        .unwrap();
    assert_eq!(pending.len(), 2);
    account
        .write(|tx| {
            for (shard, outcome) in pending
                .iter()
                .zip([OfficialOutcome::NotFound, OfficialOutcome::Uncertain])
            {
                apply_official_shard(
                    tx,
                    OWNER,
                    &next,
                    &work,
                    shard,
                    shard.started_at_ms.unwrap(),
                    due,
                    Ok(outcome),
                )?;
            }
            Ok(())
        })
        .unwrap();
    let view = account.view(&next);
    assert_eq!(view["progress"]["completed"], 4);
    assert_eq!(view["shards"][0]["state"], "running");
    assert_eq!(view["shards"][1]["error_code"], "WS-3010");
    let recovering = &pending[0];
    account
        .write(|tx| {
            apply_official_shard(
                tx,
                OWNER,
                &next,
                &work,
                recovering,
                recovering.started_at_ms.unwrap(),
                due,
                Ok(OfficialOutcome::Succeeded(completion(&recovering.key))),
            )?;
            finish_fan_out(tx, OWNER, &next)
        })
        .unwrap();
    let final_view = account.view(&next);
    assert_eq!(final_view["progress"]["completed"], 5);
    assert_eq!(final_view["state"], "succeeded");
}

#[test]
fn first_shard_dispatch_clock_excludes_search_and_waiting_for_a_slot() {
    let account = Account::open();
    let (claim, _, pending) = account.prepare_profile();
    let queued_at = Timestamp::now();
    let first = &pending[0];
    let queued = &pending[3];
    let delayed = queued_at + SignedDuration::from_secs(290);
    account
        .write(|tx| {
            workshop::record_shard(
                tx,
                OWNER,
                &claim,
                &first.key,
                ShardUpdate::Running { phase: "search" },
                queued_at,
                LEASE,
            )?;
            let stored = workshop::read_work(tx, OWNER, &claim.key)?;
            assert!(stored
                .shards
                .iter()
                .all(|shard| shard.started_at_ms.is_none()));
            for elapsed in [40, 80, 120, 160, 200, 240, 280] {
                claim.renew(
                    tx,
                    OWNER,
                    queued_at + SignedDuration::from_secs(elapsed),
                    LEASE,
                )?;
            }
            assert_eq!(
                start_shard(tx, OWNER, &claim, queued, delayed)?,
                delayed.as_millisecond()
            );
            let restored = prepare_shards(tx, OWNER, &claim)?;
            assert_eq!(restored[3].started_at_ms, Some(delayed.as_millisecond()));
            assert_eq!(restored[0].started_at_ms, None);
            Ok(())
        })
        .unwrap();
}

#[tokio::test(start_paused = true)]
async fn native_workshop_renews_a_live_claim_past_its_original_expiry() {
    let account = Account::open();
    let (claim, _, mut shards) = account.prepare_profile();
    shards.truncate(1);
    let started = Instant::now();
    let at = Timestamp::now();
    let now = || at + SignedDuration::try_from(started.elapsed()).unwrap();
    let original_ttl = Duration::try_from(LEASE).unwrap();
    let renewals = std::cell::Cell::new(0);

    let (dispatched, competitor) = tokio::join!(
        run_fan_out(
            shards,
            |_| async move {
                tokio::time::sleep(original_ttl + Duration::from_secs(2)).await;
                Ok(())
            },
            || account.read(|db| claim.verify(db, OWNER, now())),
            || {
                account.write(|tx| claim.renew(tx, OWNER, now(), LEASE))?;
                renewals.set(renewals.get() + 1);
                Ok(())
            },
            |_| Ok(()),
        ),
        async {
            tokio::time::sleep(original_ttl + Duration::from_secs(1)).await;
            account.write(|tx| lease::claim(tx, OWNER, LANE, now(), LEASE))
        },
    );

    assert!(
        competitor.unwrap().is_none(),
        "the lease still belongs to the running worker"
    );
    dispatched.unwrap();
    assert!(renewals.get() > 0);
    account
        .write(|tx| claim.complete(tx, OWNER, now(), |_| Ok(())))
        .unwrap();
    assert!(account
        .write(|tx| lease::claim(tx, OWNER, LANE, now() + LEASE, LEASE))
        .unwrap()
        .is_none());
}
