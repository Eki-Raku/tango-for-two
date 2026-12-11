use super::enqueue::enqueue_due_delay;
use super::*;

const OWNER: &str = "synthetic";
fn fixture() -> Connection {
    let conn = crate::storage::test_db();
    conn.execute_batch("INSERT INTO role_character(owner_user_id,role_id,role_name,base_valence,base_arousal,base_control,
         base_trust,base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,created_at,updated_at)
      VALUES ('synthetic',1,'测试角色',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
      INSERT INTO chat_chapter(id,user_id,role_id,title,status,active_marker,created_at,updated_at)
      VALUES (1,'synthetic',1,'本机','active','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);").unwrap();
    conn
}
fn do_write<T>(conn: &mut Connection, f: impl FnOnce(&Transaction<'_>) -> DomainResult<T>) -> T {
    let tx = conn.transaction().unwrap();
    let result = f(&tx).unwrap();
    tx.commit().unwrap();
    result
}
fn send(operation: &str, text: &str) -> Value {
    json!({"role_id":1,"chapter_id":1,"client_operation_id":operation,"user_input":text})
}
fn part(text: &str, delay_seconds: f64) -> ReplyPart {
    ReplyPart {
        text: text.into(),
        message_type: "text".into(),
        delay_seconds,
    }
}

fn event_types(updates: &Value) -> Vec<&str> {
    updates
        .as_array()
        .unwrap()
        .iter()
        .map(|update| update["event_type"].as_str().unwrap())
        .collect()
}

#[test]
fn account_chat_feed_reports_committed_shared_cursor_without_a_chat_event() {
    use crate::role_assets::shared;

    let mut conn = fixture();
    let feed = |db: &Connection| event_feed(db, OWNER, 0, 0).unwrap();
    assert_eq!(feed(&conn), json!({"chat":[],"proactive":[],"sharedPosition":null}));
    do_write(&mut conn, |tx| shared::advance(tx, None, 61));
    let pending = conn.transaction().unwrap();
    assert!(shared::advance(&pending, Some(61), 62).unwrap());
    pending.rollback().unwrap();
    assert_eq!(feed(&conn)["sharedPosition"], 61);
    do_write(&mut conn, |tx| shared::advance(tx, Some(61), 62));
    assert_eq!(feed(&conn), json!({"chat":[],"proactive":[],"sharedPosition":62}));
}

#[test]
fn enqueue_due_at_accounts_for_character_count_and_photos() {
    let digest = "a".repeat(64);
    for (message, has_photo, expected_delay) in [
        ("你好呀".to_owned(), false, 2.74),
        ("字".repeat(50), false, 6.5),
        ("你好呀".to_owned(), true, 3.94),
        ("字".repeat(60), false, 6.8),
    ] {
        let mut conn = fixture();
        let mut input = send("reading-window", &message);
        if has_photo {
            conn.execute(
                "INSERT INTO upload_asset(asset_id,owner_user_id,role_id,visibility,purpose,media_type,storage_key,created_at,updated_at)
                 VALUES ('photo',?1,1,'private','chat','image/png',?2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![OWNER, digest],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO local_chat_photo(owner_user_id,role_id,storage_key) VALUES (?1,1,?2)",
                params![OWNER, digest],
            )
            .unwrap();
            input["photo_urls"] = json!([format!("t2-local-media:{digest}")]);
        }

        let now = 1.0;
        let ack = do_write(&mut conn, |tx| enqueue(tx, OWNER, &input, now));
        let due_at = ack["generation_due_at"].as_f64().unwrap();
        assert!((due_at - (now + expected_delay)).abs() < 1e-9, "{ack}");
    }
}

#[test]
fn new_input_resets_the_wait_for_an_unclaimed_job() {
    let mut conn = fixture();
    let first_text = "字".repeat(50);
    let first = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("burst-first", &first_text), 1.0)
    });
    let second_sent_at = 2.0;
    let second_text = "补充";
    let expected_due_at = second_sent_at + enqueue_due_delay(second_text.chars().count(), false);
    let first_due_at = first["generation_due_at"].as_f64().unwrap();
    let claim_at = expected_due_at + 0.01;
    assert!(claim_at < first_due_at);

    let second = do_write(&mut conn, |tx| {
        enqueue(
            tx,
            OWNER,
            &send("burst-second", second_text),
            second_sent_at,
        )
    });
    assert_eq!(second["job_id"], first["job_id"]);
    assert_ne!(second["user_message_id"], first["user_message_id"]);
    assert_eq!(
        second["source_message_ids"],
        json!([first["user_message_id"], second["user_message_id"]])
    );
    let due_at = second["generation_due_at"].as_f64().unwrap();
    assert!((due_at - expected_due_at).abs() < 1e-9, "{second}");

    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, expected_due_at - 0.01)).is_none());
    let claimed = do_write(&mut conn, |tx| claim(tx, OWNER, claim_at)).unwrap();
    assert_eq!(json!(claimed.job_id), first["job_id"]);
    let messages = claimed.input["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[1]["content"], first_text);
    assert_eq!(messages[2]["content"], second_text);
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, first_due_at)).is_none());
}

#[test]
fn replays_preserve_the_unique_messages_and_the_last_new_inputs_deadline() {
    let long = "合成文字".repeat(20);
    let texts = ["🍎", "新消息", long.as_str()];
    let expected_delay = [2.58, 2.74, 6.8];
    for sequence in 0..3_usize.pow(4) {
        let mut conn = fixture();
        let mut index = sequence;
        let mut seen = [None; 3];
        let mut message_ids = Vec::new();
        let mut expected_due = 0.0;
        let mut job_id = None;
        for step in 0..4 {
            let which = index % texts.len();
            index /= texts.len();
            let now = 10.0 + f64::from(step) * 0.25;
            let input = send(&format!("burst-{which}"), texts[which]);
            let ack = do_write(&mut conn, |tx| enqueue(tx, OWNER, &input, now));
            let message_id = ack["user_message_id"].as_i64().unwrap();
            let job = ack["job_id"].as_i64().unwrap();
            assert_eq!(*job_id.get_or_insert(job), job);
            if let Some(prior) = seen[which] {
                assert_eq!(message_id, prior);
            } else {
                seen[which] = Some(message_id);
                message_ids.push(message_id);
                expected_due = now + expected_delay[which];
            }
            assert_eq!(ack["source_message_ids"], json!(message_ids));
            assert!((ack["generation_due_at"].as_f64().unwrap() - expected_due).abs() < 1e-9);
        }
        assert!(do_write(&mut conn, |tx| claim(tx, OWNER, expected_due - 0.001)).is_none());
        let claimed = do_write(&mut conn, |tx| claim(tx, OWNER, expected_due + 0.001)).unwrap();
        assert_eq!(Some(claimed.job_id), job_id);
        assert_eq!(claimed.input["messages"].as_array().unwrap().len(), 1 + message_ids.len());
        assert!(do_write(&mut conn, |tx| claim(tx, OWNER, expected_due + 1.0)).is_none());
    }
}

