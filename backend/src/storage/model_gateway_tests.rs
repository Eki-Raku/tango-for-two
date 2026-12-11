use super::*;
use crate::domain::billing::UsageObservation;

fn schema() -> Connection {
    let conn = crate::storage::test_db();
    conn
}

#[tokio::test]
async fn unauthorized_official_dispatch_refreshes_once_and_only_looks_up_the_receipt() {
    let operations = std::cell::RefCell::new(Vec::new());
    let result = with_official_session(
        "original".into(),
        |token, lookup_only| {
            operations.borrow_mut().push((token, lookup_only));
            std::future::ready(if lookup_only {
                Ok(OfficialOutcome::NotFound)
            } else {
                Err(ProviderError::Http(401).into())
            })
        },
        async { Some("refreshed".into()) },
    )
    .await;
    assert!(matches!(result, Ok(OfficialOutcome::NotFound)));
    assert_eq!(
        operations.into_inner(),
        [("original".into(), false), ("refreshed".into(), true)]
    );

    let ambiguous = with_official_session(
        "original".into(),
        |_, lookup_only| {
            assert!(!lookup_only);
            std::future::ready(Err(ProviderError::DeliveryUnknown.into()))
        },
        async { panic!("an ambiguous dispatch must not reauthenticate and resend") },
    )
    .await;
    assert!(matches!(
        ambiguous,
        Err(GatewayDispatchError::Provider(
            ProviderError::DeliveryUnknown
        ))
    ));
}

#[test]
fn inherited_and_overridden_models_reach_the_provider_body() {
    use crate::personal_settings::{write_routes, PersonalSecretStore};
    use serde_json::json;

    struct FixtureStore;

    impl PersonalSecretStore for FixtureStore {
        fn has(&self, reference: &str) -> DomainResult<bool> {
            Ok(reference == "fixture-reference")
        }

        fn put(&self, _: &str, _: &str) -> DomainResult<()> {
            unreachable!()
        }

        fn delete(&self, _: &str) -> DomainResult<()> {
            unreachable!()
        }
    }

    let db = schema();
    db.execute(
        "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
         VALUES (1,'fixture','https://example.invalid',1,'fixture-reference')",
        [],
    )
    .unwrap();
    let custom = |purpose: &str, model: &str, thinking: bool| {
        json!({
            "purpose":purpose,"source":"custom","connection_id":1,"model_name":model,"thinking":thinking
        })
    };
    let save = |routes| {
        write_routes(
            &db,
            |reference| FixtureStore.has(reference),
            serde_json::from_value(json!({"routes":routes})).unwrap(),
        )
        .unwrap();
    };
    let provider_request = |route: &ModelRouteSnapshot, anthropic| {
        let payload = json!({"model":"ignored-caller-default","max_tokens":1400,
            "messages":[{"role":"user","content":"Hello"}]});
        custom_request_body(payload.as_object().unwrap().clone(), route, anthropic)
    };

    save(vec![custom("chat", "fixture-parent", true)]);
    let inherited = resolve_model_route(&db, "diary").unwrap();
    let inherited_body = provider_request(&inherited, false);
    assert_eq!(inherited_body["model"], "fixture-parent");
    assert_eq!(inherited_body["reasoning_effort"], "medium");
    assert_eq!(inherited_body["max_completion_tokens"], 1400);

    save(vec![
        custom("chat", "fixture-parent", true),
        custom("diary", "fixture-child", false),
    ]);
    let overridden = resolve_model_route(&db, "diary").unwrap();
    assert!(verify_model_route(&db, &inherited).is_err());
    assert_eq!(
        provider_request(&overridden, false)["model"],
        "fixture-child"
    );
    assert!(provider_request(&overridden, false)
        .get("reasoning_effort")
        .is_none());
    let sibling = resolve_model_route(&db, "schedule").unwrap();

    save(vec![
        custom("chat", "updated-parent", true),
        custom("diary", "fixture-child", false),
    ]);
    assert!(verify_model_route(&db, &overridden).is_ok());
    assert!(verify_model_route(&db, &sibling).is_err());

    save(vec![
        custom("chat", "updated-parent", true),
        json!({"purpose":"diary","source":"inherit"}),
    ]);
    assert!(verify_model_route(&db, &overridden).is_err());
    let inherited = resolve_model_route(&db, "diary").unwrap();
    let anthropic = provider_request(&inherited, true);
    assert_eq!(anthropic["model"], "updated-parent");
    assert_eq!(anthropic["thinking"]["type"], "adaptive");
    assert_eq!(anthropic["output_config"]["effort"], "medium");
    let intent = resolve_model_route(&db, "intent").unwrap();
    assert_eq!(intent.source, BillingSource::Platform);
    save(vec![
        custom("chat", "updated-parent", true),
        custom("intent", "intent-model", false),
    ]);
    let intent = resolve_model_route(&db, "intent").unwrap();
    assert_eq!(intent.purpose, "intent");
    assert_eq!(provider_request(&intent, false)["model"], "intent-model");
    for purpose in crate::personal_settings::READONLY_PURPOSES {
        assert!(resolve_model_route(&db, purpose).is_err());
        let result = write_routes(
            &db,
            |_| Ok(false),
            serde_json::from_value(json!({"routes":[{"purpose":purpose,"source":"platform"}]}))
                .unwrap(),
        );
        assert!(matches!(result, Err(T2Error::Validation(message)) if message.contains("只读")));
        assert_eq!(resolve_model_route(&db, "intent").unwrap(), intent);
    }
}

