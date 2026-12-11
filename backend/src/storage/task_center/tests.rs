use super::*;

#[test]
fn mixed_task_pages_preserve_cached_payload_order_counts_and_account_scope() {
    const OWNER: &str = "fixture";
    const WHEN: &str = "2026-11-30 10:00:00";
    let db = super::super::test_db();
    let millis: i64 = db
        .query_row("SELECT unixepoch(?1)*1000", [WHEN], |row| row.get(0))
        .unwrap();
    db.execute(
        "INSERT INTO relationship_lifecycle_task
         (id,owner_user_id,role_id,op,status,created_at,updated_at)
         VALUES (1,?1,7,'restore','cancelled',?2,?2)",
        params![OWNER, WHEN],
    )
    .unwrap();
    let local = device_task_page(&db, OWNER, None).unwrap()["tasks"][0].clone();
    assert_eq!(local["started_at_ms"], millis);
    assert_eq!(
        report(&db, OWNER, "diary", None, None, 30).unwrap()["tasks"],
        json!([])
    );

    let mut expected = vec![local.clone()];
    for index in 1..=61 {
        let kind = if index % 2 == 0 { "diary" } else { "schedule" };
        let state = match index % 3 {
            0 => "working",
            1 => "failed",
            _ => "succeeded",
        };
        let key = format!("cloud-{index}");
        let payload = json!({
            "task_id":key, "task_type":kind, "status":state, "started_at_ms":null,
            "result":{"old_handle":format!("old-{index}")}
        });
        db.execute(
            "INSERT INTO shared_task_cache (owner_user_id,task_key,kind,state,created_ms,item)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![OWNER, key, kind, state, millis, payload.to_string()],
        )
        .unwrap();
        expected.push(payload);
    }
    expected.reverse();
    db.execute(
        "INSERT INTO shared_task_cache (owner_user_id,task_key,kind,state,created_ms,item)
         VALUES ('other','cloud-1','diary','failed',?1,'{}')",
        [millis],
    )
    .unwrap();
    for (kind, size) in [("all", 1), ("all", 30), ("diary", 29), ("schedule", 30)] {
        let expected: Vec<_> = expected
            .iter()
            .filter(|item| kind == "all" || item["task_type"] == kind)
            .cloned()
            .collect();
        let active = expected
            .iter()
            .filter(|item| item["status"] == "working")
            .count();
        let failed = expected
            .iter()
            .filter(|item| item["status"] == "failed")
            .count();
        let mut cursor = None;
        for (index, entries) in expected.chunks(size).enumerate() {
            let page = report(&db, OWNER, kind, cursor.as_deref(), None, size as i64).unwrap();
            assert_eq!(page["tasks"], json!(entries));
            assert_eq!(page["active_count"], active);
            assert_eq!(page["failed_count"], failed);
            assert_eq!(page["has_more"], (index + 1) * size < expected.len());
            cursor = page["next_cursor"].as_str().map(str::to_owned);
        }
        assert!(cursor.is_none());
    }
    assert_eq!(
        device_task_page(&db, OWNER, None).unwrap()["tasks"],
        json!([local])
    );
    assert_eq!(
        report(&db, OWNER, "all", None, Some(7), 30).unwrap()["tasks"],
        json!([local])
    );
    let other = report(&db, "other", "all", None, None, 30).unwrap();
    assert_eq!(other["tasks"][0]["status"], "failed");
    assert_eq!(other["tasks"][0]["can_retry"], false);
    assert_eq!(other["failed_count"], 1);
    assert!(report(&db, OWNER, "diary", Some("all:0:shared:1"), None, 30).is_err());
}

#[test]
fn completed_legacy_relationship_is_a_success_in_the_report() {
    let db = super::super::test_db();
    db.execute(
        "INSERT INTO relationship_lifecycle_task(owner_user_id,role_id,op,status,created_at,updated_at)
         VALUES ('fixture',7,'end_romantic','completed','2026-11-30','2026-11-30')",
        [],
    )
    .unwrap();
    let page = report(&db, "fixture", "relationship", None, Some(7), 30).unwrap();
    assert_eq!(page["tasks"][0]["status"], "succeeded");
    assert_eq!(page["failed_count"], 0);
}