#[test]
fn new_input_extends_an_overdue_unclaimed_job() {
    let mut conn = fixture();
    let first = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("burst-first", "第一条"), 1.0)
    });
    let second_sent_at = 3.8;
    assert!(first["generation_due_at"].as_f64().unwrap() < second_sent_at);
    let second = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("burst-second", "第二条"), second_sent_at)
    });
    assert_eq!(second["job_id"], first["job_id"]);
    assert_eq!(
        second["source_message_ids"],
        json!([first["user_message_id"], second["user_message_id"]])
    );
    let due_at = second["generation_due_at"].as_f64().unwrap();
    assert!((due_at - 6.54).abs() < 1e-9);

    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 6.5)).is_none());
    let claimed = do_write(&mut conn, |tx| claim(tx, OWNER, 6.6)).unwrap();
    assert_eq!(json!(claimed.job_id), first["job_id"]);
    let messages = claimed.input["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[1]["content"], "第一条");
    assert_eq!(messages[2]["content"], "第二条");
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 6.7)).is_none());
}

#[test]
fn input_typing_only_extends_the_queued_job_deadline() {
    let mut conn = fixture();
    let queued = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("typing-window", &"字".repeat(50)), 1.0)
    });
    let mut input = json!({"role_id":1,"chapter_id":1,"state":"typing"});
    let accepted = do_write(&mut conn, |tx| input_typing(tx, OWNER, &input, 2.0));
    assert_eq!(
        accepted,
        json!({"accepted":true,"role_id":1,"chapter_id":1,"state":"typing"})
    );
    assert_eq!(
        active_reply(&conn, OWNER, &input).unwrap()["generation_due_at"],
        queued["generation_due_at"]
    );

    do_write(&mut conn, |tx| input_typing(tx, OWNER, &input, 4.0));
    assert_eq!(
        active_reply(&conn, OWNER, &input).unwrap()["generation_due_at"],
        json!(4.0 + 3.8)
    );
    input["state"] = json!("idle");
    let accepted = do_write(&mut conn, |tx| input_typing(tx, OWNER, &input, 4.1));
    assert_eq!(accepted["state"], "idle");
    assert_eq!(
        active_reply(&conn, OWNER, &input).unwrap()["generation_due_at"],
        json!(4.0 + 3.8)
    );

    input["state"] = json!("invalid");
    let tx = conn.transaction().unwrap();
    assert!(matches!(
        input_typing(&tx, OWNER, &input, 5.0),
        Err(T2Error::Validation(_))
    ));
    tx.rollback().unwrap();
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 7.6)).is_none());
    let claimed = do_write(&mut conn, |tx| claim(tx, OWNER, 7.9)).unwrap();
    assert_eq!(json!(claimed.job_id), queued["job_id"]);
}

#[test]
fn duplicate_enqueue_and_recovery_retain_message_and_request_identity() {
    let mut conn = fixture();
    let input = send("op-1", "保留原始消息。");
    let ack = do_write(&mut conn, |tx| enqueue(tx, OWNER, &input, 1.0));
    assert_eq!(
        do_write(&mut conn, |tx| enqueue(tx, OWNER, &input, 2.0)),
        ack
    );
    let first = do_write(&mut conn, |tx| claim(tx, OWNER, 4.1)).unwrap();
    assert!(first.input["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["content"] == "保留原始消息。"));
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 4.2)).is_none());
    do_write(&mut conn, |tx| recover(tx, OWNER, 4.5));
    let recovered = do_write(&mut conn, |tx| claim(tx, OWNER, 4.5)).unwrap();
    assert_eq!(first.request_id, recovered.request_id);
    assert_eq!(first.started_at, recovered.started_at);
    assert!(!do_write(&mut conn, |tx| prepare_parts(
        tx,
        OWNER,
        &first,
        &[part("迟到", 0.)],
        5.0
    )));
    assert!(do_write(&mut conn, |tx| prepare_parts(
        tx,
        OWNER,
        &recovered,
        &[part("仅发布一次", 0.)],
        5.0
    )));
    assert_eq!(events_since(&conn, OWNER, &json!({})).unwrap(), json!([]));
    do_write(&mut conn, |tx| recover(tx, OWNER, 6.0));
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 6.0)).is_none());
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 6.0)), 1);
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 7.0)), 0);
    let rows = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["client_operation_id"], "op-1");
    assert_eq!(rows[1]["message"], "仅发布一次");
    let cursor = unread_summary(&conn, OWNER).unwrap();
    assert_eq!(cursor[0]["unread_count"], 1);
    let updates = events_since(&conn, OWNER, &json!({"role_id":1,"after_event_id":0})).unwrap();
    assert_eq!(
        event_types(&updates),
        ["humanized_message", "humanized_finished"]
    );
    let after = updates[1]["event_id"].as_i64().unwrap();
    assert_eq!(
        event_feed_tail(&conn, OWNER).unwrap(),
        json!({"chat":after,"proactive":0})
    );
    assert_eq!(
        events_since(&conn, OWNER, &json!({"after_event_id":after-1})).unwrap(),
        json!([updates[1]])
    );
    assert_eq!(
        events_since(&conn, "another-owner", &json!({})).unwrap(),
        json!([])
    );
    assert_eq!(
        events_since(&conn, OWNER, &json!({"role_id":1,"after_event_id":after})).unwrap(),
        json!([])
    );
    let usage_fact = crate::domain::billing::LocalUsageFact {
        request_id: first.request_id.clone(),
        outcome: crate::domain::billing::AttemptOutcome::Succeeded,
        usage: crate::domain::billing::UsageObservation::from_counts(Some(12), Some(8), None),
    };
    do_write(&mut conn, |tx| {
        tx.execute(
            "INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at)
             VALUES (?1,'chat','custom','{}','succeeded','1970-01-01 00:00:06')",
            [first.request_id.as_str()],
        )?;
        tx.execute(
            "INSERT INTO local_gateway_usage(request_id,fact,created_at) VALUES (?1,?2,'1970-01-01 00:00:06')",
            params![first.request_id.as_str(), serde_json::to_string(&usage_fact)?],
        )?;
        Ok(())
    });
    assert_eq!(history(&conn, OWNER, &json!({"role_id":1})).unwrap(), rows);
    let (receipt, utc): (String, String) = conn
        .query_row(
            "SELECT fact,created_at FROM local_gateway_usage WHERE request_id=?1",
            [first.request_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let receipt: crate::domain::billing::LocalUsageFact = serde_json::from_str(&receipt).unwrap();
    assert_eq!(receipt.request_id, first.request_id);
    assert_eq!(receipt.usage.total_tokens(), Some(20));
    assert_eq!(utc, "1970-01-01 00:00:06");
    let replay = do_write(&mut conn, |tx| {
        enqueue(
            tx,
            OWNER,
            &json!({"role_id":1,"client_operation_id":"op-1","user_input":"保留原始消息。",
                "message_type":"text","companion_name":"修改昵称后重试","reply_to_id":null}),
            8.0,
        )
    });
    for key in [
        "job_id",
        "user_message_id",
        "burst_key",
        "source_message_ids",
    ] {
        assert_eq!(replay[key], ack[key]);
    }
    assert_eq!(replay["reply_pending"], false);
    assert_eq!(history(&conn, OWNER, &json!({"role_id":1})).unwrap(), rows);
    let transaction = conn.transaction().unwrap();
    assert!(matches!(
        enqueue(&transaction, OWNER, &send("op-1", "不同正文"), 9.0),
        Err(T2Error::LocalRoleConflict)
    ));
    let different_send =
        enqueue(&transaction, OWNER, &send("op-2", "保留原始消息。"), 9.0).unwrap();
    assert_ne!(different_send["user_message_id"], ack["user_message_id"]);
}

#[test]
fn generation_claim_and_failure_do_not_emit_typing() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("failed-reply", "等你回复"), 1.0)
    });
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    assert_eq!(events_since(&conn, OWNER, &json!({})).unwrap(), json!([]));

    assert!(do_write(&mut conn, |tx| {
        complete_failure(tx, OWNER, &claim, false, 5.0)
    }));
    let updates = events_since(&conn, OWNER, &json!({})).unwrap();
    assert_eq!(event_types(&updates), ["humanized_failed"]);
    assert_eq!(updates[0]["data"]["status"], "failed");
}

