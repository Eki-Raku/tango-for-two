use jiff::SignedDuration;
use rusqlite::{params, Connection};
use serde_json::json;
use t2_core::runtime::clock::ClockSample;
use t2_core::{
    life::{
        consolidation_snapshot, contact_preferences, delivered_contacts_since, diary_snapshot,
        read_diary_entry, save_consolidation, save_contact_preferences, save_diary, save_sharing,
        sharing_status, submit_proactive_feedback, CALENDAR_LANE,
    },
    runtime::{clock::BusinessClock, lease},
    storage::{local_chat, task_center},
};

fn fixture_time() -> jiff::Timestamp {
    jiff::civil::DateTime::new(2026, 11, 14, 8, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap()
}

fn setup_db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    t2_core::storage::fts5::register_cjk_unigram_function(&db).unwrap();
    db.execute_batch(include_str!("../src/storage/schema.sql"))
        .unwrap();
    db.execute_batch(include_str!("../src/storage/shared_game_schema.sql"))
        .unwrap();
    db.execute_batch(
        "INSERT INTO role_character(owner_user_id, role_id, role_name, base_valence, base_arousal,
           base_control, base_trust, base_distance, base_boundary, valence, arousal, control,
           trust, distance, boundary, created_at, updated_at)
         VALUES ('owner', 1, '测试角色', 0, .5, .5, .5, .5, .5, 0, .5, .5, .5, .5, .5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
         INSERT INTO chat_chapter(id, user_id, role_id, lineage_id, title, status, active_marker, created_at, updated_at)
         VALUES (1, 'owner', 1, 'lin-1', '第一章', 'active', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);",
    )
    .unwrap();
    db
}