#[test]
fn lost_official_response_reopens_as_lookup_with_same_id() {
    let mut conn = schema();
    let tx = conn.transaction().unwrap();
    let id = RequestId::default();
    let route = prepare_gateway_request(&tx, &id, "chat")
        .unwrap()
        .unwrap()
        .route;
    let absent = RequestId::default();
    assert!(prepare_gateway_request(&tx, &absent, "embedding")
        .unwrap()
        .is_none());
    assert!(load_gateway_request(&tx, &absent).unwrap().is_none());
    assert!(claim_gateway_dispatch(&tx, &id).unwrap());
    tx.commit().unwrap();

    let tx = conn.transaction().unwrap();
    let original = prepare_gateway_request(&tx, &id, "intent")
        .unwrap()
        .unwrap();
    assert_eq!(original.route, route);
    assert_eq!(original.state, OfficialRequestState::AwaitingStatus);
    assert!(!claim_gateway_dispatch(&tx, &id).unwrap());
    assert_eq!(
        observe_official_status(&tx, &id, OfficialStatus::NotFound).unwrap(),
        OfficialRequestState::AwaitingStatus
    );
    assert_eq!(
        observe_official_status(&tx, &id, OfficialStatus::Succeeded).unwrap(),
        OfficialRequestState::Succeeded
    );
    assert_eq!(
        observe_official_status(&tx, &id, OfficialStatus::Pending).unwrap(),
        OfficialRequestState::Succeeded
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn official_dispatch_preserves_registered_purposes() {
    use crate::{AccountScope, AccountStatus};

    let path = std::env::temp_dir().join(format!("t2-official-purpose-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "fixture").unwrap();
    let db = AccountDb::open(&path, scope.clone()).unwrap();
    let gate = AccountGate::default();
    let stamp = SessionStamp::new(scope, 1);
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    for purpose in [
        "vision", "workshop", "calendar", "schedule", "life", "diary", "contact", "memory",
        "deep_recall", "intent", "chat", "image",
    ] {
        let id = RequestId::new();
        db.write(&gate, &stamp, |tx| {
            assert_eq!(
                prepare_gateway_request(tx, &id, purpose)?
                    .unwrap()
                    .route
                    .purpose,
                purpose
            );
            Ok(())
        })
        .unwrap();
        let result = dispatch_official_with(
            &db,
            &gate,
            &stamp,
            &id,
            true,
            |_| Ok(()),
            |sent| async move {
                assert_eq!(sent.as_deref(), Some(purpose));
                Ok(OfficialOutcome::Succeeded(serde_json::json!({})))
            },
        )
        .await;
        assert!(
            matches!(result, Ok(OfficialOutcome::Succeeded(_))),
            "{purpose} did not produce a successful outcome"
        );
    }

    let custom = RequestId::new();
    db.write(&gate, &stamp, |tx| {
        tx.execute_batch(
            "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
             VALUES (1,'synthetic','https://example.invalid',1,'local-reference');
             INSERT INTO local_model_route VALUES ('chat','custom',1,'synthetic',0,1);",
        )?;
        let held = prepare_gateway_request(tx, &custom, "chat")?.unwrap();
        assert_eq!(held.route.source, BillingSource::Custom);
        Ok(())
    })
    .unwrap();
    let result = dispatch_official_with(
        &db,
        &gate,
        &stamp,
        &custom,
        true,
        |_| Ok(()),
        |_| async { panic!("a personal model request must never reach the official gateway") },
    )
    .await;
    assert!(matches!(result, Err(GatewayDispatchError::Storage(_))));

    drop(db);
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn official_outcomes_use_the_committed_state_and_preserve_budget_reason() {
    let mut db = schema();
    let tx = db.transaction().unwrap();
    for (status, outcome) in [
        (OfficialStatus::Failed, OfficialOutcome::BudgetPaused),
        (OfficialStatus::Uncertain, OfficialOutcome::Uncertain),
    ] {
        let id = RequestId::new();
        prepare_gateway_request(&tx, &id, "life").unwrap().unwrap();
        assert!(claim_gateway_dispatch(&tx, &id).unwrap());
        assert!(official_dispatch_started_at(&tx, &id).unwrap().is_some());
        merge_official_outcome(&tx, &id, status, outcome, false).unwrap();
        let stale = merge_official_outcome(
            &tx,
            &id,
            OfficialStatus::Pending,
            OfficialOutcome::Pending,
            false,
        )
        .unwrap();
        let request = stored_request(&tx, &id).unwrap().unwrap();
        assert_eq!(request.state.next_action(), OfficialAction::None);
        assert!(!claim_gateway_dispatch(&tx, &id).unwrap());
        assert!(match status {
            OfficialStatus::Failed =>
                request.budget_paused && matches!(stale, OfficialOutcome::BudgetPaused),
            _ => matches!(stale, OfficialOutcome::Uncertain),
        });
    }
}

#[test]
fn a_committed_official_failure_retains_its_detail_and_yields_to_budget_pause() {
    let mut db = schema();
    let tx = db.transaction().unwrap();
    let id = RequestId::new();
    prepare_gateway_request(&tx, &id, "workshop")
        .unwrap()
        .unwrap();
    assert!(claim_gateway_dispatch(&tx, &id).unwrap());
    let detail = OfficialFailureDetail {
        stage: Some("provider_model_not_found".into()),
        provider_error_code: Some("model_not_found".into()),
        ..OfficialFailureDetail::default()
    };
    let merge = |status, outcome| merge_official_outcome(&tx, &id, status, outcome, false).unwrap();
    for (status, outcome) in [
        (
            OfficialStatus::Failed,
            OfficialOutcome::Failed(Some(detail.clone())),
        ),
        (OfficialStatus::Failed, OfficialOutcome::Failed(None)),
        (OfficialStatus::Pending, OfficialOutcome::Pending),
    ] {
        assert!(
            matches!(merge(status, outcome), OfficialOutcome::Failed(Some(saved)) if saved == detail)
        );
    }
    let saved = stored_request(&tx, &id).unwrap().unwrap();
    assert!(
        matches!(saved.failed_outcome(), OfficialOutcome::Failed(Some(saved)) if saved == detail)
    );
    assert!(matches!(
        merge(OfficialStatus::Failed, OfficialOutcome::BudgetPaused),
        OfficialOutcome::BudgetPaused
    ));
    assert!(matches!(
        merge(
            OfficialStatus::Failed,
            OfficialOutcome::Failed(Some(detail))
        ),
        OfficialOutcome::BudgetPaused
    ));
}

#[test]
fn retained_success_can_be_recovered_and_expiry_is_absorbing() {
    let mut db = schema();
    let tx = db.transaction().unwrap();
    let id = RequestId::new();
    prepare_gateway_request(&tx, &id, "chat").unwrap().unwrap();
    assert!(claim_gateway_dispatch(&tx, &id).unwrap());
    let result = serde_json::json!({"choices":[]});
    let success = || OfficialOutcome::Succeeded(result.clone());
    merge_official_outcome(&tx, &id, OfficialStatus::Succeeded, success(), false).unwrap();
    assert!(matches!(
        merge_official_outcome(&tx, &id, OfficialStatus::Succeeded, success(), true).unwrap(),
        OfficialOutcome::Succeeded(value) if value == result
    ));
    assert!(matches!(
        merge_official_outcome(
            &tx,
            &id,
            OfficialStatus::Uncertain,
            OfficialOutcome::Uncertain,
            true
        )
        .unwrap(),
        OfficialOutcome::Uncertain
    ));
    assert!(matches!(
        merge_official_outcome(&tx, &id, OfficialStatus::Succeeded, success(), true).unwrap(),
        OfficialOutcome::Uncertain
    ));
}

#[test]
fn fallback_claim_rechecks_authorization_and_custom_fact_backfills_once() {
    let mut conn = schema();
    conn.execute_batch(
        "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
           VALUES (1,'synthetic','https://example.invalid',1,'local-reference');
         INSERT INTO local_model_route VALUES ('chat','custom',1,'synthetic',0,1);",
    )
    .unwrap();
    let tx = conn.transaction().unwrap();
    let route = resolve_model_route(&tx, "chat").unwrap();
    let id = RequestId::default();
    register_gateway_request(&tx, &id, &route).unwrap();
    assert!(claim_gateway_dispatch(&tx, &id).unwrap());
    let mut fact = LocalUsageFact {
        request_id: id.clone(),
        outcome: AttemptOutcome::Failed,
        usage: UsageObservation::Unknown,
    };
    record_custom_usage(&tx, &id, &fact).unwrap();
    fact.usage = UsageObservation::from_counts(Some(2), Some(3), None);
    record_custom_usage(&tx, &id, &fact).unwrap();
    fact.usage = UsageObservation::from_counts(Some(2), Some(4), None);
    assert!(record_custom_usage(&tx, &id, &fact).is_err());
    assert!(register_platform_fallback(&tx, &id, FallbackFailure::Ineligible).is_err());

    let child = register_platform_fallback(&tx, &id, FallbackFailure::Network).unwrap();
    assert_eq!(child, id.platform_fallback());
    assert_eq!(
        register_platform_fallback(&tx, &id, FallbackFailure::Network).unwrap(),
        child
    );
    tx.execute_batch("UPDATE local_model_route SET fallback_to_platform=0; UPDATE local_model_route SET fallback_to_platform=1;").unwrap();
    assert!(claim_gateway_dispatch(&tx, &child).is_err());
    assert!(!claim_gateway_dispatch(&tx, &id).unwrap());
}

#[test]
fn custom_response_settles_usage_and_workshop_candidate_together() {
    use crate::{runtime::lease, workshop, AccountScope, AccountStatus};
    use jiff::{SignedDuration, Timestamp};
    use serde_json::json;

    for (apply_error, expected_state, expected_usage) in [
        (None, OfficialRequestState::Succeeded, true),
        (
            Some(T2Error::LocalStorage("simulated candidate write failure")),
            OfficialRequestState::AwaitingStatus,
            false,
        ),
        (
            Some(T2Error::LocalRoleConflict),
            OfficialRequestState::Succeeded,
            true,
        ),
    ] {
        let path = std::env::temp_dir().join(format!("t2-byok-workshop-{}", uuid::Uuid::new_v4()));
        let owner = "fixture";
        let scope = AccountScope::new("https://example.invalid", owner).unwrap();
        let gate = AccountGate::default();
        let stamp = SessionStamp::new(scope.clone(), 1);
        gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
        let db = AccountDb::open(&path, scope.clone()).unwrap();
        let now = Timestamp::now();
        let ttl = SignedDuration::from_secs(60);
        let (claim, id) = db.write(&gate, &stamp, |tx| {
            tx.execute_batch(
                "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
                 VALUES (1,'fixture','https://example.invalid',1,'fixture-reference');
                 INSERT INTO local_model_route VALUES ('chat','custom',1,'fixture',0,0);",
            )?;
            workshop::create(tx, owner, workshop::Kind::Profile,
                &json!({"name":"测试角色","source_work":"测试作品","regenerate_field":"background"}), now)?;
            let claim = lease::claim(tx, owner, workshop::LANE, now, ttl)?.unwrap();
            workshop::open_claim(tx, owner, &claim, now, ttl)?;
            let id = workshop::shard_request_id(&claim.key, "background")?;
            register_gateway_request(tx, &id, &resolve_model_route(tx, "chat")?)?;
            assert!(claim_gateway_dispatch(tx, &id)?);
            Ok((claim, id))
        }).unwrap();
        let fact = LocalUsageFact {
            request_id: id.clone(),
            outcome: AttemptOutcome::Succeeded,
            usage: UsageObservation::from_counts(Some(2), Some(3), None),
        };
        let candidate = json!([{"content":"已生成背景","summary":"合成摘要"}]);
        let expect_candidate = apply_error.is_none();
        let result = settle_custom_response(&db, &gate, &stamp, &fact, |tx| {
            workshop::record_shard(
                tx,
                owner,
                &claim,
                "background",
                workshop::ShardUpdate::Succeeded(&candidate),
                now,
                ttl,
            )?;
            apply_error.map_or(Ok(()), Err)
        });
        match (expect_candidate, expected_usage, result) {
            (true, true, Ok(())) => {}
            (false, true, Err(T2Error::LocalRoleConflict)) => {}
            (false, false, Err(T2Error::LocalStorage("simulated candidate write failure"))) => {}
            (_, _, result) => panic!("unexpected settlement result: {result:?}"),
        }
        drop(db);

        let reopened = AccountDb::open(&path, scope).unwrap();
        reopened
            .read(&gate, &stamp, |conn| {
                assert_eq!(
                    load_gateway_request(conn, &id)?.unwrap().state,
                    expected_state
                );
                let stored: Option<String> = conn
                    .query_row(
                        "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
                        [id.as_str()],
                        |row| row.get(0),
                    )
                    .optional()?;
                assert_eq!(
                    stored.map(|value| serde_json::from_str::<LocalUsageFact>(&value).unwrap()),
                    expected_usage.then_some(fact),
                );
                let work = workshop::read_work(conn, owner, &claim.key)?;
                assert_eq!(
                    work.outputs.get("background"),
                    expect_candidate.then_some(&candidate)
                );
                assert_eq!(
                    work.shards[0].state == workshop::ShardState::Succeeded,
                    expect_candidate
                );
                Ok(())
            })
            .unwrap();
        drop(reopened);
        std::fs::remove_dir_all(path).unwrap();
    }
}

#[tokio::test]
async fn custom_dispatch_records_not_sent_once_without_charging_credits() {
    use crate::{AccountScope, AccountStatus};
    let path = std::env::temp_dir().join(format!("t2-byok-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "fixture").unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = AccountDb::open(&path, scope).unwrap();
    let id = RequestId::new();
    db.write(&gate, &stamp, |tx| {
        tx.execute_batch(
            "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
          VALUES (1,'fixture','https://example.invalid',1,'fixture-reference');
          INSERT INTO local_model_route VALUES ('chat','custom',1,'fixture',0,0);",
        )?;
        register_gateway_request(tx, &id, &resolve_model_route(tx, "chat")?)?;
        Ok(())
    })
    .unwrap();
    let result = dispatch_custom_chat(
        &db,
        &gate,
        &stamp,
        &id,
        &serde_json::json!({}),
        |connection, reference| {
            assert_eq!((connection, reference), (1, "fixture-reference"));
            Ok(Some("synthetic\ninvalid".into()))
        },
    )
    .await;
    assert!(matches!(
        result,
        Err(GatewayDispatchError::Provider(
            ProviderError::InvalidRequest
        ))
    ));
    db.read(&gate, &stamp, |conn| {
        let json: String = conn.query_row(
            "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
            [id.as_str()],
            |r| r.get(0),
        )?;
        let fact: LocalUsageFact = serde_json::from_str(&json).unwrap();
        assert_eq!(fact.outcome, AttemptOutcome::NotSent);
        assert_eq!(fact.usage, UsageObservation::Unknown);
        assert_eq!(
            fact.platform_credits(),
            crate::domain::billing::Credits::ZERO
        );
        Ok(())
    })
    .unwrap();
    drop(db);
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn converts_openai_payload_and_anthropic_response_cleanly() {
    let openai = serde_json::json!({
        "model": "ignored",
        "max_tokens": 512,
        "temperature": 0.7,
        "messages": [
            { "role": "system", "content": "角色名：星野" },
            { "role": "system", "content": [{ "type": "text", "text": "保持自然" }] },
            { "role": "user", "content": "你好" },
            { "role": "user", "content": [
                { "type": "text", "text": "看这张图" },
                { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,AAAA" } }
            ]},
            { "role": "assistant", "content": "收到" }
        ]
    });
    let anthropic = openai_to_anthropic_body("claude-3-7-sonnet", &openai);
    assert_eq!(anthropic["model"], "claude-3-7-sonnet");
    assert_eq!(anthropic["max_tokens"], 512);
    assert_eq!(anthropic["system"], "角色名：星野\n\n保持自然");
    let msgs = anthropic["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[0]["role"], "user");
    let blocks = msgs[0]["content"].as_array().unwrap();
    assert_eq!(blocks.len(), 3);
    assert_eq!(
        blocks[0],
        serde_json::json!({"type": "text", "text": "你好"})
    );
    assert_eq!(blocks[2]["source"]["media_type"], "image/jpeg");
    assert_eq!(blocks[2]["source"]["data"], "AAAA");

    let resp = serde_json::json!({
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "content": [
            { "type": "thinking", "thinking": "internal" },
            { "type": "text", "text": "你好呀" },
            { "type": "text", "text": "！" }
        ],
        "usage": { "input_tokens": 12, "output_tokens": 5 }
    });
    let normalized = anthropic_to_openai_response(&resp);
    assert_eq!(normalized["choices"][0]["message"]["content"], "你好呀！");
    assert_eq!(
        UsageObservation::from_anthropic(&normalized),
        UsageObservation::from_counts(Some(12), Some(5), None)
    );
}

#[tokio::test]
async fn custom_image_route_with_anthropic_protocol_fails_without_sending() {
    use crate::{AccountScope, AccountStatus};
    let path = std::env::temp_dir().join(format!("t2-anthropic-img-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "fixture").unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = AccountDb::open(&path, scope).unwrap();
    let id = RequestId::new();
    db.write(&gate, &stamp, |tx| {
        tx.execute_batch(
            "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref,protocol)
             VALUES (1,'anthropic','https://example.invalid',1,'ref-1','anthropic');
             INSERT INTO local_model_route VALUES ('image','custom',1,'claude-3-7',0,0);",
        )?;
        register_gateway_request(tx, &id, &resolve_model_route(tx, "image")?)?;
        Ok(())
    })
    .unwrap();
    let result = dispatch_custom_chat(
        &db,
        &gate,
        &stamp,
        &id,
        &serde_json::json!({"prompt": "a cat"}),
        |_, _| Ok(Some("sk-ant-fixture".into())),
    )
    .await;
    assert!(matches!(
        result,
        Err(GatewayDispatchError::Storage(T2Error::Validation(_)))
    ));
    db.read(&gate, &stamp, |conn| {
        assert_eq!(
            load_gateway_request(conn, &id)?.unwrap().state,
            crate::domain::billing::OfficialRequestState::Failed
        );
        Ok(())
    })
    .unwrap();
    drop(db);
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn unsent_receipt_can_be_reclaimed_and_settled_on_the_same_id() {
    let mut db = schema();
    let tx = db.transaction().unwrap();
    tx.execute_batch(
        "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
         VALUES (1,'fixture','https://example.invalid',1,'fixture-reference');
         INSERT INTO local_model_route VALUES ('chat','custom',1,'fixture',0,0);",
    )
    .unwrap();
    let id = RequestId::new();
    register_gateway_request(&tx, &id, &resolve_model_route(&tx, "chat").unwrap()).unwrap();
    assert!(claim_gateway_dispatch(&tx, &id).unwrap());
    let unsent = LocalUsageFact {
        request_id: id.clone(),
        outcome: AttemptOutcome::NotSent,
        usage: UsageObservation::Unknown,
    };
    finalize_custom_attempt(&tx, &unsent, true).unwrap();
    assert_eq!(
        load_gateway_request(&tx, &id).unwrap().unwrap().state,
        OfficialRequestState::Ready
    );
    assert!(claim_gateway_dispatch(&tx, &id).unwrap());
    let success = LocalUsageFact {
        request_id: id.clone(),
        outcome: AttemptOutcome::Succeeded,
        usage: UsageObservation::from_counts(Some(2), Some(3), None),
    };
    finalize_custom_attempt(&tx, &success, false).unwrap();
    assert!(!claim_gateway_dispatch(&tx, &id).unwrap());
    let usage: i64 = tx
        .query_row(
            "SELECT count(*) FROM local_gateway_usage WHERE request_id=?1",
            [id.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(usage, 1);

    let platform = RequestId::new();
    register_gateway_request(&tx, &platform, &resolve_model_route(&tx, "image").unwrap()).unwrap();
    assert!(claim_gateway_dispatch(&tx, &platform).unwrap());
    release_unsent_dispatch(&tx, &platform).unwrap();
    assert!(claim_gateway_dispatch(&tx, &platform).unwrap());
    observe_official_status(&tx, &platform, OfficialStatus::Pending).unwrap();
    observe_official_status(&tx, &platform, OfficialStatus::NotFound).unwrap();
    assert!(release_unsent_dispatch(&tx, &platform).is_err());
    assert!(!claim_gateway_dispatch(&tx, &platform).unwrap());
}

#[test]
fn aborted_request_settlement_preserves_identity_and_only_clears_custom_pending_calls() {
    use crate::domain::billing::UsageTotals;

    let mut db = schema();
    let tx = db.transaction().unwrap();
    tx.execute_batch(
        "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
         VALUES (1,'fixture','https://example.invalid',1,'fixture-reference');
         INSERT INTO local_model_route VALUES ('chat','custom',1,'fixture',0,0);",
    )
    .unwrap();
    let custom = resolve_model_route(&tx, "chat").unwrap();
    let platform = resolve_model_route(&tx, "image").unwrap();
    let [aborted, unused, completed, official, missing] = std::array::from_fn(|_| RequestId::new());
    for (id, route, dispatched) in [
        (&aborted, &custom, true),
        (&unused, &custom, false),
        (&completed, &custom, true),
        (&official, &platform, true),
    ] {
        register_gateway_request(&tx, id, route).unwrap();
        if dispatched {
            assert!(claim_gateway_dispatch(&tx, id).unwrap());
        }
    }
    let success = LocalUsageFact {
        request_id: completed.clone(),
        outcome: AttemptOutcome::Succeeded,
        usage: UsageObservation::from_counts(Some(3), Some(5), None),
    };
    finalize_custom_attempt(&tx, &success, false).unwrap();

    let ids = [
        aborted.clone(),
        unused,
        completed.clone(),
        official,
        missing,
    ];
    assert_eq!(settle_aborted_custom_requests(&tx, &ids).unwrap(), 1);
    assert_eq!(settle_aborted_custom_requests(&tx, &ids).unwrap(), 0);
    for (id, expected) in ids.iter().zip([
        Some(OfficialRequestState::Uncertain),
        Some(OfficialRequestState::Ready),
        Some(OfficialRequestState::Succeeded),
        Some(OfficialRequestState::AwaitingStatus),
        None,
    ]) {
        assert_eq!(
            load_gateway_request(&tx, id).unwrap().map(|row| row.state),
            expected
        );
    }
    let usage_fact = |id: &RequestId| {
        let raw: String = tx
            .query_row(
                "SELECT fact FROM local_gateway_usage WHERE request_id=?1",
                [id.as_str()],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str::<LocalUsageFact>(&raw).unwrap()
    };
    assert_eq!(usage_fact(&completed), success);
    let fact = usage_fact(&aborted);
    assert_eq!(fact.request_id, aborted);
    assert_eq!(fact.outcome, AttemptOutcome::Uncertain);
    assert_eq!(fact.usage, UsageObservation::Unknown);
    let mut totals = UsageTotals::default();
    totals.record_local_attempt(
        load_gateway_request(&tx, &aborted).unwrap().unwrap().state,
        Some(&fact),
    );
    assert_eq!(totals.pending_calls, 0);
    assert_eq!(totals.unknown_calls, 1);
}

#[test]
fn usage_cache_round_trips_v3_cloud_json() {
    use jiff::Timestamp;
    use serde_json::{json, Value};

    let mut cloud: Value =
        serde_json::from_str(include_str!("../../tests/fixtures/personal-usage-v3.json")).unwrap();
    let snapshot = CachedAccountUsage {
        report: serde_json::from_value(cloud.clone()).unwrap(),
        fetched_at: "2026-11-25T10:01:00Z".parse().unwrap(),
    };
    assert!(snapshot.has_valid_cycle());
    assert_eq!(snapshot.report.cycle.group_id, None);

    let mut db = schema();
    let tx = db.transaction().unwrap();
    assert!(cache_account_usage(&tx, &snapshot).unwrap());
    tx.commit().unwrap();
    let cached = load_account_usage(&db).unwrap().unwrap();
    assert_eq!(cached.fetched_at, snapshot.fetched_at);
    for field in ["starts_at", "ends_at", "balance_as_of"] {
        let timestamp: Timestamp = cloud["cycle"][field].as_str().unwrap().parse().unwrap();
        cloud["cycle"][field] = json!(timestamp);
    }
    assert_eq!(serde_json::to_value(cached.report).unwrap(), cloud);
}

#[test]
fn usage_cache_reports_only_newer_microsecond_writes_as_updates() {
    use crate::domain::billing::{AccountUsage, CreditCycle, Credits, UsageTotals};
    use jiff::{SignedDuration, Timestamp};
    use serde_json::json;

    let mut db = schema();
    let tx = db.transaction().unwrap();
    let fetched_at = "2026-11-21T00:00:00.123002Z".parse::<Timestamp>().unwrap();
    let mut snapshot = CachedAccountUsage {
        fetched_at,
        report: AccountUsage {
            metering_version: Some(CURRENT_METERING_VERSION),
            group: json!({"id": 42}),
            platform_package: None,
            cycle: CreditCycle {
                id: "fixture".into(),
                group_id: None,
                starts_at: fetched_at - SignedDuration::from_hours(1),
                ends_at: fetched_at + SignedDuration::from_hours(1),
                grant: Credits::ZERO,
                settled: Credits::ZERO,
                configured: true,
                ledger_remaining: Some(Credits::ZERO),
                available: None,
                balance_state: Some("syncing".into()),
                balance_as_of: None,
            },
            usage: UsageTotals::default(),
            totals: None,
            items: vec![],
            unattributed_calls: 0,
        },
    };
    assert!(cache_account_usage(&tx, &snapshot).unwrap());
    for version in [None, Some(2)] {
        snapshot.report.metering_version = version;
        assert!(matches!(
            cache_account_usage(&tx, &snapshot),
            Err(T2Error::LocalStorage("invalid stored gateway request"))
        ));
    }
    snapshot.report.metering_version = Some(CURRENT_METERING_VERSION);
    assert!(!cache_account_usage(&tx, &snapshot).unwrap());
    snapshot.fetched_at -= SignedDuration::from_micros(1);
    snapshot.report.group = json!({"id": 41});
    assert!(!cache_account_usage(&tx, &snapshot).unwrap());
    assert_eq!(
        load_account_usage(&tx).unwrap().unwrap().report.group,
        json!({"id": 42})
    );
    snapshot.fetched_at += SignedDuration::from_micros(2);
    assert!(cache_account_usage(&tx, &snapshot).unwrap());
    let stored = load_account_usage(&tx).unwrap().unwrap();
    assert_eq!(stored.fetched_at, snapshot.fetched_at);
    assert_eq!(stored.report.group, json!({"id": 41}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn credential_read_allows_rotation_and_rechecks_configuration_before_dispatch() {
    use crate::{AccountScope, AccountStatus};
    use std::{
        sync::{mpsc, Arc},
        time::Duration,
    };
    let path = std::env::temp_dir().join(format!("t2-key-rotation-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "fixture").unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = Arc::new(AccountGate::default());
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = Arc::new(AccountDb::open(&path, scope).unwrap());
    let id = RequestId::new();
    db.write(&gate, &stamp, |tx| {
        tx.execute_batch(
            "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
             VALUES (1,'fixture','https://example.invalid',1,'before-rotation');
             INSERT INTO local_model_route VALUES ('chat','custom',1,'fixture',0,0);",
        )?;
        register_gateway_request(tx, &id, &resolve_model_route(tx, "chat")?)?;
        Ok(())
    })
    .unwrap();

    let result = dispatch_custom_chat(
        &db,
        &gate,
        &stamp,
        &id,
        &serde_json::json!({}),
        |connection, reference| {
            assert_eq!((connection, reference), (1, "before-rotation"));
            let (changed, confirmed) = mpsc::channel();
            let (db, gate, stamp) = (db.clone(), gate.clone(), stamp.clone());
            std::thread::spawn(move || {
                let result = db.write(&gate, &stamp, |tx| {
                    tx.execute(
                        "UPDATE local_model_connection SET key_ref='after-rotation' WHERE id=1",
                        [],
                    )?;
                    Ok(())
                });
                let _ = changed.send(result);
            });
            confirmed
                .recv_timeout(Duration::from_secs(2))
                .expect("credential retrieval must leave SQLite available")?;
            Ok(Some("unused synthetic key".into()))
        },
    )
    .await;
    assert!(matches!(
        result,
        Err(GatewayDispatchError::Storage(T2Error::LocalRoleConflict))
    ));
    db.read(&gate, &stamp, |conn| {
        assert_eq!(
            load_gateway_request(conn, &id)?.unwrap().state,
            OfficialRequestState::Ready
        );
        Ok(())
    })
    .unwrap();
    drop(db);
    std::fs::remove_dir_all(path).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn dispatch_restarts_with_one_post_and_recovers_a_404_then_the_success_body() {
    use crate::{AccountScope, AccountStatus};
    use std::{cell::RefCell, collections::VecDeque};

    let path = std::env::temp_dir().join(format!("t2-official-recovery-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "fixture").unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let id = RequestId::new();
    let db = AccountDb::open(&path, scope.clone()).unwrap();
    db.write(&gate, &stamp, |tx| prepare_gateway_request(tx, &id, "chat"))
        .unwrap();
    let body = serde_json::json!({"choices":[{"message":{"content":"answer"}}]});
    let script = RefCell::new(VecDeque::from([
        (true, Err(ProviderError::DeliveryUnknown)),
        (false, Ok(OfficialOutcome::NotFound)),
        (false, Err(ProviderError::Connect)),
        (false, Err(ProviderError::InvalidRequest)),
        (false, Ok(OfficialOutcome::Succeeded(body.clone()))),
        (false, Ok(OfficialOutcome::Succeeded(body.clone()))),
        (false, Ok(OfficialOutcome::Uncertain)),
    ]));
    let send = |submission: Option<String>| {
        let (post, result) = script
            .borrow_mut()
            .pop_front()
            .expect("unexpected network action");
        assert_eq!(submission.is_some(), post);
        std::future::ready(result)
    };
    let call = async |db: &AccountDb| {
        dispatch_official_with(db, &gate, &stamp, &id, true, |_| Ok(()), &send).await
    };
    let assert_ambiguity = |outcome| {
        assert!(matches!(
            outcome,
            Err(GatewayDispatchError::Provider(
                ProviderError::DeliveryUnknown
            ))
        ));
    };
    assert_ambiguity(call(&db).await);
    drop(db);
    let db = AccountDb::open(&path, scope).unwrap();
    assert!(matches!(call(&db).await, Ok(OfficialOutcome::NotFound)));
    assert_eq!(
        db.read(&gate, &stamp, |db| stored_request(db, &id))
            .unwrap()
            .unwrap()
            .state,
        OfficialRequestState::AwaitingStatus
    );
    assert_ambiguity(call(&db).await);
    assert_ambiguity(call(&db).await);
    for _ in 0..2 {
        assert!(matches!(call(&db).await, Ok(OfficialOutcome::Succeeded(value)) if value == body));
    }
    assert!(matches!(call(&db).await, Ok(OfficialOutcome::Uncertain)));
    assert!(matches!(call(&db).await, Ok(OfficialOutcome::Uncertain)));
    assert!(script.borrow().is_empty());

    // Simulate a process that committed its local claim but stopped before POST.
    let unsent = RequestId::new();
    db.write(&gate, &stamp, |tx| {
        prepare_gateway_request(tx, &unsent, "chat")?;
        assert!(claim_gateway_dispatch(tx, &unsent)?);
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        dispatch_official_with(
            &db,
            &gate,
            &stamp,
            &unsent,
            true,
            |_| Ok(()),
            |submission: Option<String>| async move {
                assert!(submission.is_none());
                Ok(OfficialOutcome::NotFound)
            }
        )
        .await,
        Ok(OfficialOutcome::NotFound)
    ));

    let failed = RequestId::new();
    db.write(&gate, &stamp, |tx| {
        prepare_gateway_request(tx, &failed, "life")?;
        assert!(claim_gateway_dispatch(tx, &failed)?);
        merge_official_outcome(
            tx,
            &failed,
            OfficialStatus::Failed,
            OfficialOutcome::BudgetPaused,
            false,
        )
    })
    .unwrap();
    assert!(matches!(
        dispatch_official_with(
            &db,
            &gate,
            &stamp,
            &failed,
            false,
            |_| Ok(()),
            |_: Option<String>| async { panic!("terminal receipt must not be queried") }
        )
        .await,
        Ok(OfficialOutcome::BudgetPaused)
    ));
    drop(db);
    std::fs::remove_dir_all(path).unwrap();
}