#[test]
fn multipart_reply_emits_typing_during_each_delivery_wait() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("delayed-reply", "等你回复"), 1.0)
    });
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();

    assert!(do_write(&mut conn, |tx| {
        prepare_parts(
            tx,
            OWNER,
            &claim,
            &[part("首段", 1.0), part("末段", 2.0)],
            4.0,
        )
    }));
    let updates = events_since(&conn, OWNER, &json!({})).unwrap();
    assert_eq!(event_types(&updates), ["humanized_typing"]);
    assert_eq!(updates[0]["data"]["is_typing"], true);
    assert_eq!(updates[0]["data"]["active"], true);

    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 4.5)), 0);
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 5.0)), 1);
    let updates = events_since(&conn, OWNER, &json!({})).unwrap();
    assert_eq!(
        event_types(&updates),
        ["humanized_typing", "humanized_message", "humanized_typing"]
    );
    assert_eq!(updates[1]["data"]["part_index"], 0);
    assert_eq!(updates[2]["data"]["is_typing"], true);
    assert_eq!(updates[2]["data"]["active"], true);

    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 6.0)), 0);
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 7.0)), 1);
    let updates = events_since(&conn, OWNER, &json!({})).unwrap();
    assert_eq!(
        event_types(&updates),
        [
            "humanized_typing",
            "humanized_message",
            "humanized_typing",
            "humanized_message",
            "humanized_finished",
        ]
    );
    assert_eq!(updates[3]["data"]["part_index"], 1);
    assert_eq!(updates[4]["data"]["status"], "completed");
}

#[test]
fn multipart_reply_skips_typing_when_next_part_is_already_due() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("due-reply", "等你回复"), 1.0)
    });
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    assert!(do_write(&mut conn, |tx| {
        prepare_parts(
            tx,
            OWNER,
            &claim,
            &[part("首段", 0.0), part("第二段", 1.0), part("末段", 1.0)],
            4.0,
        )
    }));

    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 6.0)), 3);
    let updates = events_since(&conn, OWNER, &json!({})).unwrap();
    assert_eq!(
        event_types(&updates),
        [
            "humanized_message",
            "humanized_message",
            "humanized_message",
            "humanized_finished",
        ]
    );
}

#[test]
fn old_recall_history_remains_visible_but_its_pending_part_is_not_replayed() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| enqueue(tx, OWNER, &send("recall", "原文"), 1.));
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 4.)).unwrap();
    let audit = json!({"records":[{"id":1,"revision_id":"r1"}]});
    do_write(&mut conn, |tx| prepare_parts(
        tx, OWNER, &claim, &[part("首段", 0.), part("等候发布", 2.)], 5.,
    ));
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 5.)), 1);
    conn.execute(
        "UPDATE local_chat_part SET device_memory_recall=?1 WHERE job_id=?2 AND part_index=0",
        params![audit.to_string(), claim.job_id],
    ).unwrap();
    conn.execute(
        "UPDATE chat_history SET device_memory_recall=?1 WHERE id IN
          (SELECT history_id FROM local_chat_part WHERE job_id=?2 AND part_index=0)",
        params![audit.to_string(), claim.job_id],
    ).unwrap();

    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 8.)), 0);
    let rows = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[1]["message"], "首段");
    assert_eq!(rows[1]["device_memory_recall"], audit);
    assert!(event_types(&events_since(&conn, OWNER, &json!({})).unwrap())
        .contains(&"humanized_stopped"));
}

#[test]
fn continual_send_preserves_both_messages_within_the_chat_limit() {
    let mut conn = fixture();
    let first_text = " 好".repeat(2000);
    let next_text = " 次".repeat(2000);
    let first = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("burst-1", &first_text), 1.0)
    });
    let second = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("burst-2", &next_text), 1.25)
    });
    assert_eq!(first["job_id"], second["job_id"]);
    assert_ne!(first["user_message_id"], second["user_message_id"]);
    assert_eq!(
        second["source_message_ids"],
        json!([first["user_message_id"], second["user_message_id"]])
    );
    assert_eq!(
        do_write(&mut conn, |tx| enqueue(
            tx,
            OWNER,
            &send("burst-2", &next_text),
            1.3
        )),
        second
    );
    let tx = conn.transaction().unwrap();
    assert!(enqueue(&tx, OWNER, &send("too-long", &"字".repeat(4001)), 1.35).is_err());
    tx.commit().unwrap();
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 8.1)).unwrap();
    let messages = claim.input["messages"].as_array().unwrap();
    assert_eq!(messages[1]["content"], first_text);
    assert_eq!(messages[2]["content"], next_text);
    assert_eq!(
        history(&conn, OWNER, &json!({"role_id":1}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn stop_leaves_visible_bubbles_and_invalidates_unpublished_parts() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("first", "开始回复"), 1.0)
    });
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    do_write(&mut conn, |tx| {
        prepare_parts(
            tx,
            OWNER,
            &claim,
            &[part("已送达", 0.), part("不应出现", 30.)],
            4.0,
        )
    });
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 5.0)), 1);
    let stop = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("stop", "停。"), 6.0)
    });
    assert_eq!(stop["phase"], "stopped");
    assert_eq!(stop["stopped_parts"], 1);
    do_write(&mut conn, |tx| recover(tx, OWNER, 7.0));
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 40.0)), 0);
    assert!(!do_write(&mut conn, |tx| prepare_parts(
        tx,
        OWNER,
        &claim,
        &[part("迟到", 0.)],
        40.0
    )));
    let rows = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 3);
    assert_eq!(rows[1]["message"], "已送达");
    assert_eq!(rows[2]["message"], "停。");
    assert!(!has_pending(&conn, OWNER).unwrap());
}