#[test]
fn business_clock_applies_the_offset_only_when_simulation_is_enabled() {
    let db = setup_db();
    let baseline = jiff::civil::DateTime::new(2026, 11, 14, 8, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    db.execute(
        "INSERT INTO system_settings(owner_user_id, key, value, is_encrypted, updated_at)
         VALUES ('owner', 'development_clock.account.v1', '{\"offset_seconds\": 86400}', 0, CURRENT_TIMESTAMP)",
        [],
    )
    .unwrap();

    for (simulate, offset) in [
        (false, SignedDuration::ZERO),
        (true, SignedDuration::from_hours(24)),
    ] {
        let resolved = BusinessClock::for_account(&db, "owner", simulate)
            .unwrap()
            .business_utc(baseline);
        assert_eq!(resolved, Some(baseline + offset));
    }
}

#[test]
fn forgotten_diary_regenerates_and_read_diary_entry_and_fenced_consolidation_work() {
    let mut db = setup_db();
    let now_ts = fixture_time().as_second() as f64;
    db.execute(
        "INSERT INTO chat_history(user_id, role_id, chapter_id, message, role, channel, timestamp, vector_status, memory_eligible, created_at, updated_at)
         VALUES ('owner', 1, 1, '今天喝了乌龙茶，心情很好。', 'user', 'web', ?1, 0, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        params![now_ts - 60.0],
    )
    .unwrap();
    db.execute(
        "INSERT INTO chat_history(user_id, role_id, chapter_id, message, role, channel, timestamp, vector_status, memory_eligible, created_at, updated_at)
         VALUES ('owner', 1, 1, '听起来很惬意呢。', 'assistant', 'web', ?1, 0, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        params![now_ts - 30.0],
    )
    .unwrap();

    let tx = db.transaction().unwrap();
    let snap = diary_snapshot(&tx, "owner", 1, &json!({})).unwrap();
    let first = save_diary(&tx, "owner", 1, &snap, "初版日记正文").unwrap();
    let diary_id = first["diary_id"].as_i64().unwrap();
    assert_eq!(
        read_diary_entry(&tx, "owner", diary_id).unwrap()["content"],
        "初版日记正文"
    );

    // Simulate user forgetting/archiving the diary along with lingering vector/tombstone rows.
    let prev_rev_id: String = tx
        .query_row(
            "SELECT current_revision_id FROM memory_record WHERE id=?1",
            [diary_id],
            |r| r.get(0),
        )
        .unwrap();
    tx.execute(
        "UPDATE memory_record SET metadata_json='{\"forgotten_by_user\":true}', is_archived=1, validity_status='forgotten' WHERE id=?1",
        [diary_id],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO memory_tombstone(owner_user_id, role_id, lineage_id, timeline_scope, semantic_fingerprint,
           source_memory_ids, suppression_identities, suppression_generation, reason_code, user_confirmed, created_at, updated_at)
         VALUES ('owner', 1, 'lin-1', 'account_role', 'hash-diary', json_array(?1), '[]', 1, 'forget', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        params![diary_id],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO t2_memory_vector(id, namespace, owner_user_id, role_id, lineage_id, memory_record_id,
           memory_revision_id, memory_revision_no, memory_type, embedding_model, embedding_dimension, distance_metric, embedding, text_content)
         VALUES ('vec-diary-1', 'memory', 'owner', 1, 'lin-1', ?1, ?2, 1, 'diary', 'm', 2, 'cosine', X'0000803F00000000', '')",
        params![diary_id, prev_rev_id],
    )
    .unwrap();

    let second = save_diary(&tx, "owner", 1, &snap, "重新生成后的日记").unwrap();
    assert_eq!(second["diary_id"].as_i64(), Some(diary_id));
    assert_eq!(
        read_diary_entry(&tx, "owner", diary_id).unwrap()["content"],
        "重新生成后的日记"
    );

    let (metadata_json, archived, status): (Option<String>, i64, String) = tx
        .query_row(
            "SELECT metadata_json, is_archived, validity_status FROM memory_record WHERE id=?1",
            [diary_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert!(metadata_json
        .as_deref()
        .is_none_or(|s| !s.contains("forgotten_by_user")));
    assert_eq!((archived, status.as_str()), (0, "active"));

    let prev_rev_status: String = tx
        .query_row(
            "SELECT validity_status FROM memory_revision WHERE revision_id=?1",
            [prev_rev_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(prev_rev_status, "superseded");

    let tombstone_left: i64 = tx
        .query_row(
            "SELECT count(*) FROM memory_tombstone WHERE owner_user_id='owner'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let vector_left: i64 = tx
        .query_row(
            "SELECT count(*) FROM t2_memory_vector WHERE owner_user_id='owner' AND memory_record_id=?1",
            [diary_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tombstone_left, 0);
    assert_eq!(vector_left, 0);

    // Fenced + prose-wrapped JSON output for consolidation should parse cleanly.
    let csnap = consolidation_snapshot(&tx, "owner", 1).unwrap();
    let saved = save_consolidation(
        &tx,
        "owner",
        1,
        &csnap,
        "整理结果如下：\n```json\n[\"用户今天喝了乌龙茶，心情不错。\"]\n```",
    )
    .unwrap();
    assert_eq!(saved["status"], "completed");
    assert_eq!(saved["short_term"], 1);
    tx.commit().unwrap();
}

#[test]
fn saved_proactive_contact_remains_readable_and_accepts_feedback() {
    let mut db = setup_db();
    let now = fixture_time();
    let now_ts = now.as_millisecond() as f64 / 1000.0;
    let tx = db.transaction().unwrap();
    tx.execute(
        "INSERT INTO memory_record(id, user_id, role_id, lineage_id, memory_type, memory_key, memory_kind, perspective,
           validity_status, current_revision_no, current_revision_id, content, importance, confidence, emotional_intensity,
           recurrence_count, access_count, is_archived, is_seed, metadata_json, created_at, updated_at)
         VALUES (77, 'owner', 1, 'lin-1', 'episodic', 'ep-77', 'fact', 'user', 'active', 1, 'rev-77-1', '周末想去山里徒步', 0.8, 0.7, 0, 0, 0, 0, 1, '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        [],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO memory_revision(revision_id, owner_user_id, role_id, lineage_id, memory_record_id, revision_no,
           operation, validity_status, memory_kind, perspective, content, importance, confidence, emotional_intensity, occurred_at, created_at, updated_at)
         VALUES ('rev-77-1', 'owner', 1, 'lin-1', 77, 1, 'create', 'active', 'fact', 'user', '周末想去山里徒步', 0.8, 0.7, 0, ?1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        params![now_ts],
    )
    .unwrap();
    save_contact_preferences(
        &tx,
        "owner",
        1,
        &json!({
            "enabled": true,
            "frequency": "low",
            "quiet_hours_enabled": false,
            "quiet_hours_start": "23:00",
            "quiet_hours_end": "07:30"
        }),
    )
    .unwrap();
    save_sharing(
        &tx,
        "owner",
        1,
        &json!({ "lineage_id": "lin-1", "enabled": true }),
    )
    .unwrap();

    assert_eq!(sharing_status(&tx, "owner", 1).unwrap()["effective"], true);
    assert!(save_sharing(
        &tx,
        "owner",
        1,
        &json!({"lineage_id":"other","enabled":false})
    )
    .is_err());

    // An older installation saved the delivery, chat entry and event together.
    tx.execute(
        "INSERT INTO proactive_event(id,user_id,character_id,lineage_id,chapter_id,trigger_type,
         fired_at,completed_at,source_memory_ids,content,held_silence,status,history_id,created_at,updated_at)
         VALUES (11,'owner',1,'lin-1',1,'event_pool',?1,?1,'[77]','周末去徒步吗？',0,
         'fired',21,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [now_ts],
    ).unwrap();
    tx.execute(
        "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,timestamp,
         vector_status,memory_eligible,assistant_turn_id,proactive_event_id,source_type,created_at,updated_at)
         VALUES (21,'owner',1,1,'周末去徒步吗？','assistant','proactive',?1,0,0,
         'proactive:11',11,'proactive_contact',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [now_ts],
    ).unwrap();
    tx.execute(
        "INSERT INTO event_pool_event(user_id,role_id,timeline_id,lineage_id,event_type,topic_category,
         title,priority,status,proactive_event_id,history_id,source,claim_attempts,created_at,updated_at)
         VALUES ('owner',1,1,'lin-1','small_life','daily','日常分享',1,'consumed',11,21,'generated',1,
         CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [],
    ).unwrap();

    let feed = delivered_contacts_since(&tx, "owner", 0, 50).unwrap();
    assert_eq!(feed.as_array().unwrap().len(), 1);
    let proactive_event_id = feed[0]["event_id"].as_i64().unwrap();
    assert_eq!(proactive_event_id, 11);
    assert_eq!(feed[0]["data"]["history_id"], 21);
    assert_eq!(feed[0]["data"]["message"], "周末去徒步吗？");
    assert_eq!(
        delivered_contacts_since(&tx, "owner", 11, 50).unwrap(),
        json!([])
    );
    assert_eq!(
        delivered_contacts_since(&tx, "other", 0, 50).unwrap(),
        json!([])
    );

    let feedback = submit_proactive_feedback(
        &tx,
        "owner",
        &json!({
            "role_id": 1,
            "proactive_event_id": proactive_event_id,
            "chapter_id": 1,
            "action": "less_like_this",
        }),
        now,
    )
    .unwrap();
    assert_eq!(feedback["status"], "applied");
    assert_eq!(feedback["action"], "less_like_this");

    // Suppress source memory, reduce today, and pause actions must all succeed cleanly.
    let suppressed = submit_proactive_feedback(
        &tx,
        "owner",
        &json!({
            "role_id": 1,
            "proactive_event_id": proactive_event_id,
            "chapter_id": 1,
            "action": "suppress_source",
        }),
        now,
    )
    .unwrap();
    assert_eq!(suppressed["affected_source_count"], 1);
    let mem_meta: String = tx
        .query_row(
            "SELECT metadata_json FROM memory_record WHERE id=77",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let mem_meta: serde_json::Value = serde_json::from_str(&mem_meta).unwrap();
    assert_eq!(mem_meta["proactive_source_forbidden"], true);

    // A saved account timezone still determines the end of "reduce today".
    tx.execute(
        "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
         VALUES ('owner','player_timezone','America/New_York',0,CURRENT_TIMESTAMP)",
        [],
    )
    .unwrap();
    let reduced = submit_proactive_feedback(
        &tx,
        "owner",
        &json!({
            "role_id": 1,
            "proactive_event_id": proactive_event_id,
            "chapter_id": 1,
            "action": "reduce_today",
        }),
        now,
    )
    .unwrap();
    assert_eq!(reduced["status"], "applied");
    let next_midnight: jiff::Timestamp = "2026-11-15T05:00:00Z".parse().unwrap();
    assert_eq!(reduced["expires_at"], next_midnight.as_second() as f64);

    let paused = submit_proactive_feedback(
        &tx,
        "owner",
        &json!({
            "role_id": 1,
            "proactive_event_id": proactive_event_id,
            "chapter_id": 1,
            "action": "pause",
        }),
        now,
    )
    .unwrap();
    assert_eq!(paused["status"], "applied");
    let prefs = contact_preferences(&tx, "owner", 1).unwrap();
    assert_eq!(prefs["enabled"], false);
    assert_eq!(sharing_status(&tx, "owner", 1).unwrap()["effective"], false);

    // Chat history must project metadata.event_pool and metadata.proactive_feedback.
    let history = local_chat::history(&tx, "owner", &json!({ "role_id": 1, "limit": 20 })).unwrap();
    let msg = history
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["proactive_event_id"].as_i64() == Some(proactive_event_id))
        .expect("proactive history row must exist");
    assert_eq!(msg["metadata"]["event_pool"]["event_type"], "small_life");
    assert_eq!(
        msg["metadata"]["proactive_feedback"]["less_like_this"],
        true
    );
    assert_eq!(
        msg["metadata"]["proactive_feedback"]["suppress_source"],
        true
    );
    assert_eq!(msg["metadata"]["proactive_feedback"]["reduce_today"], true);
    assert_eq!(msg["metadata"]["proactive_feedback"]["pause"], true);
    let audit_count: i64 = tx
        .query_row(
            "SELECT count(*) FROM proactive_feedback_audit WHERE proactive_event_id=?1 AND status='applied'",
            [proactive_event_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(audit_count, 4);
    tx.execute(
        "UPDATE chat_chapter SET status='archived', active_marker=NULL WHERE id=1",
        [],
    )
    .unwrap();
    assert_eq!(
        delivered_contacts_since(&tx, "owner", 0, 50).unwrap(),
        json!([])
    );
    tx.commit().unwrap();
}

#[test]
fn task_center_includes_embedding_tasks_and_tracks_deleted_memory_trace() {
    let mut db = setup_db();
    let now_ts = fixture_time().as_second() as f64;
    db.execute(
        "INSERT INTO memory_record(id, user_id, role_id, lineage_id, memory_type, memory_key, memory_kind, perspective,
           validity_status, current_revision_no, current_revision_id, content, importance, confidence, emotional_intensity,
           recurrence_count, access_count, is_archived, is_seed, metadata_json, created_at, updated_at)
         VALUES (55, 'owner', 1, 'lin-1', 'long_term', 'sem-55', 'fact', 'user', 'active', 1, 'rev-55-1', '喜欢下雨天听爵士乐', 0.9, 0.8, 0, 0, 0, 0, 1, '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO memory_revision(revision_id, owner_user_id, role_id, lineage_id, memory_record_id, revision_no,
           operation, validity_status, memory_kind, perspective, content, importance, confidence, emotional_intensity, occurred_at, created_at, updated_at)
         VALUES ('rev-55-1', 'owner', 1, 'lin-1', 55, 1, 'create', 'active', 'fact', 'user', '喜欢下雨天听爵士乐', 0.9, 0.8, 0, ?1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        params![now_ts],
    )
    .unwrap();
    let work_items = json!([{
        "memory_record_id": 55,
        "memory_revision_id": "rev-55-1",
        "memory_revision_no": 1,
        "memory_type": "long_term",
        "operation": "upsert",
        "lineage_id": "lin-1",
    }])
    .to_string();
    db.execute(
        "INSERT INTO embedding_task(user_id, task_id, role_id, lineage_id, expected_timeline_id,
           work_items_json, claim_attempts, total_items, completed_items, status, start_time, created_at, updated_at)
         VALUES ('owner', 'emb-task-1', 1, 'lin-1', 1, ?1, 1, 1, 1, 'completed', ?2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        params![work_items, now_ts],
    )
    .unwrap();

    let report =
        local_chat::task_report(&db, "owner", &json!({ "task_type": "embedding" })).unwrap();
    let items = report["tasks"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["task_id"], "emb-task-1");
    assert_eq!(items[0]["task_type"], "embedding");
    assert_eq!(items[0]["status"], "succeeded");

    let trace = task_center::embedding_memories(&db, "owner", 1, "emb-task-1", 0, 50).unwrap();
    let trace_items = trace["items"].as_array().unwrap();
    assert_eq!(trace_items.len(), 1);
    assert_eq!(trace_items[0]["current_state"], "current");

    // Soft-delete memory 55 -> trace must reflect 'deleted' with 'user_forgotten'.
    let tx = db.transaction().unwrap();
    tx.execute(
        "UPDATE memory_record SET metadata_json='{\"forgotten_by_user\":true}', validity_status='forgotten' WHERE id=55",
        [],
    )
    .unwrap();
    tx.commit().unwrap();

    let trace_after =
        task_center::embedding_memories(&db, "owner", 1, "emb-task-1", 0, 50).unwrap();
    let after_item = &trace_after["items"].as_array().unwrap()[0];
    assert_eq!(after_item["current_state"], "deleted");
    assert_eq!(after_item["current_reason"], "user_forgotten");
}

#[test]
fn saved_diary_source_day_includes_a_late_reply_in_its_original_turn() {
    let mut db = setup_db();
    let tx = db.transaction().unwrap();
    let zone = jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区");
    let today = BusinessClock::now_utc_for_account(&tx, "owner")
        .to_zoned(zone.clone())
        .date();
    let midnight = t2_rules::time::first_local_instant(&zone, today.at(0, 0, 0, 0))
        .unwrap()
        .timestamp()
        .as_second() as f64;
    let previous = today.yesterday().unwrap();
    let ack = local_chat::enqueue(&tx, "owner", &json!({
        "role_id":1,"chapter_id":1,"client_operation_id":"late-chat","user_input":"昨晚最后一句",
    }), midnight-30.0).unwrap();
    let target = json!({"target_date":previous});
    let old = diary_snapshot(&tx, "owner", 1, &target).unwrap();
    assert_eq!(old["date"], previous.to_string());
    assert_eq!(old["sources"]["messages"], json!([]));
    assert!(diary_snapshot(
        &tx,
        "owner",
        1,
        &json!({"target_date":today.tomorrow().unwrap()})
    )
    .is_err());
    let claim = local_chat::claim(&tx, "owner", midnight + 1.0)
        .unwrap()
        .unwrap();
    assert_eq!(json!(claim.job_id), ack["job_id"]);
    local_chat::prepare_parts(
        &tx,
        "owner",
        &claim,
        &[local_chat::ReplyPart {
            text: "次日才写回的回复".into(),
            message_type: "text".into(),
            delay_seconds: 0.0,
        }],
        midnight + 2.0,
    )
    .unwrap();
    local_chat::publish_due(&tx, "owner", midnight + 2.0).unwrap();
    let corrected = diary_snapshot(&tx, "owner", 1, &target).unwrap();
    assert_eq!(corrected["sources"]["messages"][0]["text"], "昨晚最后一句");
    assert_eq!(
        corrected["sources"]["messages"][1]["text"],
        "次日才写回的回复"
    );
}

#[test]
fn background_tick_queues_the_current_month_without_page_reads() {
    let mut db = setup_db();
    let tx = db.transaction().unwrap();
    let now = fixture_time();
    let zone = jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区");
    let today = now.to_zoned(zone).date();
    t2_core::life::enqueue_due_calendars(&tx, "owner", ClockSample::at(now)).unwrap();
    let run = lease::claim(
        &tx,
        "owner",
        CALENDAR_LANE,
        now,
        SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let input =
        t2_core::life::calendar_job_input(&tx, "owner", &run, ClockSample::at(now)).unwrap();
    assert_eq!(input["window_start"], today.to_string());
}

#[test]
fn task_center_keeps_shared_diary_results_separate_from_retired_local_jobs() {
    let mut db = setup_db();
    let tx = db.transaction().unwrap();
    let now = fixture_time();
    lease::enqueue(
        &tx,
        "owner",
        lease::Job {
            key: "old-local-diary",
            lane: "diary-background",
            payload: &json!({"role_id":1,"target_date":"2026-11-13"}),
            due: now,
        },
    )
    .unwrap();
    tx.execute(
        "INSERT INTO shared_task_cache(owner_user_id,task_key,kind,state,created_ms,item)
         VALUES ('owner','shared-diary','diary','succeeded',?1,?2)",
        params![
            now.as_millisecond(),
            json!({
                "task_id":"shared-diary", "task_type":"diary", "status":"succeeded",
                "result":{"date":"2026-11-13"}
            })
            .to_string()
        ],
    )
    .unwrap();
    let report =
        |owner| local_chat::task_report(&tx, owner, &json!({"task_type":"diary"})).unwrap();
    let tasks = report("owner");
    assert_eq!(tasks["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(tasks["tasks"][0]["task_id"], "shared-diary");
    assert_eq!(tasks["tasks"][0]["result"]["date"], "2026-11-13");
    assert_eq!(tasks["active_count"], 0);
    assert_eq!(report("other")["tasks"], json!([]));
    assert_eq!(
        task_center::device_task_page(&tx, "owner", None).unwrap()["tasks"],
        json!([])
    );
    assert_eq!(
        tx.query_row(
            "SELECT completed FROM local_runtime_job WHERE job_key='old-local-diary'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn shared_rules_local_schedule_and_stored_preferences() {
    use t2_core::life::{deep_recall_status, normalize_schedule_blocks, save_deep_recall};

    let unknown = json!([{
        "start":"21:30","end":"22:00","activity":"读书",
        "activity_type":"interest","interruptibility":"unknown",
    }]);
    let schedule = normalize_schedule_blocks(&unknown).unwrap();
    assert_eq!(schedule[1]["activity_type"], "unknown");
    assert_eq!(schedule[1]["interruptibility"], "unknown");

    let mut db = setup_db();
    let tx = db.transaction().unwrap();
    let mut results = Vec::new();
    for (encrypted, value, expected) in [
        (0, "{bad", false),
        (0, "null", false),
        (0, r#"{"enabled":true}"#, false),
        (1, r#"{"enabled":true,"revision":"old"}"#, false),
        (0, r#"{"enabled":true,"revision":"old"}"#, true),
    ] {
        tx.execute(
            "INSERT OR REPLACE INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
             VALUES ('owner','deep-recall:1:lin-1',?1,?2,CURRENT_TIMESTAMP),
                    ('someone-else','deep-recall:1:lin-1','{\"enabled\":true,\"revision\":\"other\"}',0,CURRENT_TIMESTAMP)",
            params![value, encrypted],
        ).unwrap();
        let state = deep_recall_status(&tx, "owner", 1).unwrap();
        assert_eq!(state["enabled"], expected);
        if expected {
            assert_eq!(state["revision"], "old");
        }
        results.push(state);
    }
    assert!(save_deep_recall(&tx, "owner", 1,
        &json!({"lineage_id":"old-lineage","enabled":false})).is_err());
    let disabled = save_deep_recall(&tx, "owner", 1,
        &json!({"lineage_id":"lin-1","enabled":false})).unwrap();
    assert_eq!(disabled["enabled"], false);
    assert_eq!(deep_recall_status(&tx, "owner", 1).unwrap(), disabled);
    assert_ne!(disabled["revision"], "old");
    let other: String = tx.query_row(
        "SELECT value FROM system_settings WHERE owner_user_id='someone-else' AND key='deep-recall:1:lin-1'",
        [], |row| row.get(0),
    ).unwrap();
    assert!(other.contains("other"));
    println!("SHARED_RULES client-schedule-and-preferences: {}", json!([schedule, results]));
}
