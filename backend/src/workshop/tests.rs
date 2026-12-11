use super::*;
use jiff::SignedDuration;

fn fixture() -> Connection {
    let db = crate::storage::test_db();
    db
}

#[test]
fn skipped_search_discards_a_response_that_arrives_during_skip() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let task = create(&tx, "owner", Kind::Profile, &json!({"name":"角色"}), now).unwrap();
    let id = task["task_id"].as_str().unwrap();
    let claim = lease::claim(&tx, "owner", LANE, now, ttl).unwrap().unwrap();
    open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    record_shard(
        &tx,
        "owner",
        &claim,
        "background",
        ShardUpdate::Running { phase: "search" },
        now,
        ttl,
    )
    .unwrap();
    skip_search(&tx, "owner", id, now).unwrap();
    save_sources(
        &tx,
        "owner",
        &claim,
        &[json!({"url":"https://example.org"})],
        now.as_millisecond(),
        now,
    )
    .unwrap();
    assert_eq!(cached_sources(&tx, "owner", id).unwrap(), Some(vec![]));
    assert_eq!(cached_sources(&tx, "other", id).unwrap(), None);
    assert_eq!(read(&tx, "owner", id, now).unwrap()["phase"], "fan_out");
}

#[test]
fn invalid_workshop_inputs_do_not_enqueue_jobs() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let now = Timestamp::new(1_000, 0).unwrap();
    assert!(create(
        &tx,
        "owner",
        Kind::Profile,
        &json!({"name":"角".repeat(51)}),
        now
    )
    .is_err());
    assert!(create(
        &tx,
        "owner",
        Kind::Memory,
        &json!({
            "name":"验收角色", "single":true, "existing_memories":[{"content":42}]
        }),
        now
    )
    .is_err());
    assert!(
        lease::claim(&tx, "owner", LANE, now, SignedDuration::from_secs(10))
            .unwrap()
            .is_none()
    );
}

#[test]
fn resumed_work_reuses_progress_and_cancellation_fences_old_attempt() {
    let mut db = fixture();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    let created = create(
        &tx,
        "owner",
        Kind::Profile,
        &json!({"name":"验收角色"}),
        now,
    )
    .unwrap();
    let id = created["task_id"].as_str().unwrap();
    assert!(read(&tx, "other", id, now).is_err());
    assert!(lease::claim(&tx, "other", LANE, now, ttl)
        .unwrap()
        .is_none());
    let old = lease::claim(&tx, "owner", LANE, now, ttl).unwrap().unwrap();
    open_claim(&tx, "owner", &old, now, ttl).unwrap();
    assert!(old.verify(&tx, "owner", now).is_ok());
    assert!(old.verify(&tx, "other", now).is_err());
    record_shard(
        &tx,
        "owner",
        &old,
        "background",
        ShardUpdate::Succeeded(&json!(["保留的候选"])),
        now,
        ttl,
    )
    .unwrap();
    record_shard(
        &tx,
        "owner",
        &old,
        "speech_pattern",
        ShardUpdate::Running { phase: "search" },
        now,
        ttl,
    )
    .unwrap();
    assert_eq!(
        skip_search(&tx, "owner", id, now).unwrap()["state"],
        "running"
    );
    tx.commit().unwrap();

    let resumed = now + ttl;
    let tx = db.transaction().unwrap();
    let current = lease::claim(&tx, "owner", LANE, resumed, ttl)
        .unwrap()
        .unwrap();
    assert_eq!(current.attempt, 2);
    let work = open_claim(&tx, "owner", &current, resumed, ttl).unwrap();
    assert!(old.verify(&tx, "owner", resumed).is_err());
    assert_eq!(work.shards[0].state, ShardState::Succeeded);
    assert_eq!(work.outputs["background"], json!(["保留的候选"]));
    assert!(work.skip_search);
    assert!(record_shard(
        &tx,
        "owner",
        &old,
        "speech_pattern",
        ShardUpdate::Skipped,
        resumed,
        ttl
    )
    .is_err());
    assert_eq!(
        cancel(&tx, "owner", id, resumed).unwrap()["state"],
        "cancelled"
    );
    assert!(current.verify(&tx, "owner", resumed).is_err());
    assert!(record_shard(
        &tx,
        "owner",
        &current,
        "speech_pattern",
        ShardUpdate::Skipped,
        resumed,
        ttl
    )
    .is_err());
    assert!(lease::claim(&tx, "owner", LANE, resumed + ttl, ttl)
        .unwrap()
        .is_none());
    tx.commit().unwrap();
}

