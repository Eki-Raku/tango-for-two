use super::{
    cache_access_platform_package, open_verified_context, sanitize_platform_package, wire_error,
    PersonalSettingsIdentity, PlatformPackageSnapshot, WireError, REPLACED, UNAVAILABLE,
};
use crate::native_auth::native_session;
use jiff::SignedDuration;
use jiff::Timestamp;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use t2_core::{
    domain::billing::{
        AccountUsage, BillingSource, CreditCycle, Credits, LocalUsageFact, UsageItem, UsageTotals,
    },
    providers::gateway::{OfficialGateway, ProviderError},
    storage::model_gateway::{
        cache_account_usage, load_account_usage, CachedAccountUsage, CURRENT_METERING_VERSION,
    },
    AccountDb, AccountGate, DomainResult, SessionStamp,
};
use tauri::AppHandle;

pub(super) async fn run_usage_overview(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
) -> Result<Value, WireError> {
    let app_read = app.clone();
    let ctx =
        tauri::async_runtime::spawn_blocking(move || open_verified_context(&app_read, &identity))
            .await
            .map_err(|_| UNAVAILABLE.to_string())??;

    let fetched_at = Timestamp::now();
    let refreshed = match OfficialGateway::for_backend(&ctx.current.scope.backend) {
        Ok(gateway) => {
            fetch_account_usage(&gateway, &ctx.current.tokens.access_token, fetched_at).await
        }
        Err(error) => Err(error),
    };

    tauri::async_runtime::spawn_blocking(move || {
        native_session(&app)
            .while_current(&ctx.current, || {
                usage_with_refresh(
                    &ctx.db,
                    &ctx.gate,
                    &ctx.stamp,
                    &ctx.current.scope.account_id,
                    refreshed.as_ref(),
                )
                .map_err(wire_error)
            })
            .map_err(|_| REPLACED.to_string())?
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

pub(super) async fn fetch_account_usage(
    gateway: &OfficialGateway,
    access_token: &str,
    fetched_at: Timestamp,
) -> Result<CachedAccountUsage, ProviderError> {
    let report = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        gateway.account_usage(access_token),
    )
    .await
    .map_err(|_| ProviderError::DeliveryUnknown)??;
    let refreshed = CachedAccountUsage { report, fetched_at };
    if refreshed.report.metering_version != Some(CURRENT_METERING_VERSION)
        || !refreshed.has_valid_cycle()
    {
        return Err(ProviderError::InvalidResponse);
    }
    Ok(refreshed)
}

pub(super) fn apply_account_usage_refresh(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    owner: &str,
    refreshed: Option<&CachedAccountUsage>,
) -> DomainResult<(Option<Timestamp>, bool)> {
    let Some(refreshed) = refreshed else {
        return Ok((None, false));
    };
    let mut report = refreshed.report.clone();
    sanitize_usage_package(&mut report);
    let refreshed = CachedAccountUsage {
        report,
        fetched_at: refreshed.fetched_at,
    };
    db.write(gate, stamp, |tx| {
        let stored = cache_account_usage(tx, &refreshed)?;
        // The package has its own timestamp because some usage reports omit it.
        let access_stored = match PlatformPackageSnapshot::from_usage(&refreshed) {
            Some(snapshot) => cache_access_platform_package(tx, owner, &snapshot)?,
            None => false,
        };
        Ok((stored.then_some(refreshed.fetched_at), access_stored))
    })
}

fn sanitize_usage_package(report: &mut AccountUsage) {
    report.platform_package = report.platform_package.take().and_then(|package| {
        if package.is_null() {
            Some(package)
        } else {
            sanitize_platform_package(&package)
        }
    });
}

fn usage_with_refresh(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    owner: &str,
    fetched: Result<&CachedAccountUsage, &ProviderError>,
) -> DomainResult<Value> {
    if matches!(fetched, Err(ProviderError::Http(401 | 403))) {
        return db.read(gate, stamp, |conn| usage_overview(conn, None, false));
    }
    // The overview can still show the last valid balance after a failed cache write.
    let (refreshed_at, _) =
        apply_account_usage_refresh(db, gate, stamp, owner, fetched.ok()).unwrap_or_default();
    db.read(gate, stamp, |conn| usage_overview(conn, refreshed_at, true))
}

fn map_usage_purpose(raw: &str) -> &str {
    match raw {
        "chat" => "chat.reply",
        "intent" => "intent.detect",
        "memory" => "memory.consolidate",
        "vision" => "vision.inspect",
        "calendar" => "calendar.plan",
        "schedule" => "schedule.plan",
        "life" => "life.advance",
        "diary" => "diary.write",
        "contact" => "proactive.share",
        "workshop" => "workshop_task.profile_shard",
        "deep_recall" => "memory.deep_recall",
        "web_search" => "search_api.web",
        "embedding" => "embedding.recall",
        "rerank" => "rerank.recall",
        "image" => "image_client.generation",
        other => other,
    }
}

fn usage_overview(
    db: &rusqlite::Connection,
    refreshed_at: Option<Timestamp>,
    allow_cached_usage: bool,
) -> DomainResult<Value> {
    let cached = if allow_cached_usage {
        load_account_usage(db)?
    } else {
        None
    };
    let status = match &cached {
        Some(cached)
            if refreshed_at
                .is_some_and(|at| at.as_microsecond() == cached.fetched_at.as_microsecond()) =>
        {
            "fresh"
        }
        Some(_) => "cached",
        None => "unavailable",
    };
    let mut report = cached.map_or_else(
        || {
            let now = Timestamp::now();
            AccountUsage {
                metering_version: Some(CURRENT_METERING_VERSION),
                group: json!({
                    "id": 1, "code": "local", "name": "本机模式", "enabled": true,
                    "builtin": true, "package_id": 1, "credits_per_cycle": null,
                    "commercial_tier": null, "expires_at": null,
                }),
                platform_package: None,
                cycle: CreditCycle {
                    id: "local".into(),
                    group_id: None,
                    configured: false,
                    starts_at: now - SignedDuration::from_hours(720),
                    ends_at: now,
                    grant: Credits::ZERO,
                    settled: Credits::ZERO,
                    ledger_remaining: Some(Credits::ZERO),
                    available: None,
                    balance_state: Some("unavailable".into()),
                    balance_as_of: None,
                },
                usage: UsageTotals::default(),
                totals: Some(UsageTotals::default()),
                items: Vec::new(),
                unattributed_calls: 0,
            }
        },
        |cached| cached.report,
    );
    sanitize_usage_package(&mut report);
    let mut buckets: BTreeMap<String, UsageTotals> = BTreeMap::new();
    let mut stmt = db.prepare(
        "SELECT r.purpose,r.state,u.fact FROM local_gateway_request r
         LEFT JOIN local_gateway_usage u ON u.request_id=r.request_id
         WHERE r.billing_source='custom' AND r.state<>'ready'
           AND coalesce(u.created_at,r.updated_at)>=?1 AND coalesce(u.created_at,r.updated_at)<?2",
    )?;
    let utc_sql = |date: jiff::Timestamp| date.strftime("%Y-%m-%d %H:%M:%S").to_string();
    let rows = stmt.query_map(
        [
            utc_sql(report.cycle.starts_at),
            utc_sql(report.cycle.ends_at),
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        },
    )?;
    for row in rows {
        let (purpose, state, fact) = row?;
        let state = serde_json::from_value(Value::String(state))?;
        let fact: Option<LocalUsageFact> = fact.as_deref().map(serde_json::from_str).transpose()?;
        let bucket = buckets
            .entry(map_usage_purpose(&purpose).to_owned())
            .or_default();
        bucket.record_local_attempt(state, fact.as_ref());
        report.usage.record_local_attempt(state, fact.as_ref());
        if let Some(totals) = &mut report.totals {
            totals.record_local_attempt(state, fact.as_ref());
        }
        report.unattributed_calls += 1;
    }
    report
        .items
        .extend(buckets.into_iter().map(|(purpose, totals)| UsageItem {
            role_id: None,
            purpose,
            billing_source: BillingSource::Custom,
            fallback_calls: 0,
            fallback_credits: Credits::ZERO,
            totals,
        }));
    let mut result = serde_json::to_value(report)?;
    result["scope"] = json!("all_worlds");
    result["account_usage_status"] = json!(status);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_personal_settings::{model_settings, tests::priced_package};
    use t2_core::{
        domain::billing::{AttemptOutcome, RequestId, TokenUsage, UsageObservation},
        AccountScope,
    };

    #[test]
    fn model_purposes_use_the_usage_page_attribution_keys() {
        let expected = [
            "chat.reply",
            "intent.detect",
            "memory.consolidate",
            "vision.inspect",
            "image_client.generation",
            "calendar.plan",
            "schedule.plan",
            "life.advance",
            "diary.write",
            "proactive.share",
            "workshop_task.profile_shard",
            "memory.deep_recall",
            "search_api.web",
            "rerank.recall",
            "embedding.recall",
        ];
        use t2_core::personal_settings::{PURPOSES, READONLY_PURPOSES};
        let mapped: Vec<_> = PURPOSES
            .into_iter()
            .chain(READONLY_PURPOSES)
            .map(map_usage_purpose)
            .collect();
        assert_eq!(mapped, expected);
        assert_eq!(
            map_usage_purpose("chat.photo.describe"),
            "chat.photo.describe"
        );
    }

    #[test]
    fn v3_usage_and_tiered_pricing_survive_the_tauri_cache_projection() {
        let mut cloud: Value = serde_json::from_str(include_str!(
            "../../../../backend/tests/fixtures/personal-usage-v3.json"
        ))
        .unwrap();
        let snapshot = CachedAccountUsage {
            report: serde_json::from_value(cloud.clone()).unwrap(),
            fetched_at: "2026-11-25T10:01:00Z".parse().unwrap(),
        };
        let account = super::super::tests::ModelSettingsAccount::open();
        let project = |fetched| {
            usage_with_refresh(&account.db, &account.gate, &account.stamp, "alice", fetched).unwrap()
        };
        for field in ["starts_at", "ends_at", "balance_as_of"] {
            let timestamp: Timestamp = cloud["cycle"][field].as_str().unwrap().parse().unwrap();
            cloud["cycle"][field] = json!(timestamp);
        }
        cloud["scope"] = json!("all_worlds");
        cloud["account_usage_status"] = json!("fresh");
        assert_eq!(project(Ok(&snapshot)), cloud);
        cloud["account_usage_status"] = json!("cached");
        assert_eq!(project(Err(&ProviderError::DeliveryUnknown)), cloud);
        let settings = account.read(None).unwrap();
        assert_eq!(settings["platform_package"], cloud["platform_package"]);
        assert_eq!(
            settings["platform_package"]["routes"][0]["pricing"],
            json!({"mode": "tiered_expr"})
        );
    }

    #[test]
    fn usage_cache_hides_v2_amounts_and_retains_the_last_v3_refresh() {
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }

        let now = Timestamp::from_millisecond(Timestamp::now().as_millisecond()).unwrap()
            + SignedDuration::from_micros(2);
        let root = Cleanup(std::env::temp_dir().join(format!(
            "t2-usage-test-{}-{}",
            std::process::id(),
            now.as_microsecond()
        )));
        let alice = AccountScope::new("https://qa.invalid", "alice").unwrap();
        let bob = AccountScope::new("https://qa.invalid", "bob").unwrap();
        let alice_db = AccountDb::open(&root.0, alice.clone()).unwrap();
        let bob_db = AccountDb::open(&root.0, bob.clone()).unwrap();
        let gate = AccountGate::default();
        let alice_stamp = SessionStamp::new(alice, 1);
        gate.activate(alice_stamp.clone(), t2_core::AccountStatus::Active)
            .unwrap();
        let local_call = RequestId::new();
        alice_db.write(&gate, &alice_stamp, |tx| {
            for (id, source, state, when) in [
                (local_call.as_str(), "custom", "succeeded", now),
                ("local-in-flight", "custom", "awaiting_status", now),
                ("older-local", "custom", "succeeded", now - SignedDuration::from_hours(480)),
                ("local-platform-copy", "platform", "succeeded", now),
            ] {
                tx.execute(
                    "INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at)
                     VALUES (?1,'chat',?2,'{}',?3,?4)",
                    rusqlite::params![id, source, state, when.strftime("%Y-%m-%d %H:%M:%S").to_string()],
                )?;
            }
            Ok(())
        }).unwrap();

        let (raw_package, public_package) = priced_package();
        let refreshed = |id, grant, fetched_at| {
            let usage = json!({
                "calls": 2, "credits": "400", "measured_tokens": 1024,
                "unknown_calls": 0, "pending_calls": 1, "token_unknown_calls": 0,
                "pending_reconcile_calls": 2, "unattributed_credits": "1.25",
                "byok_calls": 0, "byok_tokens": 0,
            });
            let mut item = usage.clone();
            item["role_id"] = json!(null);
            item["purpose"] = json!("chat.reply");
            item["billing_source"] = json!("platform");
            item["fallback_calls"] = json!(0);
            item["fallback_credits"] = json!("0");
            CachedAccountUsage {
                fetched_at,
                report: serde_json::from_value(json!({
                    "metering_version": CURRENT_METERING_VERSION,
                    "cycle": {"id": id, "configured": true,
                        "starts_at": now - SignedDuration::from_hours(24), "ends_at": now + SignedDuration::from_hours(696),
                        "grant": grant, "settled": "400", "ledger_remaining": "600",
                        "available": "525", "balance_state": "observed", "balance_as_of": fetched_at},
                    "group": {"name": "测试分组", "credits_per_cycle": grant},
                    "usage": usage, "totals": usage, "items": [item], "unattributed_calls": 2,
                    "platform_package": raw_package,
                })).unwrap(),
            }
        };
        let legacy_at = now + SignedDuration::from_micros(1);
        let mut legacy =
            serde_json::to_value(refreshed("paid", "500000000", legacy_at).report).unwrap();
        let legacy_root = legacy.as_object_mut().unwrap();
        legacy_root.remove("metering_version");
        legacy_root.remove("totals");
        legacy["pricing_unit_version"] = json!(2);
        legacy["cycle"]["group_id"] = json!(42);
        legacy["cycle"]["reserved"] = json!("100");
        for field in ["ledger_remaining", "available", "balance_state", "balance_as_of"] {
            legacy["cycle"].as_object_mut().unwrap().remove(field);
        }
        let legacy_usage = legacy["usage"].as_object_mut().unwrap();
        legacy_usage.remove("pending_reconcile_calls");
        legacy_usage.remove("unattributed_credits");
        legacy_usage.insert("reserved".into(), json!("100"));
        legacy["platform_package"]["routes"][1]["pricing"] =
            json!({"unit":"request","unit_rate":"12500000"});
        let fact = LocalUsageFact {
            request_id: local_call.clone(),
            outcome: AttemptOutcome::Succeeded,
            usage: UsageObservation::Measured(TokenUsage {
                input_tokens: Some(12),
                output_tokens: Some(3),
                total_tokens: 15,
            }),
        };
        alice_db
            .write(&gate, &alice_stamp, |tx| {
                tx.execute(
                    "INSERT INTO local_account_usage_cache VALUES (1, ?1, ?2)",
                    rusqlite::params![
                        legacy.to_string(),
                        legacy_at.as_microsecond()
                    ],
                )?;
                tx.execute(
                    "INSERT INTO local_gateway_usage(request_id,fact,created_at)
                     SELECT request_id,?1,updated_at FROM local_gateway_request WHERE request_id=?2",
                    rusqlite::params![serde_json::to_string(&fact)?, local_call.as_str()],
                )?;
                tx.execute_batch(
                    "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref)
                     VALUES (1,'local','https://example.invalid',1,'fixture');
                     INSERT INTO local_model_route VALUES ('chat','custom',1,'local-model',0,0);",
                )?;
                Ok(())
            })
            .unwrap();
        let offline = usage_with_refresh(
            &alice_db,
            &gate,
            &alice_stamp,
            "alice",
            Err(&ProviderError::DeliveryUnknown),
        )
        .unwrap();
        assert_eq!(offline["account_usage_status"], "cached");
        assert_eq!(offline["cycle"]["configured"], false);
        for field in ["grant", "settled"] {
            assert_eq!(offline["cycle"][field], "0.00000000", "{field}");
        }
        assert_eq!(offline["cycle"].get("available"), Some(&Value::Null));
        assert_eq!(offline["cycle"]["balance_state"], "stale");
        assert!(offline.get("metering_version").is_none());
        assert_eq!(offline["cycle"]["id"], "paid");
        assert_eq!(offline["group"]["name"], "测试分组");
        assert!(offline["group"]["credits_per_cycle"].is_null());
        assert_eq!(offline["usage"]["credits"], "0.00000000");
        assert!(offline["items"][0].get("reserved").is_none());
        assert_eq!(offline["items"][0]["unattributed_credits"], "0.00000000");
        assert_eq!(offline["items"][0]["measured_tokens"], 1024);
        assert_eq!(offline["items"][1]["byok_tokens"], 15);
        assert_eq!(offline["usage"]["byok_calls"], 2);
        alice_db
            .read(&gate, &alice_stamp, |conn| {
                let settings = model_settings(conn, "alice", None, |_| Ok(false))?;
                assert_eq!(settings["platform_package"], offline["platform_package"]);
                let routes = settings["platform_package"]["routes"].as_array().unwrap();
                assert_eq!(routes[1]["model_name"], "fixture-image");
                assert!(routes.iter().all(|route| route.get("pricing").is_none()));
                assert!(settings["routes"].as_array().unwrap().iter().any(
                    |route| route["purpose"] == "chat" && route["model_name"] == "local-model"
                ));
                let raw: String = conn.query_row(
                    "SELECT snapshot FROM local_account_usage_cache WHERE id=1",
                    [],
                    |row| row.get(0),
                )?;
                assert_eq!(
                    serde_json::from_str::<Value>(&raw)?,
                    legacy
                );
                Ok(())
            })
            .unwrap();

        let cached = usage_with_refresh(
            &alice_db,
            &gate,
            &alice_stamp,
            "alice",
            Ok(&refreshed("paid", "1000", now)),
        )
        .unwrap();
        assert_eq!(cached["cycle"]["grant"], "1000.00000000");
        assert_eq!(cached["cycle"]["available"], "525.00000000");
        assert_eq!(cached["cycle"]["ledger_remaining"], "600.00000000");
        assert_eq!(cached["cycle"]["balance_state"], "observed");
        assert_eq!(cached["cycle"]["balance_as_of"], json!(now));
        assert_eq!(cached["cycle"]["configured"], true);
        assert_eq!(cached["usage"]["credits"], "400.00000000");
        assert!(cached["items"][0].get("reserved").is_none());
        assert_eq!(cached["usage"]["calls"], 4);
        assert_eq!(cached["usage"]["unknown_calls"], 0);
        assert_eq!(cached["usage"]["pending_calls"], 2);
        assert_eq!(cached["usage"]["byok_tokens"], 15);
        assert_eq!(cached["usage"], cached["totals"]);
        assert_eq!(cached["totals"]["pending_reconcile_calls"], 2);
        assert_eq!(cached["totals"]["unattributed_credits"], "1.25000000");
        assert_eq!(cached["items"][1]["billing_source"], "custom");
        assert_eq!(cached["items"][1]["credits"], "0.00000000");
        assert_eq!(cached["items"][1]["pending_reconcile_calls"], 0);
        assert_eq!(cached["items"][1]["unattributed_credits"], "0.00000000");
        assert_eq!(cached["account_usage_status"], "fresh");
        assert_eq!(cached["platform_package"], public_package);
        alice_db
            .read(&gate, &alice_stamp, |conn| {
                let saved = load_account_usage(conn)?.unwrap();
                assert_eq!(saved.report.metering_version, Some(CURRENT_METERING_VERSION));
                assert_eq!(
                    saved.report.platform_package.as_ref(),
                    Some(&public_package)
                );
                assert_eq!(
                    model_settings(conn, "alice", None, |_| Ok(false))?["platform_package"],
                    public_package
                );
                Ok(())
            })
            .unwrap();

        let mut retained = cached.clone();
        retained["account_usage_status"] = json!("cached");
        for stale in [
            None,
            Some(refreshed(
                "previous-in-same-millisecond",
                "2000",
                now - SignedDuration::from_micros(1),
            )),
            Some(refreshed(
                "previous",
                "2000",
                now - SignedDuration::from_secs(1),
            )),
            Some(refreshed("", "3000", now + SignedDuration::from_secs(1))),
        ] {
            let usage = usage_with_refresh(
                &alice_db,
                &gate,
                &alice_stamp,
                "alice",
                stale.as_ref().ok_or(&ProviderError::DeliveryUnknown),
            )
            .unwrap();
            assert_eq!(usage, retained);
        }
        // Also cover a newer write arriving after a successful cache write but before its read.
        let overwritten = alice_db
            .read(&gate, &alice_stamp, |conn| {
                usage_overview(conn, Some(now - SignedDuration::from_micros(1)), true)
            })
            .unwrap();
        assert_eq!(overwritten, retained);

        for status in [401, 403] {
            let denied = usage_with_refresh(
                &alice_db,
                &gate,
                &alice_stamp,
                "alice",
                Err(&ProviderError::Http(status)),
            )
            .unwrap();
            assert_eq!(denied["account_usage_status"], "unavailable");
            assert_eq!(denied["cycle"]["id"], "local");
            assert_eq!(denied["cycle"].get("available"), Some(&Value::Null));
            assert_eq!(denied["cycle"]["balance_state"], "unavailable");
            assert_eq!(denied["cycle"]["ledger_remaining"], "0.00000000");
            assert!(denied.get("platform_package").is_none());
            assert!(denied["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|item| item["billing_source"] == "custom"));
            assert!(!denied["items"].as_array().unwrap().is_empty());
        }

        // Even a current snapshot may have been written without the package projection.
        let later = now + SignedDuration::from_micros(1);
        alice_db
            .write(&gate, &alice_stamp, |tx| {
                cache_account_usage(tx, &refreshed("paid", "1000", later))
            })
            .unwrap();
        alice_db
            .read(&gate, &alice_stamp, |conn| {
                assert_eq!(
                    load_account_usage(conn)?.unwrap().report.platform_package,
                    Some(raw_package.clone())
                );
                let mut expected = retained.clone();
                expected["cycle"]["balance_as_of"] = json!(later);
                assert_eq!(usage_overview(conn, None, true)?, expected);
                assert_eq!(
                    model_settings(conn, "alice", None, |_| Ok(false))?["platform_package"],
                    public_package
                );
                Ok(())
            })
            .unwrap();

        for (offset, package) in [
            (2, Some(Value::Null)),
            (3, Some(json!({"id":8,"routes":[]}))),
            (4, None),
        ] {
            let mut updated =
                refreshed("paid", "1000", now + SignedDuration::from_micros(offset));
            updated.report.platform_package = package.clone();
            let usage =
                usage_with_refresh(&alice_db, &gate, &alice_stamp, "alice", Ok(&updated)).unwrap();
            assert_eq!(usage.get("platform_package"), package.as_ref());
            assert_eq!(usage["cycle"]["available"], cached["cycle"]["available"]);
            alice_db
                .read(&gate, &alice_stamp, |conn| {
                    assert_eq!(
                        load_account_usage(conn)?.unwrap().report.platform_package,
                        package
                    );
                    assert_eq!(
                        model_settings(conn, "alice", None, |_| Ok(false))?["platform_package"]
                            ["routes"],
                        json!([])
                    );
                    Ok(())
                })
                .unwrap();
        }

        let bob_stamp = SessionStamp::new(bob, 2);
        gate.activate(bob_stamp.clone(), t2_core::AccountStatus::Active)
            .unwrap();
        let late = refreshed("late", "150000", now + SignedDuration::from_secs(2));
        assert!(usage_with_refresh(&alice_db, &gate, &alice_stamp, "alice", Ok(&late)).is_err());
        let bob_usage = usage_with_refresh(
            &bob_db,
            &gate,
            &bob_stamp,
            "bob",
            Err(&ProviderError::Connect),
        )
        .unwrap();
        assert_eq!(bob_usage["cycle"]["id"], "local");
        assert_eq!(bob_usage["cycle"]["configured"], false);
        assert_eq!(bob_usage["cycle"]["grant"], "0.00000000");
        assert_eq!(bob_usage["account_usage_status"], "unavailable");
    }
}