#[test]
fn changed_world_drops_late_results_and_keeps_committed_history() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("one", "你好"), 1.0)
    });
    let in_flight = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    conn.execute(
        "UPDATE chat_chapter SET last_activated_at=5.0 WHERE id=1",
        [],
    )
    .unwrap();
    assert!(!generation_claim_is_current(&conn, OWNER, &in_flight).unwrap());
    assert!(!do_write(&mut conn, |tx| prepare_parts(
        tx,
        OWNER,
        &in_flight,
        &[part("旧任务", 0.)],
        6.0
    )));
    assert_eq!(
        history(&conn, OWNER, &json!({"role_id":1})).unwrap()[0]["message"],
        "你好"
    );
    assert_eq!(
        events_since(&conn, OWNER, &json!({"role_id":1})).unwrap(),
        json!([])
    );
}

#[test]
fn invalidated_role_task_blocks_already_prepared_parts() {
    let mut conn = fixture();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("before", "已送达"), 1.0)
    });
    let work = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    assert!(do_write(&mut conn, |tx| prepare_parts(
        tx,
        OWNER,
        &work,
        &[part("旧结果", 10.)],
        4.0
    )));
    do_write(&mut conn, |tx| {
        crate::runtime::task_epoch::advance(tx, OWNER, 1)
    });
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 30.0)), 0);
    let rows = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["message"], "已送达");
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("after", "新任务"), 31.0)
    });
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 34.0)).is_some());
}

#[test]
fn retry_rejects_an_invalidated_role_task() {
    let mut conn = fixture();
    let original = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("old", "历史消息"), 1.0)
    });
    let work = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    do_write(&mut conn, |tx| {
        complete_failure(tx, OWNER, &work, false, 5.0)
    });
    do_write(&mut conn, |tx| {
        crate::runtime::task_epoch::advance(tx, OWNER, 1)
    });
    let retry = json!({"role_id":1,"client_operation_id":"retry-old","retry_job_id":original["job_id"],
        "retry_message_id":original["user_message_id"]});
    let tx = conn.transaction().unwrap();
    assert!(matches!(
        retry_reply(&tx, OWNER, &retry, 6.0),
        Err(T2Error::LocalRoleConflict)
    ));
    assert!(claim(&tx, OWNER, 9.0).unwrap().is_none());
    let rows = history(&tx, OWNER, &json!({"role_id":1})).unwrap();
    assert!(rows[0]["delivery_state"].is_null());
    assert_eq!(
        history(&tx, OWNER, &json!({"role_id":1})).unwrap()[0]["message"],
        "历史消息"
    );
}