#[test]
fn partial_result_does_not_create_a_role() {
    let mut db = fixture();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    create(
        &tx,
        "owner",
        Kind::Profile,
        &json!({"name":"验收角色"}),
        now,
    )
    .unwrap();
    let claim = lease::claim(&tx, "owner", LANE, now, ttl).unwrap().unwrap();
    let work = open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    for shard in work.shards {
        let outcome = if shard.key == "background" {
            ShardUpdate::Succeeded(&Value::Null)
        } else {
            ShardUpdate::Failed("TEST")
        };
        record_shard(&tx, "owner", &claim, &shard.key, outcome, now, ttl).unwrap();
    }
    let result = json!({"background":["部分结果"]});
    let view = settle(&tx, "owner", &claim, Ok(&result), &[], now).unwrap();
    assert_eq!(view["state"], "succeeded");
    assert_eq!(view["result"], result);
    assert_eq!(view["progress"]["completed"], 5);
    assert_eq!(
        tx.query_row("SELECT count(*) FROM role_character", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    tx.commit().unwrap();
}

#[test]
fn avatar_is_owner_scoped_and_applies_with_its_lease() {
    let mut db = fixture();
    db.execute_batch("INSERT INTO role_character(id,owner_user_id,role_id,role_name,base_valence,base_arousal,base_control,base_trust,
              base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,created_at,updated_at)
             VALUES (3,'owner',42,'合成',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)")
        .unwrap();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    assert!(avatar::create(&tx, "other", 42, now).is_err());
    let first = avatar::create(&tx, "owner", 42, now).unwrap();
    let second = avatar::create(&tx, "owner", 42, now).unwrap();
    assert_eq!(first["task_id"], second["task_id"]);
    let claim = lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .unwrap();
    let work = avatar::open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    assert_eq!(work.role_id, 42);
    let url = "t2-asset://synthetic";
    let view = avatar::settle(&tx, "owner", &claim, 42, now, |tx| {
        tx.execute(
            "UPDATE role_character SET role_name='已应用' WHERE role_id=42",
            [],
        )?;
        Ok(avatar::Outcome::Succeeded {
            avatar_url: url,
            result: &Value::Null,
        })
    })
    .unwrap();
    assert_eq!(view["state"], "succeeded");
    assert_eq!(view["avatar_url"], url);
    assert!(avatar::settle(&tx, "owner", &claim, 42, now, |_| panic!("stale apply")).is_err());
    tx.commit().unwrap();
    assert_eq!(
        db.query_row(
            "SELECT role_name FROM role_character WHERE role_id=42",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "已应用"
    );
}

#[test]
fn regeneration_uses_only_selected_field_and_binds_the_result_to_the_draft() {
    let mut db = fixture();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let request = json!({"name":"合成","regenerate_field":"world_setting",
        "regeneration_context":{"revision":"edit-2","background":"用户修改的背景","field_value":""}});
    let tx = db.transaction().unwrap();
    create(&tx, "owner", Kind::Profile, &request, now).unwrap();
    let claim = lease::claim(&tx, "owner", LANE, now, ttl).unwrap().unwrap();
    let work = open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    assert_eq!(work.shards.len(), 1);
    assert_eq!(work.shards[0].key, "world_setting");
    let messages = generation::messages(Kind::Profile, "world_setting", &request, &[]).unwrap();
    assert!(messages[1]["content"]
        .as_str()
        .unwrap()
        .contains("用户修改的背景"));
    let raw = r#"{"candidates":[{"content":"修订设定","summary":"设定摘要"}]}"#;
    let output = generation::parse_shard(Kind::Profile, "world_setting", &request, raw).unwrap();
    record_shard(
        &tx,
        "owner",
        &claim,
        "world_setting",
        ShardUpdate::Succeeded(&output),
        now,
        ttl,
    )
    .unwrap();
    let work = read_work(&tx, "owner", &claim.key).unwrap();
    let result = generation::result(&work).unwrap();
    assert_eq!(result["data"]["value"], "修订设定");
    assert_eq!(result["data"]["regeneration_revision"], "edit-2");
    assert_eq!(
        result["data"]["background_context_sha256"]
            .as_str()
            .unwrap()
            .len(),
        64
    );
}

#[test]
fn single_memory_rejects_duplicates_of_the_current_candidates() {
    let request = json!({"single":true,"existing_memories":[{"content":"已在候选中"}]});
    let raw = r#"{"memory_candidates":[{"content":"已在候选中","display_title":"旧候选","tags":[]}],"warnings":["重复"]}"#;
    assert!(generation::parse_shard(Kind::Memory, "memory", &request, raw).is_err());
    let raw = r#"{"memory_candidates":[{"content":"另一条记忆","display_title":"新候选","tags":[]}],"warnings":[]}"#;
    let output = generation::parse_shard(Kind::Memory, "memory", &request, raw).unwrap();
    assert_eq!(output["memory_candidates"][0]["content"], "另一条记忆");
}

#[test]
fn shard_parse_reasons_use_completion_structure() {
    use generation::ParseReason::*;

    let wrapped = |content: Value| json!({"choices":[{"message":{"content":content}}]});
    let part = "a".repeat(128 * 1024);
    for (response, reason, code) in [
        (
            json!({"error":{"message":"no channel"}}),
            MissingChoices,
            "missing_choices",
        ),
        (json!({"choices":[]}), MissingChoices, "missing_choices"),
        (wrapped(json!(" \n")), EmptyContent, "empty_content"),
        (
            wrapped(json!([{"type":"image","text":"not assistant text"}])),
            EmptyContent,
            "empty_content",
        ),
        (
            wrapped(json!("a".repeat(256 * 1024 + 1))),
            PayloadTooLarge,
            "payload_too_large",
        ),
        (
            wrapped(
                json!([{"type":"text","text":part}, {"type":"text","text":format!("{part}a")} ]),
            ),
            PayloadTooLarge,
            "payload_too_large",
        ),
        (
            wrapped(json!("model_not_found: arbitrary provider text")),
            InvalidJson,
            "invalid_json",
        ),
        (
            wrapped(json!(r#"{"error":"model_not_found"}"#)),
            MissingRequiredFields,
            "missing_required_fields",
        ),
        (
            wrapped(json!("[]")),
            MissingRequiredFields,
            "missing_required_fields",
        ),
    ] {
        let actual =
            generation::parse_shard_response(Kind::Profile, "background", &json!({}), &response);
        assert_eq!(actual, Err(reason));
        assert_eq!(json!(reason), code);
    }

    let raw = r#"{"candidates":["背景设定"]}"#;
    let blocks = wrapped(json!([
        {"type":"text","text":"{\"candidates\":["},
        {"type":"image","text":"ignored"},
        {"type":"text","text":"\"背景设定\"]}"}
    ]));
    let parse = |response| {
        generation::parse_shard_response(Kind::Profile, "background", &json!({}), response)
    };
    assert_eq!(
        parse(&blocks).unwrap(),
        parse(&wrapped(json!(raw))).unwrap()
    );
}

#[test]
fn workshop_recovery_and_task_center_project_only_safe_diagnostics() {
    let mut db = fixture();
    let now = Timestamp::new(1_000, 0).unwrap();
    let tx = db.transaction().unwrap();
    for kind in [Kind::Profile, Kind::Memory] {
        let task = create(&tx, "owner", kind, &json!({"name":"合成"}), now).unwrap();
        let id = task["task_id"].as_str().unwrap();
        let assert_failure = |error: Value, title, detail, diagnostic: Value| {
            tx.execute(
                "UPDATE workshop_task SET state='failed',error_json=?1 WHERE task_id=?2",
                params![error.to_string(), id],
            )
            .unwrap();
            let item = crate::storage::task_center::workshop_item(&tx, "owner", id).unwrap();
            assert_eq!(item["status_message"], title);
            assert_eq!(item["error_code"], error["error_code"]);
            assert_eq!(item["error_detail"], detail);
            let recovered = recovery(&tx, "owner", id, now).unwrap();
            assert_eq!(recovered["error_detail"], detail);
            assert_eq!(recovered["error_diagnostic"], diagnostic);
        };
        assert_failure(
            json!({"error_code":"WS-3012","diagnostic":{"parse_reason":"invalid_json","raw_body":"secret"}}),
            "模型输出格式异常，未能保存候选",
            "WS-3012 · invalid_json",
            json!({"parse_reason":"invalid_json"}),
        );
        let diagnostic = json!({"stage":"provider_model_not_found","http_status":503,
            "provider_error_code":"model_not_found","model_name":"vendor/model"});
        assert_failure(
            json!({"error_code":"WS-3011","error_message":"pasted provider body","diagnostic":diagnostic}),
            "配置的模型不可用或已下线",
            "WS-3011 · provider_model_not_found · HTTP 503 · model_not_found · model=vendor/model",
            diagnostic,
        );
        assert_failure(
            json!({"error_code":"WS-3011","diagnostic":{"stage":"secret","provider_error_code":"secret",
                "model_name":"secret with spaces","http_status":999,"parse_reason":"secret"}}),
            "官方模型请求未成功",
            "WS-3011",
            Value::Null,
        );
    }
}

#[test]
fn avatar_job_cannot_overwrite_a_manually_updated_portrait() {
    let mut db = fixture();
    db.execute_batch("INSERT INTO role_character(id,owner_user_id,role_id,role_name,base_valence,base_arousal,base_control,base_trust,
              base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,created_at,updated_at)
             VALUES (3,'owner',42,'合成',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)")
        .unwrap();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    avatar::create(&tx, "owner", 42, now).unwrap();
    let claim = lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .unwrap();
    avatar::open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    tx.execute("INSERT INTO role_config(owner_user_id,role_id,avatar_url,media_revision,created_at,updated_at) VALUES ('owner',42,'manual',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)", []).unwrap();
    let view = avatar::settle(&tx, "owner", &claim, 42, now, |_| {
        panic!("stale avatar apply")
    })
    .unwrap();
    assert_eq!(view["state"], "failed");
    assert_eq!(view["error_code"], "AVATAR_STALE_ROLE_MEDIA");
    assert!(lease::claim(&tx, "owner", avatar::LANE, now + ttl, ttl)
        .unwrap()
        .is_none());
}

#[test]
fn avatar_list_only_decodes_receipts_on_the_visible_page() {
    let db = fixture();
    for role_id in 1..=101 {
        db.execute(
            "INSERT INTO role_character (
                owner_user_id, role_id, role_name, base_valence, base_arousal, base_control,
                base_trust, base_distance, base_boundary, valence, arousal, control, trust,
                distance, boundary, created_at, updated_at
             ) VALUES ('owner', ?1, '合成角色', 0, .5, .5, .5, .5, .5, 0, .5, .5, .5,
                .5, .5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
            [role_id],
        )
        .unwrap();
        let result = if role_id == 1 { "invalid_json" } else { "{}" };
        db.execute(
            "INSERT INTO avatar_generation_task (
                owner_user_id, task_id, role_id, queue_scope, state, phase, result_json,
                attempt_count, created_at, updated_at
             ) VALUES ('owner', ?1, ?2, 'local-avatar-v1', 'succeeded', 'done', ?3,
                1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
            rusqlite::params![format!("task-{role_id}"), role_id, result],
        )
        .unwrap();
    }

    let avatar_page = avatar::list(&db, "owner", None).unwrap();
    assert_eq!(avatar_page.len(), 100);
    assert_eq!(avatar_page[0]["task_id"], "task-101");
    assert_eq!(avatar_page[99]["task_id"], "task-2");
    assert!(avatar::list(&db, "owner", Some(1)).is_err());
    assert!(avatar::list(&db, "other", None).unwrap().is_empty());
}

#[test]
fn avatar_retry_requires_latest_owned_failure_with_confirmed_outcome() {
    let mut db = fixture();
    db.execute_batch("INSERT INTO role_character(id,owner_user_id,role_id,role_name,base_valence,base_arousal,base_control,base_trust,
              base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,created_at,updated_at)
             VALUES (3,'owner',42,'合成',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)")
        .unwrap();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    let initial = avatar::create(&tx, "owner", 42, now).unwrap();
    let initial_id = initial["task_id"].as_str().unwrap();
    let claim = lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .unwrap();
    avatar::open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    avatar::settle(&tx, "owner", &claim, 42, now, |_| {
        Ok(avatar::Outcome::Failed {
            code: "AVATAR_GENERATION_FAILED",
            message: "private-provider-detail",
        })
    })
    .unwrap();
    let item = crate::storage::task_center::avatar_item(&tx, "owner", initial_id).unwrap();
    assert_eq!(item["can_retry"], true);
    assert!(!item.to_string().contains("private-provider-detail"));
    assert!(avatar::retry(&tx, "other", initial_id, now).is_err());
    let replacement = avatar::retry(&tx, "owner", initial_id, now).unwrap();
    let replacement_id = replacement["task_id"].as_str().unwrap();
    assert_ne!(replacement_id, initial_id);
    assert_eq!(
        avatar::list(&tx, "owner", Some(42)).unwrap(),
        vec![replacement.clone()]
    );
    assert_eq!(
        avatar::list(&tx, "owner", None).unwrap(),
        vec![avatar::read(&tx, "owner", replacement_id).unwrap()]
    );
    assert!(avatar::list(&tx, "other", None).unwrap().is_empty());
    assert!(avatar::list(&tx, "owner", Some(43)).unwrap().is_empty());
    assert!(matches!(
        avatar::retry(&tx, "owner", initial_id, now),
        Err(T2Error::LocalRoleConflict)
    ));

    let claim = lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .unwrap();
    avatar::open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    // A lookup 404 defers the current avatar rather than opening a new model ID.
    claim
        .retry(&tx, "owner", now, now + SignedDuration::from_secs(2))
        .unwrap();
    assert!(lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .is_none());
    let now = now + SignedDuration::from_secs(2);
    let resumed = lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .unwrap();
    assert_eq!(resumed.key, claim.key);
    assert!(claim.verify(&tx, "owner", now).is_err());
    let claim = resumed;
    avatar::open_claim(&tx, "owner", &claim, now, ttl).unwrap();

    avatar::settle(&tx, "owner", &claim, 42, now, |_| {
        Ok(avatar::Outcome::Failed {
            code: "AVATAR_UPSTREAM_UNKNOWN",
            message: "private-upstream-detail",
        })
    })
    .unwrap();
    let item = crate::storage::task_center::avatar_item(&tx, "owner", &claim.key).unwrap();
    assert_eq!(item["can_retry"], false);
    assert_eq!(item["error_code"], "AVATAR_UPSTREAM_UNKNOWN");
    assert!(matches!(
        avatar::retry(&tx, "owner", &claim.key, now),
        Err(T2Error::LocalRoleConflict)
    ));
    assert!(lease::claim(&tx, "owner", avatar::LANE, now, ttl)
        .unwrap()
        .is_none());
}

#[test]
fn recovery_is_read_only_and_projects_partial_owned_candidates() {
    let mut db = fixture();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    let created = create(
        &tx, "owner", Kind::Profile,
        &json!({"name":"合成角色","source_work":"合成作品","skip_search":true,"private_key":"secret"}),
        now,
    ).unwrap();
    let id = created["task_id"].as_str().unwrap();
    let claim = lease::claim(&tx, "owner", LANE, now, ttl).unwrap().unwrap();
    open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    save_sources(
        &tx,
        "owner",
        &claim,
        &[json!({"secret":"source snippet"})],
        now.as_millisecond(),
        now,
    )
    .unwrap();
    record_shard(
        &tx,
        "owner",
        &claim,
        "background",
        ShardUpdate::Succeeded(&json!([{"content":"已完成的背景","summary":"摘要"}])),
        now,
        ttl,
    )
    .unwrap();

    let recovered = recovery(&tx, "owner", id, now).unwrap();
    assert_eq!(recovered["input"]["name"], "合成角色");
    assert_eq!(recovered["state"], "running");
    assert_eq!(
        recovered["profile"]["candidates_by_field"]["background"],
        json!(["已完成的背景"])
    );
    assert_eq!(recovered["skip_search"], true);
    assert!(!recovered.to_string().contains("secret"));
    assert!(recovery(&tx, "other", id, now).is_err());
    let count: i64 = tx
        .query_row("SELECT count(*) FROM local_runtime_job", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn field_recovery_keeps_edited_context_and_reads_only_the_linked_prior_profile() {
    let mut db = fixture();
    let now = Timestamp::new(1_000, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let tx = db.transaction().unwrap();
    let prior = create(
        &tx,
        "owner",
        Kind::Profile,
        &json!({"name":"合成","source_work":"同一作品","immersion":true}),
        now,
    )
    .unwrap();
    let claim = lease::claim(&tx, "owner", LANE, now, ttl).unwrap().unwrap();
    let work = open_claim(&tx, "owner", &claim, now, ttl).unwrap();
    for shard in work.shards {
        let content = json!([{"content":shard.key, "summary":"原摘要"}]);
        record_shard(
            &tx,
            "owner",
            &claim,
            &shard.key,
            ShardUpdate::Succeeded(&content),
            now,
            ttl,
        )
        .unwrap();
    }
    let result = generation::result(&read_work(&tx, "owner", &claim.key).unwrap()).unwrap();
    settle(&tx, "owner", &claim, Ok(&result), &[], now).unwrap();

    let later = now + SignedDuration::from_secs(1);
    let child_request = json!({"name":"合成","source_work":"同一作品","immersion":true,
        "source_profile_task_id":prior["task_id"], "regenerate_field":"world_setting",
        "regeneration_context":{"background":"","field_value":"手动改过的设定","revision":"draft-1"}});
    let child = create(&tx, "owner", Kind::Profile, &child_request, later).unwrap();
    let child_id = child["task_id"].as_str().unwrap();
    let pending = recovery(&tx, "owner", child_id, later).unwrap();
    let candidates = &pending["profile"]["candidates_by_field"];
    assert_eq!(candidates["background"], json!([]));
    assert_eq!(candidates["world_setting"], json!(["手动改过的设定"]));
    assert_eq!(candidates["speech_pattern"], json!(["speech_pattern"]));
    assert_eq!(pending["regeneration_context"]["revision"], "draft-1");
    assert_eq!(pending["source_profile_task_id"], prior["task_id"]);

    let mut mismatched = child_request;
    mismatched["immersion"] = json!(false);
    let other = create(&tx, "owner", Kind::Profile, &mismatched, later).unwrap();
    let recovered = recovery(&tx, "owner", other["task_id"].as_str().unwrap(), later).unwrap();
    assert_eq!(
        recovered["profile"]["candidates_by_field"]["speech_pattern"],
        json!([])
    );
    assert_eq!(
        recovered["profile"]["warnings"][0]["code"],
        "RECOVERY_CHAIN_INCOMPLETE"
    );
}

fn parse_memory_output(value: &Value) -> Value {
    generation::parse_shard(Kind::Memory, "memory", &json!({}), &value.to_string()).unwrap()
}

#[test]
fn memory_generation_caps_seed_tags_without_discarding_valid_candidates() {
    let candidates: Vec<_> = (0..10)
        .map(|i| {
            json!({
                "display_title": format!("标题 {i}"),
                "content": format!("记忆 {i}"),
                "tags": []
            })
        })
        .collect();
    let raw = json!({
        "memory_candidates": candidates,
        "seed_tags": (0..12).map(|i| format!("种子 {i}")).collect::<Vec<_>>()
    });
    let normalized = parse_memory_output(&raw);
    assert_eq!(
        normalized["memory_candidates"].as_array().unwrap().len(),
        10
    );
    assert_eq!(normalized["seed_tags"].as_array().unwrap().len(), 10);
    assert_eq!(normalized["seed_tags"][9], "种子 9");
    let messages = generation::messages(Kind::Memory, "memory", &json!({}), &[]).unwrap();
    assert!(messages[0]["content"].as_str().unwrap().contains(
        "memory_candidates 最多 12 条，seed_tags 最多 10 个，每条候选的 tags 最多 8 个。"
    ));
}

#[test]
fn memory_generation_skips_invalid_items_and_normalizes_unicode_before_deduplication() {
    let long_content = "忆".repeat(4000);
    let long_tag = "签".repeat(80);
    let mut candidates = vec![
        json!(null),
        json!({"content":42}),
        json!({"content":" \n "}),
        json!({
            "content": format!("  {long_content}甲  "),
            "tags": [
                null, " ", format!(" {long_tag}甲 "), format!("{long_tag}乙"),
                " 一 ", "一", "二", "三", "四", "五", "六", "七", "八", "九"
            ]
        }),
        json!({"content":format!("{long_content}乙")}),
    ];
    candidates.extend((0..10).map(|i| {
        json!({
            "content": format!("  短记忆 {i}  "),
            "display_title": "题".repeat(140),
            "tags": false
        })
    }));
    assert_eq!(candidates.len(), 15);
    let mut raw = json!({"memory_candidates":candidates});
    let normalized = parse_memory_output(&raw);
    let memories = normalized["memory_candidates"].as_array().unwrap();
    assert_eq!(memories.len(), 11);
    assert_eq!(memories[0]["content"], long_content);
    assert_eq!(memories[0]["display_title"], "忆".repeat(24));
    assert_eq!(
        memories[0]["tags"],
        json!([long_tag, "一", "二", "三", "四", "五", "六", "七"])
    );
    assert_eq!(memories[1]["content"], "短记忆 0");
    assert_eq!(memories[1]["display_title"], "题".repeat(128));
    assert_eq!(memories[1]["tags"], json!([]));
    assert_eq!(normalized["seed_tags"], json!([]));
    for seed_tags in [Value::Null, json!("种子")] {
        raw["seed_tags"] = seed_tags;
        assert_eq!(parse_memory_output(&raw)["seed_tags"], json!([]));
    }
}

#[test]
fn memory_generation_stops_at_twelve_valid_candidates_and_preserves_warning_rules() {
    let mut candidates: Vec<_> = (0..14)
        .map(|i| json!({"content":format!("记忆 {i}")}))
        .collect();
    candidates.insert(4, json!({"content":" \n "}));
    assert_eq!(candidates.len(), 15);
    let normalized = parse_memory_output(&json!({
        "memory_candidates":candidates,
        "seed_tags":[null," "," 甲 ","甲","乙",42]
    }));
    let contents: Vec<_> = normalized["memory_candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["content"].as_str().unwrap())
        .collect();
    assert_eq!(
        contents,
        (0..12).map(|i| format!("记忆 {i}")).collect::<Vec<_>>()
    );
    assert_eq!(normalized["seed_tags"], json!(["甲", "乙"]));
    assert_eq!(
        parse_memory_output(&json!({"memory_candidates":[],"warnings":["资料不足"]}))
            ["memory_candidates"],
        json!([])
    );
    for raw in [
        json!({"memory_candidates":{}}),
        json!({"memory_candidates":[null]}),
    ] {
        assert!(
            generation::parse_shard(Kind::Memory, "memory", &json!({}), &raw.to_string()).is_err()
        );
    }
    let long_content = "忆".repeat(4000);
    let request = json!({"single":true,"existing_memories":[{"content":long_content}]});
    let duplicate = json!({
        "memory_candidates": [{"content": format!(" {long_content}多余")}],
        "warnings": ["重复"]
    });
    assert!(
        generation::parse_shard(Kind::Memory, "memory", &request, &duplicate.to_string()).is_err()
    );
    let single = generation::parse_shard(
        Kind::Memory,
        "memory",
        &json!({"single":true}),
        &json!({"memory_candidates":[{"content":"甲"},{"content":"乙"}],"seed_tags":["种子"]})
            .to_string(),
    )
    .unwrap();
    assert_eq!(single["memory_candidates"].as_array().unwrap().len(), 1);
    assert_eq!(single["seed_tags"], json!([]));
}

#[test]
fn profile_generation_truncates_unicode_and_defaults_missing_or_invalid_event_deltas() {
    let limit = crate::role_assets::profile_text_limit("background").unwrap();
    let background = "背".repeat(limit + 5);
    let raw = json!({"candidates": [null, {"content": " "}, {
        "content": format!("  {background}  "),
        "summary": "摘".repeat(200)
    }]});
    let output =
        generation::parse_shard(Kind::Profile, "background", &json!({}), &raw.to_string()).unwrap();
    assert_eq!(output[0]["content"], "背".repeat(limit));
    assert_eq!(output[0]["summary"], "摘".repeat(160));
    let long_name = "英".repeat(130);
    let mut raw = json!({
        "base_values": {"valence": -5, "trust": 2},
        "role_name_en": format!("  {long_name}  ")
    });
    let expected =
        generation::parse_shard(Kind::Profile, "personality", &json!({}), &raw.to_string())
            .unwrap();
    assert_eq!(expected["role_name_en"], "英".repeat(120));
    assert_eq!(expected["base_values"]["valence"], -1.0);
    assert_eq!(expected["base_values"]["trust"], 1.0);
    assert_eq!(expected["event_deltas"].as_array().unwrap().len(), 10);
    assert_eq!(expected["event_deltas"][0]["valence"], 0.15);
    for deltas in [json!(null), json!({}), json!(42)] {
        raw["event_deltas"] = deltas;
        assert_eq!(
            generation::parse_shard(Kind::Profile, "personality", &json!({}), &raw.to_string())
                .unwrap(),
            expected
        );
    }
    assert!(generation::parse_shard(
        Kind::Profile,
        "personality",
        &json!({}),
        r#"{"base_values":[]}"#
    )
    .is_err());
}

#[test]
fn normalized_generation_outputs_round_trip_through_workshop_role_creation() {
    use crate::{
        role_assets::RoleAssets, AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp,
    };
    let root =
        std::env::temp_dir().join(format!("t2-normalized-workshop-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "normalized-owner").unwrap();
    let gate = AccountGate::default();
    let stamp = SessionStamp::new(scope.clone(), 1);
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    {
        let db = AccountDb::open(&root, scope).unwrap();
        let assets = RoleAssets::new(&db, &gate, &stamp);
        let long_content = "忆".repeat(4100);
        let long_tag = "签".repeat(90);
        let tags: Vec<_> = (0..10).map(|i| format!("{i}{long_tag}")).collect();
        let mut candidates: Vec<_> = (0..14)
            .map(|i| json!({"content": format!("{i}{long_content}"), "tags": tags}))
            .collect();
        candidates.insert(4, json!({"content":" \n "}));
        let memories = parse_memory_output(&json!({
            "memory_candidates": candidates,
            "seed_tags": (0..12).map(|i| format!("标签 {i}")).collect::<Vec<_>>()
        }));
        let mut payload = generation::parse_shard(
            Kind::Profile,
            "personality",
            &json!({}),
            &json!({"base_values":{},"role_name_en":"A".repeat(130)}).to_string(),
        )
        .unwrap();
        payload["name"] = json!("容错角色");
        payload["source_work"] = json!("测试作品");
        payload["creation_token"] = json!("normalized-generation");
        payload["selected_memories"] = memories["memory_candidates"].clone();
        payload["seed_tags"] = memories["seed_tags"].clone();
        for field in generation::FIELDS {
            let limit = crate::role_assets::profile_text_limit(field).unwrap();
            let normalized = generation::parse_shard(
                Kind::Profile,
                field,
                &json!({}),
                &json!({"candidates":[{"content":format!("  {}  ","设".repeat(limit + 10))}]})
                    .to_string(),
            )
            .unwrap();
            payload["profile"][field] = normalized[0]["content"].clone();
        }
        let created = assets.create_workshop_role(&payload).unwrap();
        let id = created["character_id"].as_i64().unwrap();
        let card = assets.export_card(id).unwrap();
        assert_eq!(card["role_name_en"], "A".repeat(120));
        assert_eq!(card["initial_memories"].as_array().unwrap().len(), 12);
        assert_eq!(
            card["initial_memories"][0]["title"],
            format!("0{}", "忆".repeat(23))
        );
        assert_eq!(card["tags"], memories["seed_tags"]);
        for (index, memory) in card["initial_memories"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            assert_eq!(
                memory["content"],
                memories["memory_candidates"][index]["content"]
            );
            assert_eq!(memory["tags"], memories["memory_candidates"][index]["tags"]);
        }
        for field in generation::FIELDS {
            assert_eq!(card["profile"][field], payload["profile"][field]);
        }
        assert_eq!(
            assets.role_config(id).unwrap()["event_deltas"][0]["valence"],
            0.15
        );
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn extra_tags_and_duplicate_items_cannot_drop_distinct_workshop_memories() {
    for count in [1, 2, 9, 10, 11, 12, 13, 25] {
        let contents: Vec<_> = (0..count).map(|i| format!("候选 {i}🌱")).collect();
        for tag_count in 0..=24 {
            let tags: Vec<_> = (0..tag_count).map(|i| format!(" 标签{i} ")).collect();
            let mut raw = vec![Value::Null];
            for text in &contents {
                let row = json!({"content":text,"tags":tags});
                raw.extend([row.clone(), json!({"content":"   "}), row]);
            }
            let normalized =
                parse_memory_output(&json!({"memory_candidates":raw,"seed_tags":tags}));
            let rows = normalized["memory_candidates"].as_array().unwrap();
            let expected: Vec<_> = contents.iter().take(12).map(String::as_str).collect();
            assert_eq!(
                rows.iter()
                    .map(|row| row["content"].as_str().unwrap())
                    .collect::<Vec<_>>(),
                expected
            );
            let limit_tags = |limit| {
                (0..tag_count.min(limit))
                    .map(|i| format!("标签{i}"))
                    .collect::<Vec<_>>()
            };
            assert_eq!(normalized["seed_tags"], json!(limit_tags(10)));
            assert!(rows.iter().all(|row| row["tags"] == json!(limit_tags(8))));
        }
    }
}

#[test]
fn shared_rules_sqlite_avatar_cancellation() {
    let mut db = fixture();
    db.execute_batch(
        "INSERT INTO role_character(id,owner_user_id,role_id,role_name,base_valence,base_arousal,base_control,base_trust,
              base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,created_at,updated_at)
         VALUES (3,'owner',42,'合成',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
    ).unwrap();
    let tx = db.transaction().unwrap();
    let now = Timestamp::new(1000, 0).unwrap();
    let mut observed = Vec::new();
    for (source, state, expected) in [
        ("platform", "ready", "cancel_unsent"),
        ("platform", "awaiting_status", "cancel_sync"),
        ("custom", "awaiting_status", "cancel_sent"),
    ] {
        let task = avatar::create(&tx, "owner", 42, now).unwrap();
        let id = task["task_id"].as_str().unwrap();
        let route = json!({"purpose":"image","source":source,"route_epoch":1,
            "connection_id":null,"connection_revision":null,"model":"fixture",
            "thinking":false,"allows_platform_fallback":false});
        tx.execute(
            "INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at)
             VALUES(?1,'image',?2,?3,?4,CURRENT_TIMESTAMP)",
            params![id, source, route.to_string(), state],
        ).unwrap();
        assert!(avatar::cancel(&tx, "other", id, now).is_err());
        let cancelled = avatar::cancel(&tx, "owner", id, now).unwrap();
        assert_eq!(cancelled["state"], "cancelled");
        assert_eq!(cancelled["phase"], expected);
        assert_eq!(avatar::cancel(&tx, "owner", id, now).unwrap(), cancelled);
        observed.push(cancelled["phase"].clone());
    }
    println!("SHARED_RULES client-avatar-cancellation: {}", json!(observed));
}