#[test]
fn saved_task_states_agree_across_lists_details_filters_and_totals() {
    const OWNER: &str = "matrix";
    const WHEN: &str = "2026-11-30 10:00:00";
    const RELATIONSHIP: &str = "relationship";
    let db = super::super::test_db();
    db.execute_batch(
        "INSERT INTO role_character(owner_user_id,role_id,role_name,base_valence,base_arousal,
           base_control,base_trust,base_distance,base_boundary,valence,arousal,control,trust,
           distance,boundary,created_at,updated_at)
         VALUES ('matrix',7,'合成角色',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,'today','today'),
                ('matrix',8,'另一角色',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,'today','today');
         INSERT INTO chat_chapter(id,user_id,role_id,lineage_id,title,status,active_marker,created_at,updated_at)
         VALUES (10,'matrix',7,'line','历史会话','active','active','today','today');
         INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,vector_status,
             memory_eligible,created_at,updated_at)
         VALUES (20,'matrix',7,10,'合成消息','user','web',0,1,'today','today');",
    )
    .unwrap();

    let sources: &[(&str, &[(&str, &str)])] = &[
        (
            CHAT,
            &[
                ("queued", "queued"),
                ("generating", "working"),
                ("persisted", "working"),
                ("delivering", "working"),
                ("completed", "succeeded"),
                ("failed", "failed"),
                ("uncertain", "failed"),
                ("stopped", "cancelled"),
            ],
        ),
        (
            RELATIONSHIP,
            &[
                ("completed", "succeeded"),
                ("failed", "failed"),
                ("cancelled", "cancelled"),
                ("uncertain", "failed"),
                ("previewed", ""),
            ],
        ),
        (
            WORKSHOP,
            &[
                ("pending", "queued"),
                ("running", "working"),
                ("cancelling", "cancelling"),
                ("succeeded", "succeeded"),
                ("failed", "failed"),
                ("cancelled", "cancelled"),
                ("unrecognized", "failed"),
            ],
        ),
        (
            AVATAR,
            &[
                ("pending", "queued"),
                ("running", "working"),
                ("succeeded", "succeeded"),
                ("failed", "failed"),
                ("cancelled", "cancelled"),
                ("uncertain", "failed"),
            ],
        ),
        (
            EMBEDDING,
            &[
                ("pending", "queued"),
                ("processing", "working"),
                (" Running ", "working"),
                ("completed", "succeeded"),
                ("success", "succeeded"),
                (" SUCCEEDED ", "succeeded"),
                ("failed", "failed"),
                ("cancelled", "cancelled"),
                ("uncertain", "failed"),
                ("unrecognized", "failed"),
            ],
        ),
        (
            "diary",
            &[
                ("queued", "queued"),
                ("working", "working"),
                ("cancelling", "cancelling"),
                ("succeeded", "succeeded"),
                ("failed", "failed"),
                ("cancelled", "cancelled"),
                ("uncertain", "failed"),
                ("unrecognized", "failed"),
            ],
        ),
    ];
    let mut expected = HashMap::new();
    let mut unconfirmed = Vec::new();
    for &(kind, states) in sources {
        for &(raw, status) in states {
            let number = expected.len() + 100;
            let key = format!("{kind}-{number}-{raw}");
            let finish = "2026-11-30 11:00:00";
            let displayed_id = match kind {
                CHAT => {
                    db.execute(
                        "INSERT INTO local_chat_job(id,owner_user_id,role_id,chapter_id,lineage_id,boundary_version,
                         user_message_id,operation_id,input_digest,request_id,status,due_at,created_at)
                         VALUES (?1,?2,7,10,'line',0,20,?3,'fixture',?3,?4,1,unixepoch(?5))",
                        params![number,OWNER,key,raw,WHEN],
                    ).unwrap();
                    number.to_string()
                }
                RELATIONSHIP => {
                    db.execute(
                        "INSERT INTO relationship_lifecycle_task
                         (id,owner_user_id,role_id,op,status,created_at,updated_at)
                         VALUES (?1,?2,7,'restore',?3,?4,?5)",
                        params![number, OWNER, raw, WHEN, finish],
                    )
                    .unwrap();
                    number.to_string()
                }
                WORKSHOP => {
                    db.execute(
                        "INSERT INTO workshop_task(task_id,owner_user_id,queue_scope,kind,state,phase,
                           payload_version,request_json,shards_json,shared_json,result_json,warnings_json,
                           started_at_ms,attempt_count,created_at,updated_at)
                         VALUES (?1,?2,?3,'creation',?4,'fixture',1,'{}','[]','{}','{\"character_id\":7}',
                           '[]',unixepoch(?5)*1000,0,?5,?5)",
                        params![key,OWNER,workshop::CREATION_SCOPE,raw,WHEN],
                    ).unwrap();
                    key
                }
                AVATAR => {
                    let phase = if raw == "cancelled" {
                        "cancel_sent"
                    } else {
                        "fixture"
                    };
                    let code = match raw {
                        "uncertain" => Some("AVATAR_UPSTREAM_UNKNOWN"),
                        "failed" => Some("AVATAR_GENERATION_FAILED"),
                        _ => None,
                    };
                    db.execute(
                        "INSERT INTO avatar_generation_task(owner_user_id,task_id,role_id,queue_scope,state,
                           phase,error_code,attempt_count,created_at,updated_at)
                         VALUES (?1,?2,7,?3,?4,?5,?6,0,?7,?7)",
                        params![OWNER,key,workshop::avatar::LOCAL_SCOPE,raw,phase,code,WHEN],
                    ).unwrap();
                    key
                }
                EMBEDDING => {
                    db.execute(
                        "INSERT INTO embedding_task(user_id,task_id,role_id,lineage_id,expected_timeline_id,
                             work_items_json,claim_attempts,total_items,completed_items,status,created_at,updated_at)
                         VALUES (?1,?2,7,'line',10,'[]',1,0,0,?3,?4,?4)",
                        params![OWNER,key,raw,WHEN],
                    ).unwrap();
                    key
                }
                _ => {
                    let value = json!({"task_id":key,"task_type":kind,"status":raw,
                        "status_message":"已保存详情","can_cancel":true,"can_retry":true});
                    db.execute(
                        "INSERT INTO shared_task_cache(owner_user_id,task_key,kind,state,created_ms,item)
                         VALUES (?1,?2,?3,?4,unixepoch(?5)*1000,?6)",
                        params![OWNER,key,kind,raw,WHEN,value.to_string()],
                    ).unwrap();
                    key
                }
            };
            if !status.is_empty() {
                if matches!(raw, "uncertain" | "unrecognized") {
                    unconfirmed.push((kind, displayed_id.clone()));
                }
                expected.insert((kind, displayed_id), status);
            }
        }
    }

    // Preview and account-action rows are not tasks in this role's retained relationship history.
    db.execute_batch(
        "INSERT INTO relationship_lifecycle_task(owner_user_id,role_id,op,status,created_at,updated_at)
         VALUES ('matrix',7,'export_data','completed','today','today'),
                ('matrix',7,'delete_account','completed','today','today'),
                ('matrix',8,'restore','cancelled','today','today'),
                ('different',7,'restore','failed','today','today');",
    ).unwrap();
    let other_role_id = db.last_insert_rowid() - 1;
    expected.insert((RELATIONSHIP, other_role_id.to_string()), "cancelled");

    let mut observed = HashMap::new();
    for (filter, role, page_size) in [
        ("all", None, 1),
        ("all", None, 29),
        ("all", None, 30),
        ("all", Some(7), 30),
        (RELATIONSHIP, Some(8), 1),
        ("diary", None, 29),
        ("embedding", None, 30),
    ] {
        let visible: HashMap<_, _> = expected
            .iter()
            .filter(|((kind, id), _)| {
                (filter == "all" || filter == *kind)
                    && match role {
                        Some(7) => *kind != "diary" && id != &other_role_id.to_string(),
                        Some(8) => *kind == RELATIONSHIP && id == &other_role_id.to_string(),
                        _ => true,
                    }
            })
            .map(|(key, state)| (key.clone(), *state))
            .collect();
        let active = visible
            .values()
            .filter(|s| matches!(**s, "queued" | "working" | "cancelling"))
            .count();
        let failed = visible.values().filter(|s| **s == "failed").count();
        let mut cursor = None;
        let mut seen = HashMap::new();
        loop {
            let page = report(&db, OWNER, filter, cursor.as_deref(), role, page_size).unwrap();
            assert_eq!(page["active_count"], active, "active {filter} {role:?}");
            assert_eq!(page["failed_count"], failed, "unfinished {filter} {role:?}");
            for row in page["tasks"].as_array().unwrap() {
                let kind = sources
                    .iter()
                    .find(|(kind, _)| row["task_type"] == *kind)
                    .unwrap()
                    .0;
                let id = row["task_id"].as_str().unwrap().to_owned();
                let key = (kind, id);
                assert!(seen
                    .insert(key.clone(), row["status"].as_str().unwrap().to_owned())
                    .is_none());
                observed.insert(key, row.clone());
            }
            cursor = page["next_cursor"].as_str().map(str::to_owned);
            assert_eq!(page["has_more"], cursor.is_some());
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(seen.len(), visible.len());
        for (key, value) in visible {
            assert_eq!(seen[&key], value, "{key:?}");
        }
    }

    for (kind, id) in unconfirmed {
        let item = &observed[&(kind, id)];
        assert_eq!(item["can_retry"], false);
        assert!(
            item["status_message"].as_str().unwrap().contains("确认"),
            "{item}"
        );
    }
    for ((kind, id), item) in observed {
        match kind {
            EMBEDDING => {
                let detail = embedding_item(&db, OWNER, &id).unwrap();
                assert_eq!(detail, item);
                assert_eq!(detail["can_retry"], false);
                let trace = embedding_memories(&db, OWNER, 7, &id, 0, 50).unwrap();
                assert_eq!(trace["task_status"], detail["status"]);
                assert!(trace["recorded_task_status"].is_string());
            }
            AVATAR => {
                assert_eq!(avatar_item(&db, OWNER, &id).unwrap(), item);
                assert_eq!(
                    item["can_retry"],
                    item["error_code"] == "AVATAR_GENERATION_FAILED"
                );
                if item["status"] == "cancelled" {
                    assert!(item["status_message"]
                        .as_str()
                        .unwrap()
                        .contains("可能计费"));
                }
            }
            WORKSHOP => assert_eq!(workshop_item(&db, OWNER, &id).unwrap(), item),
            _ => {}
        }
    }
    assert_eq!(
        report(&db, "different", "all", None, None, 30).unwrap()["failed_count"],
        1
    );
    let empty = report(&db, OWNER, "schedule", None, Some(7), 30).unwrap();
    assert_eq!(
        empty,
        json!({"tasks":[],"active_count":0,"failed_count":0,"has_more":false,"next_cursor":null})
    );
}