#[test]
fn retry_starts_new_attempt_without_reinserting_sent_message() {
    let mut conn = fixture();
    let original = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("one", "会保留"), 1.0)
    });
    let first = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    do_write(&mut conn, |tx| {
        complete_failure(tx, OWNER, &first, false, 5.0)
    });
    let old_history = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
    assert_eq!(old_history[0]["delivery_state"], "failed");
    let retry = json!({"role_id":1,"client_operation_id":"retry-1","retry_job_id":original["job_id"],
        "retry_message_id":original["user_message_id"]});
    let ack = do_write(&mut conn, |tx| retry_reply(tx, OWNER, &retry, 6.0));
    assert_eq!(ack["user_message_id"], original["user_message_id"]);
    assert_eq!(ack["generation_due_at"], 8.5);
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 8.4)).is_none());
    let next = do_write(&mut conn, |tx| claim(tx, OWNER, 8.5)).unwrap();
    assert_ne!(first.request_id, next.request_id);
    do_write(&mut conn, |tx| {
        complete_failure(tx, OWNER, &next, true, 9.0)
    });
    let rows = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["delivery_state"], "failed");
    assert_eq!(rows[0]["reply_error_code"], "LOCAL_REPLY_UNCERTAIN");
    let tasks = task_report(&conn, OWNER, &json!({})).unwrap();
    assert_eq!(tasks["tasks"][0]["status_message"], "上游结果待确认");
    assert!(do_write(&mut conn, |tx| claim(tx, OWNER, 10.0)).is_none());
    let confirmed_retry = json!({"role_id":1,"client_operation_id":"retry-2","retry_job_id":ack["job_id"],
        "retry_message_id":original["user_message_id"]});
    let retry = do_write(&mut conn, |tx| {
        retry_reply(tx, OWNER, &confirmed_retry, 11.0)
    });
    assert_eq!(retry["user_message_id"], original["user_message_id"]);
    let recovered = do_write(&mut conn, |tx| claim(tx, OWNER, 13.5)).unwrap();
    assert_ne!(recovered.request_id, next.request_id);
    assert_eq!(
        history(&conn, OWNER, &json!({"role_id":1}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn chat_context_uses_current_public_beliefs_and_respects_relationship_downgrade() {
    let conn = fixture();
    conn.execute("UPDATE chat_chapter SET lineage_id='world' WHERE id=1", [])
        .unwrap();
    conn.execute_batch(
        "INSERT INTO bond(user_id,character_id,lineage_id,valence,arousal,control,trust,distance,boundary,
            stage,relationship_track,allow_intimate_relationship,total_messages,created_at,updated_at)
         VALUES('synthetic',1,'world',0,.5,.5,.5,.5,.5,'trusted','romantic',1,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
    ).unwrap();
    for (id, lineage, key, summary, visibility) in [
        (
            "preference",
            "world",
            "user_model.drink",
            "喜欢乌龙茶",
            "user_visible",
        ),
        (
            "romantic",
            "world",
            "relationship_model.track",
            "我们已经是恋人",
            "confirmed_shared",
        ),
        (
            "private",
            "world",
            "user_model.hidden",
            "私有猜测",
            "private_hypothesis",
        ),
        (
            "other",
            "other-world",
            "user_model.foreign",
            "其他世界",
            "user_visible",
        ),
    ] {
        conn.execute(
            "INSERT INTO relationship_belief_revision(revision_id,belief_id,owner_user_id,role_id,lineage_id,
                authority_scope,scope_key,stable_key,revision_no,perspective,belief_type,summary,confidence,
                visibility,authority,status,active_marker,operation,valid_from,created_at,updated_at)
             VALUES(?1,?1,'synthetic',1,?2,'lineage',?2,?3,1,'role_about_user','fact',?4,.9,
                ?5,'model_derived','active','active','create',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![id,lineage,key,summary,visibility],
        ).unwrap();
    }
    let context = || {
        payload_for(&conn, OWNER, 1, 1, 1).unwrap()["messages"][0]["content"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let before = context();
    assert!(before.contains("喜欢乌龙茶") && before.contains("我们已经是恋人"));
    assert!(!before.contains("私有猜测") && !before.contains("其他世界"));
    conn.execute(
        "UPDATE bond SET relationship_track='companion',allow_intimate_relationship=0",
        [],
    )
    .unwrap();
    let after = context();
    assert!(after.contains("喜欢乌龙茶"));
    assert!(!after.contains("我们已经是恋人"));
}

#[test]
fn completed_dialogue_feeds_memory_and_bond_once() {
    let mut conn = fixture();
    conn.execute("UPDATE chat_chapter SET lineage_id='world' WHERE id=1", [])
        .unwrap();
    do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("dialogue", "我喜欢茶"), 1.0)
    });
    let claim = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    do_write(&mut conn, |tx| {
        prepare_parts(tx, OWNER, &claim, &[part("记下了", 0.)], 4.0)
    });
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 5.0)), 1);
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 6.0)), 0);
    let eligible: i64 = conn
        .query_row(
            "SELECT count(*) FROM chat_history WHERE memory_eligible=1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let count: i64 = conn
        .query_row(
            "SELECT total_messages FROM bond WHERE user_id=?1 AND character_id=1",
            [OWNER],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!((eligible, count), (2, 2));
}

#[test]
fn task_center_pages_across_lanes_without_exposing_payload_or_other_owner() {
    use crate::workshop;
    use jiff::SignedDuration;
    use jiff::Timestamp;

    let mut conn = fixture();
    let now = Timestamp::new(1000, 0).unwrap();
    let (workshop_id, avatar_id) = do_write(&mut conn, |tx| {
        let input = json!({"name":"测试角色","source_work":"private-workshop-input"});
        let owned = workshop::create(tx, OWNER, workshop::Kind::Profile, &input, now)?;
        workshop::create(tx, "other", workshop::Kind::Profile, &input, now)?;
        let avatar = workshop::avatar::create(tx, OWNER, 1, now)?;
        tx.execute(
            "UPDATE avatar_generation_task SET created_at=?1 WHERE task_id=?2",
            params![
                now.strftime("%FT%T%.f+00:00").to_string(),
                avatar["task_id"].as_str()
            ],
        )?;
        enqueue(tx, OWNER, &send("chat", "private-chat-input"), 1000.)?;
        Ok((
            owned["task_id"].as_str().unwrap().to_owned(),
            avatar["task_id"].as_str().unwrap().to_owned(),
        ))
    });
    let mut cursor = Value::Null;
    for (expected_kind, expected_id) in [
        ("workshop", workshop_id.as_str()),
        ("chat_reply", "1"),
        ("avatar", avatar_id.as_str()),
    ] {
        let report = task_report(&conn, OWNER, &json!({"limit":1,"cursor":cursor})).unwrap();
        assert_eq!(report["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(report["tasks"][0]["task_type"], expected_kind);
        assert_eq!(report["tasks"][0]["task_id"], expected_id);
        assert_eq!(report["active_count"], 3);
        assert!(!report.to_string().contains("private-"));
        cursor = report["next_cursor"].clone();
    }
    assert!(cursor.is_null());
    let first = task_report(&conn, OWNER, &json!({"task_type":"workshop"})).unwrap();
    assert_eq!(first["active_count"], 1);
    assert_eq!(
        first["tasks"][0]["destination"],
        format!("/workshop?task_id={workshop_id}")
    );
    assert_eq!(first["tasks"][0]["can_cancel"], true);
    let receipt = do_write(&mut conn, |tx| {
        assert!(workshop::cancel(tx, "other", &workshop_id, now).is_err());
        let claim = crate::runtime::lease::claim(
            tx,
            OWNER,
            workshop::LANE,
            now,
            SignedDuration::from_secs(60),
        )?
        .expect("owned workshop lease");
        workshop::cancel(tx, OWNER, &workshop_id, now)?;
        assert!(claim.verify(tx, OWNER, now).is_err());
        super::super::task_center::workshop_item(tx, OWNER, &workshop_id)
    });
    assert_eq!(receipt["status"], "cancelled");
    assert_eq!(receipt["can_cancel"], false);
    let report = task_report(&conn, OWNER, &json!({"task_type":"workshop"})).unwrap();
    assert_eq!(report["active_count"], 0);
    assert_eq!(report["tasks"][0], receipt);
}

#[test]
fn payload_for_includes_persona_bond_stickers_and_caps_window_and_photos() {
    let mut conn = fixture();
    conn.execute_batch(
        "INSERT INTO \"user\"(user_id,user_name,gender,role,account_status,theme,theme_accent,is_verified,is_active,created_at,updated_at)
         VALUES ('synthetic','小林','female','user','active','light','warm',1,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         UPDATE chat_chapter SET lineage_id='lin-1' WHERE id=1;
         INSERT INTO role_config(owner_user_id,role_id,role_background,speech_pattern,created_at,updated_at)
         VALUES ('synthetic',1,'咖啡馆店长','温柔简短',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO bond(user_id,character_id,lineage_id,valence,arousal,control,trust,distance,boundary,stage,relationship_track,allow_intimate_relationship,total_messages,created_at,updated_at)
         VALUES ('synthetic',1,'lin-1',0.2,0.4,0.5,0.6,0.3,0.4,'close_friend','companion',1,12,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO role_sticker(id,owner_user_id,role_id,asset_url,label,source_type,source_url,mime_type,content_sha256,size_bytes,display_order,emotion_key,intent_key,usage_notes,created_at,updated_at)
         VALUES (7,'synthetic',1,'t2-local-media:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef','开心招手','user','','image/png','0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',120,0,'joy','greet','打招呼时使用',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO upload_asset(asset_id,owner_user_id,role_id,visibility,purpose,media_type,storage_key,created_at,updated_at)
         VALUES ('a1','synthetic',1,'private','chat','image/png','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                ('a2','synthetic',1,'private','chat','image/png','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO local_chat_photo(owner_user_id,role_id,storage_key)
         VALUES ('synthetic',1,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
                ('synthetic',1,'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');"
    ).unwrap();

    let sticker_meta = json!({"sticker_id":7,"asset_url":"t2-local-media:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","label":"开心招手","mime_type":"image/png"}).to_string();
    let photo_1 = json!({"sticker_id":0,"media_kind":"photo","asset_url":"t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","label":"","mime_type":"image/png","photos":[
        {"asset_url":"t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","mime_type":"image/png"},
        {"asset_url":"t2-local-media:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","mime_type":"image/png"},
        {"asset_url":"t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","mime_type":"image/png"}
    ]}).to_string();
    let photo_2 = json!({"sticker_id":0,"media_kind":"photo","asset_url":"t2-local-media:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","label":"","mime_type":"image/png","photos":[
        {"asset_url":"t2-local-media:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","mime_type":"image/png"},
        {"asset_url":"t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","mime_type":"image/png"},
        {"asset_url":"t2-local-media:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","mime_type":"image/png"}
    ]}).to_string();

    conn.execute(
        "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,message_type,role,channel,timestamp,vector_status,memory_eligible,sticker_type,sticker_metadata,created_at,updated_at)
         VALUES (1,'synthetic',1,1,'老图片','text','user','chat',100.0,0,0,'role_sticker',?1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (2,'synthetic',1,1,'','sticker','user','chat',101.0,0,0,'role_sticker',?2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (3,'synthetic',1,1,'新图片','text','user','chat',102.0,0,0,'role_sticker',?3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![photo_1, sticker_meta, photo_2],
    ).unwrap();

    for idx in 4..=40 {
        conn.execute(
            "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,message_type,role,channel,timestamp,vector_status,memory_eligible,created_at,updated_at)
             VALUES (?1,'synthetic',1,1,?2,'text','assistant','chat',?3,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![idx, format!("历史消息{idx}"), 100.0 + idx as f64],
        ).unwrap();
    }

    let claim = do_write(&mut conn, |tx| {
        enqueue(tx, "synthetic", &send("op-window", "最新提问"), 200.0)?;
        claim(tx, "synthetic", 210.0)
    })
    .expect("claim exists");

    let msgs = claim.input["messages"].as_array().unwrap();
    let system = msgs[0]["content"].as_str().unwrap();
    assert!(system.contains("【角色名称】\n测试角色"));
    assert!(system.contains("【角色背景】\n咖啡馆店长"));
    assert!(system.contains("【对话对象】\n称呼：小林；性别：female"));
    assert!(system
        .contains("【关系状态】\n关系阶段：close_friend；关系轨道：companion；亲密发展：允许"));
    assert!(system.contains("【可用表情】\n- #7 开心招手（joy/greet）：打招呼时使用"));
    assert_eq!(msgs.len(), 41);
    assert_eq!(msgs[1]["content"], "[发送了表情：开心招手]");
    let image_count: usize = msgs
        .iter()
        .filter_map(|m| m["content"].as_array())
        .flatten()
        .filter(|part| part["type"] == "image_url")
        .count();
    assert_eq!(image_count, 3);

    let claim2 = do_write(&mut conn, |tx| {
        let extra = json!({"role_id":1,"chapter_id":1,"client_operation_id":"op-photos",
        "user_input":"最后带图","photo_urls":[
            "t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "t2-local-media:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        ]});
        enqueue(tx, "synthetic", &extra, 300.0)?;
        payload_for(tx, "synthetic", 1, 1, 1000)
    });
    let msgs2 = claim2["messages"].as_array().unwrap();
    let image_count2: usize = msgs2
        .iter()
        .filter_map(|m| m["content"].as_array())
        .flatten()
        .filter(|part| part["type"] == "image_url")
        .count();
    assert_eq!(image_count2, 4);
    assert!(msgs2[1]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("[历史图片]"));
}

#[test]
fn search_history_supports_detailed_pagination_and_type_filters() {
    let conn = fixture();
    conn.execute(
        "INSERT INTO \"user\"(user_id,display_timezone_name,role,account_status,theme,theme_accent,is_verified,is_active,created_at,updated_at)
         VALUES ('synthetic','America/Los_Angeles','user','active','light','warm',1,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [],
    ).unwrap();
    let sticker = json!({"sticker_id":1,"asset_url":"t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","label":"hi"}).to_string();
    let photo = json!({"sticker_id":0,"media_kind":"photo","asset_url":"t2-local-media:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}).to_string();
    conn.execute(
        "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,message_type,interaction_mode,role,channel,timestamp,vector_status,memory_eligible,sticker_type,sticker_metadata,created_at,updated_at)
         VALUES (1,'synthetic',1,1,'100%_match 普通文本','text',NULL,'user','chat',1777672800.0,0,0,NULL,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (2,'synthetic',1,1,'推开咖啡馆木门','action','scene','assistant','chat',1777672900.0,0,0,NULL,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (3,'synthetic',1,1,'scene 模式纯对白','text','scene','assistant','chat',1777673000.0,0,0,NULL,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (4,'synthetic',1,1,'','sticker',NULL,'user','chat',1777708800.0,0,0,'role_sticker',?1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (5,'synthetic',1,1,'海边日落照片配文','text',NULL,'user','chat',1777708900.0,0,0,'role_sticker',?2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![sticker, photo],
    ).unwrap();

    let escaped =
        search_history(&conn, "synthetic", &json!({"role_id":1,"query":"100%_"})).unwrap();
    assert_eq!(escaped.as_array().unwrap().len(), 1);
    assert_eq!(escaped[0]["id"], 1);

    let texts = search_history(
        &conn,
        "synthetic",
        &json!({"role_id":1,"message_types":["text"]}),
    )
    .unwrap();
    let text_ids: Vec<i64> = texts
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_i64().unwrap())
        .collect();
    assert_eq!(text_ids, vec![5, 1]);

    let stickers = search_history(
        &conn,
        "synthetic",
        &json!({"role_id":1,"message_types":["sticker"]}),
    )
    .unwrap();
    let sticker_ids: Vec<i64> = stickers
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_i64().unwrap())
        .collect();
    assert_eq!(sticker_ids, vec![5, 4]);

    let scenes = search_history(
        &conn,
        "synthetic",
        &json!({"role_id":1,"message_types":["scene"]}),
    )
    .unwrap();
    assert_eq!(
        scenes
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        vec![3]
    );

    let page1 = search_history(&conn, "synthetic", &json!({
        "role_id":1,"sender":"user","date_from":"2026-05-01","date_to":"2026-05-02","limit":2,"detailed":true
    })).unwrap();
    assert_eq!(page1["total"], 3);
    assert_eq!(page1["upper_bound_id"], 5);
    assert_eq!(page1["next_before_id"], 4);
    assert_eq!(page1["items"].as_array().unwrap().len(), 2);

    let page2 = search_history(&conn, "synthetic", &json!({
        "role_id":1,"sender":"user","date_from":"2026-05-01","date_to":"2026-05-02","limit":2,
        "before_id":page1["next_before_id"],"upper_bound_id":page1["upper_bound_id"],"detailed":true
    })).unwrap();
    assert_eq!(page2["items"].as_array().unwrap().len(), 1);
    assert_eq!(page2["items"][0]["id"], 1);
    assert!(page2["next_before_id"].is_null());
}

#[test]
fn history_days_respects_user_timezone_and_detailed_counts() {
    let conn = fixture();
    conn.execute(
        "INSERT INTO \"user\"(user_id,display_timezone_name,role,account_status,theme,theme_accent,is_verified,is_active,created_at,updated_at)
         VALUES ('synthetic','Asia/Tokyo','user','active','light','warm',1,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [],
    ).unwrap();
    conn.execute(
        "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,message_type,role,channel,timestamp,vector_status,memory_eligible,created_at,updated_at)
         VALUES (10,'synthetic',1,1,'a','text','user','chat',1777563000.0,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (11,'synthetic',1,1,'b','text','assistant','chat',1777645800.0,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (12,'synthetic',1,1,'c','text','user','chat',1777649400.0,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                (13,'synthetic',1,1,'next-month','text','user','chat',1780241400.0,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [],
    ).unwrap();

    let plain = history_days(&conn, "synthetic", &json!({"role_id":1,"month":"2026-05"})).unwrap();
    assert_eq!(plain, json!(["2026-05-01", "2026-05-02"]));

    let detailed = history_days(
        &conn,
        "synthetic",
        &json!({"role_id":1,"month":"2026-05","detailed":true}),
    )
    .unwrap();
    assert_eq!(
        detailed,
        json!({"days": [
            {"date":"2026-05-01","count":2,"first_message_id":10},
            {"date":"2026-05-02","count":1,"first_message_id":12}
        ]})
    );
}

#[test]
fn unusable_job_is_finalized_and_the_next_job_can_generate_and_deliver() {
    let mut conn = fixture();
    let corrupt = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("bad-row", "坏任务"), 1.0)
    });
    let started = do_write(&mut conn, |tx| claim(tx, OWNER, 4.0)).unwrap();
    assert_eq!(json!(started.job_id), corrupt["job_id"]);
    do_write(&mut conn, |tx| recover(tx, OWNER, 4.5));
    let healthy = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("good-row", "后续消息"), 5.0)
    });
    conn.execute(
        "UPDATE local_chat_job SET request_id='bad-id' WHERE id=?1",
        [corrupt["job_id"].as_i64()],
    )
    .unwrap();
    let next = do_write(&mut conn, |tx| claim(tx, OWNER, 8.0)).unwrap();
    assert_eq!(json!(next.job_id), healthy["job_id"]);
    let state: String = conn
        .query_row(
            "SELECT status FROM local_chat_job WHERE id=?1",
            [corrupt["job_id"].as_i64()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "failed");
    do_write(&mut conn, |tx| {
        prepare_parts(tx, OWNER, &next, &[part("损坏的证据", 0.)], 8.0)
    });
    conn.execute(
        "UPDATE local_chat_part SET part_index=-1 WHERE job_id=?1",
        [next.job_id],
    )
    .unwrap();
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 9.0)), 0);
    let state: String = conn
        .query_row(
            "SELECT status FROM local_chat_job WHERE id=?1",
            [next.job_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "failed");
    let good = do_write(&mut conn, |tx| {
        enqueue(tx, OWNER, &send("after-bad-part", "继续聊"), 10.0)
    });
    let last = do_write(&mut conn, |tx| claim(tx, OWNER, 13.0)).unwrap();
    assert_eq!(json!(last.job_id), good["job_id"]);
    do_write(&mut conn, |tx| {
        prepare_parts(tx, OWNER, &last, &[part("正常回复", 0.)], 13.0)
    });
    assert_eq!(do_write(&mut conn, |tx| publish_due(tx, OWNER, 14.0)), 1);
}

#[test]
fn long_unicode_history_is_bounded_and_keeps_the_latest_input() {
    let mut conn = fixture();
    let tx = conn.transaction().unwrap();
    for n in 0..30 {
        tx.execute(
            "INSERT INTO chat_history(user_id,role_id,chapter_id,message,role,channel,timestamp,
            vector_status,memory_eligible,created_at,updated_at)
            VALUES (?1,1,1,?2,'assistant','chat',?3,0,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![OWNER, format!("历史 {n} {}", "🪐".repeat(3000)), n],
        )
        .unwrap();
    }
    enqueue(&tx, OWNER, &send("new", "最后一条完整文字"), 40.0).unwrap();
    let claim = claim(&tx, OWNER, 44.0).unwrap().unwrap();
    let messages = claim.input["messages"].as_array().unwrap();
    assert_eq!(messages.last().unwrap()["content"], "最后一条完整文字");
    assert!(messages.len() < 10);
    let bytes: usize = messages
        .iter()
        .map(|message| message["content"].as_str().unwrap().len())
        .sum();
    assert!(bytes <= 23_000);
}

#[test]
fn official_receipt_window_begins_after_preparation_and_survives_requeue() {
    let mut conn = fixture();
    let input = send("delayed-model", "准备结束之后再开始计时。");
    do_write(&mut conn, |tx| enqueue(tx, OWNER, &input, 1.0));
    let first = do_write(&mut conn, |tx| claim(tx, OWNER, 5.0)).unwrap();
    do_write(&mut conn, |tx| {
        let id = &first.request_id;
        crate::storage::model_gateway::prepare_gateway_request(tx, id, "chat")?.unwrap();
        assert!(crate::storage::model_gateway::claim_gateway_dispatch(
            tx, id
        )?);
        // Simulate 600 seconds of context preparation before the first model dispatch.
        tx.execute(
            "UPDATE local_gateway_request_meta SET dispatch_started_at=605 WHERE request_id=?1",
            [id.as_str()],
        )?;
        assert!(!generation_recovery_expired(tx, &first, Some(id), 904.99)?);
        assert!(defer_generation(tx, OWNER, &first, 910.0)?);
        Ok(())
    });
    let resumed = do_write(&mut conn, |tx| claim(tx, OWNER, 910.0)).unwrap();
    assert_eq!(resumed.request_id, first.request_id);
    assert!(
        generation_recovery_expired(&conn, &resumed, Some(&resumed.request_id), 910.0).unwrap()
    );
}

#[test]
fn old_chapter_search_uses_the_actual_local_date_across_offset_jumps() {
    for (name, date, probes) in [
        (
            "Africa/Monrovia",
            "1972-01-07",
            [
                ("1972-01-07T00:44:29Z", false),
                ("1972-01-07T00:44:30Z", true),
                ("1972-01-07T00:44:59Z", true),
                ("1972-01-08T00:00:00Z", false),
            ],
        ),
        (
            "Pacific/Apia",
            "2011-12-29",
            [
                ("2011-12-29T09:59:59Z", false),
                ("2011-12-29T10:00:00Z", true),
                ("2011-12-30T09:59:59Z", true),
                ("2011-12-30T10:00:00Z", false),
            ],
        ),
        (
            "Pacific/Apia",
            "2011-12-30",
            [
                ("2011-12-29T10:00:00Z", false),
                ("2011-12-30T09:59:59Z", false),
                ("2011-12-30T10:00:00Z", false),
                ("2011-12-31T09:59:59Z", false),
            ],
        ),
        (
            "America/Goose_Bay",
            "1988-10-30",
            [
                ("1988-10-30T02:00:59Z", true),
                ("1988-10-30T02:01:00Z", false),
                ("1988-10-30T03:59:59Z", false),
                ("1988-10-30T04:00:00Z", true),
            ],
        ),
        (
            "America/Goose_Bay",
            "1988-10-29",
            [
                ("1988-10-30T02:00:59Z", false),
                ("1988-10-30T02:01:00Z", true),
                ("1988-10-30T03:59:59Z", true),
                ("1988-10-30T04:00:00Z", false),
            ],
        ),
    ] {
        let conn = fixture();
        conn.execute(
            "INSERT INTO \"user\"(user_id,display_timezone_name,role,account_status,theme,theme_accent,is_verified,is_active,created_at,updated_at)
             VALUES ('synthetic',?1,'user','active','light','warm',1,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            [name],
        ).unwrap();
        conn.execute(
            "UPDATE chat_chapter SET status='archived',active_marker=NULL WHERE id=1",
            [],
        )
        .unwrap();
        let zone = TimeZone::get(name).unwrap();
        let day: Date = date.parse().unwrap();
        let mut expected = Vec::new();
        for (index, (instant, expected_membership)) in probes.into_iter().enumerate() {
            let instant: Timestamp = instant.parse().unwrap();
            assert_eq!(
                instant.to_zoned(zone.clone()).date() == day,
                expected_membership
            );
            let id = index as i64 + 1;
            conn.execute(
                "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,message_type,role,channel,timestamp,vector_status,memory_eligible,created_at,updated_at)
                 VALUES (?1,'synthetic',1,1,'边界','text','user','chat',?2,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![id, instant.as_second()],
            ).unwrap();
            if expected_membership {
                expected.push(id);
            }
        }
        expected.reverse();
        let range =
            json!({"role_id":1,"chapter_id":1,"date_from":date,"date_to":date,"detailed":true});
        let result = search_history(&conn, OWNER, &range).unwrap();
        let actual: Vec<_> = result["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].as_i64().unwrap())
            .collect();
        assert_eq!(actual, expected, "{name} {date}");
        assert_eq!(result["total"], expected.len());
        let month = history_days(
            &conn,
            OWNER,
            &json!({"role_id":1,"chapter_id":1,"month":&date[..7],"detailed":true}),
        )
        .unwrap();
        let count = month["days"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["date"] == date)
            .map_or(0, |row| row["count"].as_u64().unwrap());
        assert_eq!(count as usize, expected.len(), "{name} {date}");
    }
}

#[test]
fn stored_text_uses_character_limit_and_history_uses_utf8_budget() {
    for alphabet in ["a", "é", "文", "🍎", "e\u{301}人🍎"] {
        let make_text = |size| alphabet.chars().cycle().take(size).collect::<String>();
        for size in [0, 1, 3999, 4000, 4001] {
            let mut conn = fixture();
            let text = make_text(size);
            let tx = conn.transaction().unwrap();
            let result = enqueue(&tx, OWNER, &send("limit", &text), 1.0);
            assert_eq!(
                result.is_ok(),
                (1..=4000).contains(&size),
                "字符上限 {alphabet} {size}"
            );
            tx.commit().unwrap();
            let rows = history(&conn, OWNER, &json!({"role_id":1})).unwrap();
            if result.is_ok() {
                assert_eq!(rows[0]["message"].as_str(), Some(text.as_str()));
            } else {
                assert!(rows.as_array().unwrap().is_empty());
            }
        }

        let mut conn = fixture();
        let tx = conn.transaction().unwrap();
        let mut sent = Vec::new();
        for i in 0..8 {
            let text = format!("{i}{}", make_text(3999));
            // 让这八条消息属于同一轮。早期版本从第一条输入起仅等待 0.35 秒。
            let sent_at = 1.0 + i as f64 / 100.0;
            enqueue(&tx, OWNER, &send(&format!("budget-{i}"), &text), sent_at).unwrap();
            sent.push(text);
        }
        let claimed = claim(&tx, OWNER, 100.0).unwrap().unwrap();
        let turns = claimed.input["messages"].as_array().unwrap();
        let system = turns[0]["content"].as_str().unwrap();
        let mut available = 23000usize - system.len();
        let mut expected = Vec::new();
        for text in sent.iter().rev() {
            // 每条普通文字为封装预留 32 字节；超过余量时舍弃更早的历史。
            if text.len() + 32 > available {
                break;
            }
            available -= text.len() + 32;
            expected.push(text.as_str());
        }
        expected.reverse();
        let observed: Vec<_> = turns[1..]
            .iter()
            .map(|v| v["content"].as_str().unwrap())
            .collect();
        assert_eq!(observed, expected, "按字节预算保留最新完整消息 {alphabet}");
        assert_eq!(observed.last().copied(), sent.last().map(String::as_str));
    }
}

#[test]
fn shared_rules_photo_locators() {
    let mut observations = Vec::new();
    for length in [0, 63, 64, 65] {
        for symbol in ['a', 'f', '0', '9', 'A', 'g', '.', '角'] {
            for prefix in ["t2-local-media:", "https://example.invalid/"] {
                let url = format!("{prefix}{}", symbol.to_string().repeat(length));
                let accepted = prefix == "t2-local-media:" && length == 64
                    && matches!(symbol, 'a' | 'f' | '0' | '9');
                assert_eq!(super::enqueue::valid_photo(&url), accepted);
                observations.push(accepted);
            }
        }
    }
    println!("SHARED_RULES client-photo-locators: {}", json!(observations));
}
