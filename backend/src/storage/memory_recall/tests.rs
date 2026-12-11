use super::*;

const OWNER: &str = "account";
const SCOPE: RecallScope<'static> = RecallScope {
    owner: OWNER,
    role_id: 1,
    lineage_id: "active",
};

fn fixture() -> Connection {
    let conn = crate::storage::test_db();
    conn.execute_batch(
        "INSERT INTO role_character(owner_user_id,role_id,role_name,
            base_valence,base_arousal,base_control,base_trust,base_distance,base_boundary,
            valence,arousal,control,trust,distance,boundary,created_at,updated_at)
         VALUES('account',1,'角色',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,'today','today');
         INSERT INTO chat_chapter(id,user_id,role_id,lineage_id,title,status,active_marker,
                     parent_chapter_id,forked_from_history_id,created_at,updated_at)
         VALUES(1,'account',1,'old','之前','archived',NULL,NULL,NULL,'today','today'),
               (2,'account',1,'active','当前','active','active',1,10,'today','today');
         INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,
                     vector_status,memory_eligible,created_at,updated_at)
         VALUES(10,'account',1,1,'消息','user','web',0,1,'today','today'),
               (11,'account',1,1,'分岔之后','user','web',0,1,'today','today'),
               (12,'account',1,2,'当前','user','web',0,1,'today','today');",
    )
    .unwrap();
    conn
}

fn add_record(
    conn: &Connection,
    id: i64,
    text: &str,
    scope: RecallScope<'_>,
    sources: Value,
    metadata: Value,
) {
    let revision = format!("revision-{id}-1");
    let seeded = sources == json!([]);
    conn.execute(
        "INSERT INTO memory_record(id,user_id,role_id,lineage_id,memory_type,memory_key,memory_kind,perspective,
            validity_status,current_revision_no,current_revision_id,content,source_history_ids,importance,
            confidence,emotional_intensity,recurrence_count,access_count,is_archived,is_seed,metadata_json,created_at,updated_at)
         VALUES(?1,?2,?3,?4,'long_term',?5,'fact','user','active',1,?5,?6,?7,.6,.7,0,0,0,0,?8,?9,'today','today')",
        params![id,scope.owner,scope.role_id,scope.lineage_id,revision,text,sources.to_string(),seeded,metadata.to_string()]
    ).unwrap();
    conn.execute(
        "INSERT INTO memory_revision(revision_id,owner_user_id,role_id,lineage_id,memory_record_id,revision_no,
            operation,validity_status,memory_kind,perspective,content,importance,confidence,emotional_intensity,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,1,'create','active','fact','user',?6,.6,.7,0,'today','today')",
        params![revision,scope.owner,scope.role_id,scope.lineage_id,id,text]
    ).unwrap();
}

fn recall_reference(id: i64) -> RecallCandidate {
    RecallCandidate { id, revision_id: format!("revision-{id}-1") }
}

#[test]
fn supplied_old_correction_still_precedes_newer_unrelated_facts() {
    // 先测历史故障的边界：相关更正刚被十二条无关更正挤出最近窗口。
    for newer in [12, 11, 13, 24, 1, 0] {
        for older in [0, 3, 12] {
            let conn = fixture();
            let corrected = older + 1;
            let stale_id = corrected + 1;
            for id in 1..=(stale_id + newer) {
                if id == corrected {
                    add_record(
                        &conn,
                        id,
                        "墨绿色只用来绘画",
                        SCOPE,
                        json!([12]),
                        json!({"user_confirmed_fact":true}),
                    );
                } else if id == stale_id {
                    add_record(&conn, id, "墨绿色旧消息", SCOPE, json!([12]), json!({}));
                } else {
                    add_record(
                        &conn,
                        id,
                        "无关更正",
                        SCOPE,
                        json!([]),
                        json!({"user_confirmed_fact":true}),
                    );
                }
            }
            let stale = RecallCandidate {
                id: stale_id,
                revision_id: format!("revision-{stale_id}-1"),
            };
            for limit in [1, 2, 6] {
                let case = (newer, older, limit);
                let references = [stale.clone(), recall_reference(corrected)];
                let prompt = compile_recall(&conn, SCOPE, &references, limit).unwrap();
                assert_eq!(
                    prompt.first().map(|fact| fact.id),
                    Some(corrected),
                    "{case:?}"
                );
                assert_eq!(
                    prompt.len(),
                    ((older + newer + 1) as usize).min(MAX_CORRECTIONS),
                    "{case:?}"
                );
                let reread =
                    compile_recall(&conn, SCOPE, std::slice::from_ref(&stale), limit).unwrap();
                assert!(reread.iter().all(|fact| fact.id != stale_id), "{case:?}");
            }
        }
    }
}

#[test]
fn editing_the_title_and_tags_preserves_fact_authority_and_revision() {
    let mut conn = fixture();
    add_record(&conn, 1, "同一正文", SCOPE, json!([12]), json!({}));
    let tx = conn.transaction().unwrap();
    let changed = correct_memory(
        &tx,
        SCOPE,
        1,
        &json!({"expected_revision_id":"revision-1-1",
        "content":"同一正文","title":"修改标题","summary":"新摘要","tags":["图片"]}),
    )
    .unwrap();
    assert_eq!(changed["current_revision_id"], "revision-1-1");
    assert_eq!(changed["title"], "修改标题");
    assert_eq!(changed["summary"], "新摘要");
    assert_eq!(
        changed["presentation"]["correction_authority_active"],
        false
    );
    assert_eq!(
        tx.query_row(
            "SELECT count(*) FROM memory_revision WHERE memory_record_id=1",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
fn forgetting_an_expired_hidden_record_erases_all_revisions_and_linked_copies() {
    let mut conn = fixture();
    add_record(&conn, 1, "原有独特正文", SCOPE, json!([12]), json!({}));
    add_record(&conn, 2, "溯源的独特摘要", SCOPE, json!([]), json!({}));
    add_record(&conn, 3, "未引用的正文", SCOPE, json!([]), json!({}));
    let tx = conn.transaction().unwrap();
    correct_memory(
        &tx,
        SCOPE,
        1,
        &json!({"expected_revision_id":"revision-1-1","content":"新版本的独特正文"}),
    )
    .unwrap();
    tx.execute("UPDATE memory_revision SET source_memory_revision_ids='[\"revision-1-1\"]' WHERE memory_record_id=2", []).unwrap();
    tx.execute("UPDATE memory_record SET expires_at=1,metadata_json='{\"continuity_hidden\":true}' WHERE id=1", []).unwrap();
    assert!(load(&tx, SCOPE, 1).unwrap().is_none());
    assert_eq!(forget_memory(&tx, SCOPE, 1).unwrap()["forgotten"], true);
    assert_eq!(forget_memory(&tx, SCOPE, 1).unwrap()["forgotten"], true);
    assert_eq!(tx.query_row("SELECT count(*) FROM memory_record WHERE id IN (1,2) AND validity_status='forgotten' AND content='' AND metadata_json IS NULL",[],|row| row.get::<_,i64>(0)).unwrap(), 2);
    assert_eq!(tx.query_row("SELECT count(*) FROM memory_revision WHERE memory_record_id IN (1,2) AND content='' AND title IS NULL AND summary IS NULL",[],|row| row.get::<_,i64>(0)).unwrap(), 3);
    assert_eq!(
        tx.query_row(
            "SELECT count(*) FROM memory_record_fts WHERE memory_record_fts MATCH '独'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        load(&tx, SCOPE, 3).unwrap().unwrap().fact.text,
        "未引用的正文"
    );
}

#[test]
fn forgetting_suppresses_the_record_and_derived_diary_inputs() {
    let mut conn = fixture();
    add_record(&conn, 1, "我喜欢雨天喝咖啡", SCOPE, json!([12]), json!({}));
    let date = jiff::civil::Date::new(2026, 11, 14).unwrap();
    let at = date
        .at(3, 0, 0, 0)
        .to_zoned(jiff::tz::TimeZone::UTC)
        .unwrap()
        .timestamp()
        .as_second();
    conn.execute("UPDATE chat_history SET timestamp=?1 WHERE id=12", [at])
        .unwrap();
    let tx = conn.transaction().unwrap();
    let first = forget_memory(&tx, SCOPE, 1).unwrap();
    assert_eq!(forget_memory(&tx, SCOPE, 1).unwrap(), first);
    assert_eq!(
        diary_sources(
            &tx,
            SCOPE,
            2,
            date,
            jiff::tz::TimeZone::get("Asia/Taipei").expect("内置 IANA 时区")
        )
        .unwrap()["messages"],
        json!([])
    );
    let candidate = RecallCandidate {
        id: 1,
        revision_id: "revision-1-1".into(),
    };
    assert!(compile_recall(&tx, SCOPE, &[candidate], 5)
        .unwrap()
        .is_empty());
}

#[test]
fn frozen_source_page_never_substitutes_corrected_content() {
    let mut conn = fixture();
    add_record(&conn, 1, "原文", SCOPE, json!([]), json!({}));
    add_record(&conn, 2, "来源摘要", SCOPE, json!([]), json!({}));
    conn.execute("UPDATE memory_revision SET source_memory_revision_ids='[\"revision-1-1\"]' WHERE memory_record_id=2", []).unwrap();
    let request = json!({"revision_id":"revision-2-1"});
    let page = source_memory_page(&conn, SCOPE, 2, &request).unwrap();
    assert_eq!(page["items"][0]["content"], "原文");
    let tx = conn.transaction().unwrap();
    correct_memory(
        &tx,
        SCOPE,
        1,
        &json!({"expected_revision_id":"revision-1-1","content":"修正","tags":["读书"],"importance":0.85}),
    )
    .unwrap();
    assert!(correct_memory(
        &tx,
        SCOPE,
        1,
        &json!({"expected_revision_id":"revision-1-1","content":"陈旧修改"})
    )
    .is_err());
    tx.commit().unwrap();
    let dashboard = memory_dashboard(&conn, SCOPE).unwrap();
    assert!(dashboard["long_term"]
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["id"] == 1
            && entry["tags"] == json!(["读书"])
            && entry["importance"] == 0.85));
    let stale = json!({"revision_id":"revision-2-1","snapshot":page["snapshot"]});
    assert!(source_memory_page(&conn, SCOPE, 2, &stale).is_err());
    let page = source_memory_page(&conn, SCOPE, 2, &request).unwrap();
    assert_eq!(page["items"][0]["reason"], "source_changed");
    assert!(page["items"][0].get("content").is_none());
}

#[test]
fn source_message_cursor_expires_when_the_visible_snapshot_changes() {
    let conn = fixture();
    add_record(&conn, 1, "摘要", SCOPE, json!([12, 10, 12]), json!({}));
    add_record(&conn, 2, "分岔后的摘要", SCOPE, json!([11]), json!({}));
    let first = source_message_page(
        &conn,
        SCOPE,
        1,
        &json!({"revision_id":"revision-1-1","after_id":0,"limit":1}),
    )
    .unwrap();
    assert_eq!(first["items"][0]["id"], 10);
    assert_eq!(first["next_after_id"], 10);
    let cursor = json!({"revision_id":"revision-1-1","after_id":10,"snapshot":first["snapshot"]});
    assert_eq!(
        source_message_page(&conn, SCOPE, 1, &cursor).unwrap()["items"][0]["id"],
        12
    );
    assert!(source_message_page(
        &conn,
        SCOPE,
        2,
        &json!({"revision_id":"revision-2-1","after_id":0})
    )
    .is_err());
    conn.execute("UPDATE chat_history SET memory_eligible=0 WHERE id=12", [])
        .unwrap();
    assert!(source_message_page(&conn, SCOPE, 1, &cursor).is_err());
}

#[test]
fn memory_history_counts_and_paginates_inactive_memories() {
    let conn = fixture();
    add_record(&conn, 1, "当前", SCOPE, json!([10]), json!({}));
    add_record(&conn, 2, "已到期", SCOPE, json!([12]), json!({}));
    add_record(
        &conn,
        3,
        "永久遗忘的正文",
        SCOPE,
        json!([12]),
        json!({"forgotten_by_user":true}),
    );
    conn.execute("UPDATE memory_record SET expires_at=1 WHERE id=2", [])
        .unwrap();
    let first = memory_history(&conn, SCOPE, &json!({"offset":0,"limit":1})).unwrap();
    assert_eq!(first["current_count"], 1);
    assert_eq!(first["history_count"], 2);
    assert_eq!(first["has_more"], true);
    assert_eq!(first["items"][0]["content"], "");
    assert_eq!(
        first["items"][0]["presentation"]["reason"],
        "user_forgotten"
    );
    let second = memory_history(&conn, SCOPE, &json!({"offset":1,"limit":1})).unwrap();
    assert_eq!(second["has_more"], false);
    assert_eq!(second["items"][0]["presentation"]["reason"], "ttl_expired");
}

#[test]
fn memory_controls_are_idempotent_reversible_and_respect_forget() {
    let mut conn = fixture();
    add_record(&conn, 1, "摘要", SCOPE, json!([12]), json!({}));
    let tx = conn.transaction().unwrap();
    let important = json!({"action":"mark_important"});
    // A revision stored by the former background indexer must still be removed on forget.
    tx.execute(
        "INSERT INTO t2_memory_vector(id,namespace,owner_user_id,role_id,lineage_id,memory_record_id,
          memory_revision_id,memory_revision_no,memory_type,embedding_model,embedding_dimension,embedding,text_content)
         VALUES ('saved-vector','memory_record','account',1,'active',1,'revision-1-1',1,
           'long_term','fixture-vector',2,X'0000803F00000000','旧索引正文')",
        [],
    )
    .unwrap();
    let first = set_memory_control(&tx, SCOPE, 1, &important).unwrap();
    assert_eq!(first["importance"], 1.);
    assert_eq!(first["current_revision_id"], "revision-1-1");
    assert_eq!(
        tx.query_row(
            "SELECT count(*) FROM t2_memory_vector WHERE memory_record_id=1",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        set_memory_control(&tx, SCOPE, 1, &important).unwrap()["current_revision_id"],
        first["current_revision_id"]
    );
    assert_eq!(
        set_memory_control(
            &tx,
            SCOPE,
            1,
            &json!({"action":"mark_important","enabled":false})
        )
        .unwrap()["importance"],
        0.6
    );
    set_memory_control(&tx, SCOPE, 1, &json!({"action":"hide_from_continuity"})).unwrap();
    assert_eq!(
        memory_history(&tx, SCOPE, &json!({"offset":0,"limit":5})).unwrap()["items"][0]
            ["presentation"]["reason"],
        "continuity_hidden"
    );
    set_memory_control(
        &tx,
        SCOPE,
        1,
        &json!({"action":"hide_from_continuity","enabled":false}),
    )
    .unwrap();
    forget_memory(&tx, SCOPE, 1).unwrap();
    let remaining: i64 = tx.query_row(
        "SELECT count(*) FROM t2_memory_vector WHERE id='saved-vector'",
        [],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(remaining, 0);
    assert!(set_memory_control(&tx, SCOPE, 1, &important).is_err());
    assert_eq!(
        memory_history(&tx, SCOPE, &json!({"offset":0,"limit":5})).unwrap()["items"][0]["content"],
        ""
    );
}

#[test]
fn consolidation_batch_counts_eligible_messages_after_filtering() {
    let db = fixture();
    for id in 12..=25 {
        db.execute(
            "INSERT OR REPLACE INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,
                vector_status,memory_eligible,created_at,updated_at)
             VALUES(?1,'account',1,2,?2,'user','web',0,1,'today','today')",
            params![id, if id < 25 { "我们已经是恋人" } else { "保留普通偏好" }],
        ).unwrap();
    }
    let sources = consolidation_sources(&db, SCOPE, 2).unwrap();
    assert_eq!(
        sources,
        json!([{"id":25,"role":"user","text":"保留普通偏好"}])
    );
}

#[test]
fn consolidation_commits_sources_and_rejects_a_stale_batch() {
    let mut db = fixture();
    let snapshot = crate::life::consolidation_snapshot(&db, OWNER, 1).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute("UPDATE chat_history SET memory_eligible=0 WHERE id=12", [])
        .unwrap();
    assert!(crate::life::save_consolidation(&tx, OWNER, 1, &snapshot, "[\"普通偏好\"]").is_err());
    tx.execute("UPDATE chat_history SET memory_eligible=1 WHERE id=12", [])
        .unwrap();
    let saved =
        crate::life::save_consolidation(&tx, OWNER, 1, &snapshot, "[\"普通偏好\"]").unwrap();
    assert_eq!(saved["processed"], 1);
    assert!(crate::life::save_consolidation(&tx, OWNER, 1, &snapshot, "[\"重复事实\"]").is_err());
    tx.commit().unwrap();
    let dashboard = memory_dashboard(&db, SCOPE).unwrap();
    assert_eq!(
        dashboard["short_term"][0]["source_history_ids"],
        json!([12])
    );
    assert_eq!(dashboard["short_term"].as_array().unwrap().len(), 1);
    assert_eq!(consolidation_sources(&db, SCOPE, 2).unwrap(), json!([]));
}

#[test]
fn diary_inputs_use_only_visible_conversation_on_the_role_day() {
    let conn = fixture();
    let date = jiff::civil::Date::new(2026, 11, 14).unwrap();
    let at = date
        .at(3, 0, 0, 0)
        .to_zoned(jiff::tz::TimeZone::UTC)
        .unwrap()
        .timestamp()
        .as_second();
    conn.execute("UPDATE chat_history SET timestamp=?1", [at])
        .unwrap();
    let sources = diary_sources(
        &conn,
        SCOPE,
        2,
        date,
        jiff::tz::TimeZone::get("Asia/Taipei").expect("内置 IANA 时区"),
    )
    .unwrap();
    assert_eq!(
        sources["messages"],
        json!([{"id":12,"role":"user","text":"当前"}])
    );
    assert_eq!(sources["life"], json!([]));
    assert!(diary_sources(
        &conn,
        SCOPE,
        1,
        date,
        jiff::tz::TimeZone::get("Asia/Taipei").expect("内置 IANA 时区")
    )
    .is_err());
}

#[test]
fn diary_assigns_delayed_reply_to_its_original_local_day_only_within_the_same_chapter() {
    use jiff::tz::TimeZone;
    let date = jiff::civil::date(2026, 3, 8);
    let previous = date.yesterday().unwrap();
    let next = date.tomorrow().unwrap();
    for zone in [
        TimeZone::get("Asia/Taipei").unwrap(),
        TimeZone::get("America/Los_Angeles").unwrap(),
    ] {
        let midnight = |day: jiff::civil::Date| {
            day.at(0, 0, 0, 0)
                .to_zoned(zone.clone())
                .unwrap()
                .timestamp()
                .as_second()
        };
        for shift in [
            -1,
            0,
            midnight(next) - midnight(date) - 1,
            midnight(next) - midnight(date),
        ] {
            let player_at = midnight(date) + shift;
            let player_day = if shift < 0 {
                previous
            } else if player_at < midnight(next) {
                date
            } else {
                next
            };
            for (job_chapter, reply_day) in [(2, player_day), (1, next)] {
                let db = fixture();
                db.execute(
                    "UPDATE chat_history SET timestamp=?1 WHERE id=12",
                    [player_at],
                )
                .unwrap();
                db.execute(
                    "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,
                      timestamp,vector_status,memory_eligible,created_at,updated_at)
                    VALUES(13,'account',1,2,'迟到回复','assistant','web',?1,0,1,'today','today')",
                    [midnight(next) + 1],
                )
                .unwrap();
                db.execute("INSERT INTO local_chat_job(id,owner_user_id,role_id,chapter_id,boundary_version,
                      user_message_id,operation_id,input_digest,request_id,status,due_at,created_at)
                    VALUES(1,'account',1,?1,1,12,'op','digest','request','completed',0,0)", [job_chapter]).unwrap();
                db.execute("INSERT INTO local_chat_part(job_id,part_index,message,message_type,due_at,history_id)
                    VALUES(1,0,'迟到回复','text',0,13)", []).unwrap();
                for day in [previous, date, next] {
                    let diary = diary_sources(&db, SCOPE, 2, day, zone.clone()).unwrap();
                    let mut expected = Vec::new();
                    if day == player_day {
                        expected.push(json!({"id":12,"role":"user","text":"当前"}));
                    }
                    if day == reply_day {
                        expected.push(json!({"id":13,"role":"assistant","text":"迟到回复"}));
                    }
                    assert_eq!(
                        diary["messages"],
                        json!(expected),
                        "{zone:?} {shift} {job_chapter} {day}"
                    );
                }
            }
        }
    }
}


#[test]
fn relationship_downgrade_filters_romantic_assertions_without_erasing_sources() {
    let conn = fixture();
    conn.execute(
        "INSERT INTO bond(user_id,character_id,lineage_id,valence,arousal,control,trust,distance,
            boundary,stage,relationship_track,allow_intimate_relationship,total_messages,created_at,updated_at)
         VALUES('account',1,'active',0,.5,.5,.5,.5,.5,'close','romantic',1,1,'today','today')",
        [],
    ).unwrap();
    let text = "我们已经确认彼此是恋人。";
    add_record(&conn, 1, text, SCOPE, json!([]), json!({}));
    add_record(&conn, 2, "我们不是情侣。", SCOPE, json!([]), json!({}));
    let candidates = [1, 2].map(|id| RecallCandidate {
        id,
        revision_id: format!("revision-{id}-1"),
    });
    assert_eq!(
        compile_recall(&conn, SCOPE, &candidates, 2).unwrap().len(),
        2
    );
    conn.execute(
        "UPDATE bond SET relationship_track='companion',allow_intimate_relationship=0",
        [],
    )
    .unwrap();
    let facts = compile_recall(&conn, SCOPE, &candidates, 2).unwrap();
    assert_eq!(
        facts.iter().map(|fact| fact.id).collect::<Vec<_>>(),
        vec![2]
    );
    let original: String = conn
        .query_row(
            "SELECT content FROM memory_revision WHERE revision_id='revision-1-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(original, text);
}

#[test]
fn saved_references_filter_provenance_and_prefer_current_correction() {
    let conn = fixture();
    let correction = "我是下周五去苏州，周四不去，也没有邀请你。";
    add_record(
        &conn,
        1,
        "旧摘要称周四结伴去苏州",
        SCOPE,
        json!([10]),
        json!({}),
    );
    add_record(
        &conn,
        2,
        correction,
        SCOPE,
        json!([12]),
        json!({"user_confirmed_fact":true, "superseded_correction_history_ids":[10]}),
    );
    add_record(&conn, 3, "苏州站 near 测试街", SCOPE, json!([]), json!({}));
    add_record(&conn, 4, "苏州不可见分支", SCOPE, json!([11]), json!({}));
    add_record(
        &conn,
        5,
        "苏州已标错",
        SCOPE,
        json!([]),
        json!({"user_marked_incorrect":true}),
    );
    add_record(
        &conn,
        6,
        "苏州另外账号",
        RecallScope {
            owner: "other",
            ..SCOPE
        },
        json!([]),
        json!({}),
    );
    add_record(
        &conn,
        7,
        "苏州上一世界",
        RecallScope {
            lineage_id: "old",
            ..SCOPE
        },
        json!([]),
        json!({}),
    );
    add_record(&conn, 8, "苏州已归档", SCOPE, json!([]), json!({}));
    conn.execute("UPDATE memory_record SET is_archived=1 WHERE id=8", [])
        .unwrap();
    let selected: Vec<_> = (1..=8).map(recall_reference).collect();
    let compiled = compile_recall(&conn, SCOPE, &selected, 1).unwrap();
    assert_eq!(
        compiled.iter().map(|r| r.id).collect::<Vec<_>>(),
        vec![2, 3]
    );
    assert_eq!(compiled[0].text, correction);
    assert_eq!(compile_recall(&conn, SCOPE, &selected, 0).unwrap().len(), 1);
    conn.execute("DELETE FROM chat_history WHERE id=12", [])
        .unwrap();
    let saved_page = [recall_reference(2), recall_reference(3)];
    assert_eq!(
        compile_recall(&conn, SCOPE, &saved_page, 1)
            .unwrap()
            .iter()
            .map(|r| r.id)
            .collect::<Vec<_>>(),
        vec![3]
    );
}

#[test]
fn semantic_forgetting_preserves_names_negation_and_distinct_subjects() {
    let mut conn = fixture();
    for (id, body) in [
        (1, "我喜欢咖啡"),
        (2, "我特别喜欢咖啡"),
        (3, "我并不喜欢咖啡"),
        (4, "我妈妈喜欢咖啡"),
        (5, "我喜欢爱丽丝"),
        (6, "我喜欢喜欢丽丝"),
    ] {
        add_record(&conn, id, body, SCOPE, json!([]), json!({}));
    }
    let tx = conn.transaction().unwrap();
    forget_memory(&tx, SCOPE, 1).unwrap();
    forget_memory(&tx, SCOPE, 5).unwrap();
    let eligible = Eligibility::new(&tx, SCOPE).unwrap().unwrap();
    assert!(eligible.record(2).unwrap().is_none());
    for id in [3, 4, 6] {
        assert!(eligible.record(id).unwrap().is_some(), "record {id}");
    }
}

#[test]
fn saved_references_revalidate_revision_and_permanent_forget_across_worlds() {
    let conn = fixture();
    add_record(&conn, 1, "我喜欢雨天喝咖啡", SCOPE, json!([]), json!({}));
    let ref1 = recall_reference(1);
    add_record(
        &conn,
        2,
        "我喜爱在下雨天饮咖啡",
        SCOPE,
        json!([]),
        json!({}),
    );
    let ref2 = RecallCandidate {
        id: 2,
        revision_id: "revision-2-1".into(),
    };
    let existing = load(&conn, SCOPE, 1).unwrap().unwrap();
    let (_, slots) = suppression_tokens(&canonical_text(&existing), SCOPE);
    let [subject, polarity, predicate, object] = slots.unwrap();
    conn.execute(
        "INSERT INTO memory_tombstone(owner_user_id,role_id,lineage_id,timeline_scope,semantic_fingerprint,
            source_memory_ids,suppression_identities,suppression_generation,reason_code,user_confirmed,created_at,updated_at)
         VALUES('account',1,'old','account_role','hash','[1]',?1,1,'forget',1,'today','today')",
        [json!([{"kind":"source_free_semantic_v2","subject_hash":subject,"polarity_hash":polarity,
            "predicate_hash":predicate,"object_hash":object}]).to_string()]
    ).unwrap();
    assert!(compile_recall(&conn, SCOPE, &[ref1, ref2], 2)
        .unwrap()
        .is_empty());

    add_record(&conn, 3, "保持新修订", SCOPE, json!([]), json!({}));
    let old = recall_reference(3);
    conn.execute("UPDATE memory_record SET current_revision_id='revision-3-2',current_revision_no=2 WHERE id=3",[]).unwrap();
    conn.execute("UPDATE memory_revision SET revision_id='revision-3-2',revision_no=2 WHERE memory_record_id=3",[]).unwrap();
    assert!(compile_recall(&conn, SCOPE, &[old], 2).unwrap().is_empty());
    let new = RecallCandidate { id:3, revision_id:"revision-3-2".into() };
    let facts = compile_recall(&conn, SCOPE, &[new], 2).unwrap();
    assert_eq!(facts.len(), 1);
    assert_eq!(facts[0].revision_id, "revision-3-2");
}

#[test]
fn empty_saved_references_do_not_hide_current_corrections() {
    let conn = fixture();
    add_record(&conn, 1, "orchid", SCOPE, json!([]), json!({}));
    add_record(
        &conn,
        3,
        "correction",
        SCOPE,
        json!([12]),
        json!({"user_confirmed_fact":true}),
    );
    let facts = compile_recall(&conn, SCOPE, &[], 8).unwrap();
    assert_eq!(facts.len(), 1);
    assert_eq!(facts[0].id, 3);
    assert!(facts[0].is_correction);
}

#[test]
fn unrelated_forget_history_cannot_hide_or_reorder_visible_facts() {
    let mut conn = fixture();
    let tx = conn.transaction().unwrap();
    let mut candidates = Vec::new();
    for id in 1..=32 {
        add_record(
            &tx,
            id,
            &format!("我喜欢第 {id} 种咖啡"),
            SCOPE,
            json!([]),
            json!({}),
        );
        candidates.push(RecallCandidate {
            id,
            revision_id: format!("revision-{id}-1"),
        });
    }
    let wanted = compile_recall(&tx, SCOPE, &candidates, 32).unwrap();
    assert_eq!(wanted.len(), 32);
    let bench = std::env::var_os("T2_BENCH_FORGOTTEN").is_some();
    let stop = if bench { 1024 } else { 8 };
    for i in 0..stop {
        let separate = format!("其他记忆-{i}");
        let full = digest(&format!(
            "{}:{}:full:{separate}",
            SCOPE.owner, SCOPE.role_id
        ));
        tx.execute(
            "INSERT INTO memory_tombstone(owner_user_id,role_id,lineage_id,timeline_scope,
            semantic_fingerprint,source_history_ids,source_memory_ids,suppression_identities,
            suppression_generation,reason_code,user_confirmed,created_at,updated_at)
            VALUES(?1,?2,'old','role',?3,'[]',?4,?5,?6,'forget',1,'today','today')",
            params![
                SCOPE.owner,
                SCOPE.role_id,
                full,
                json!([i + 1000]).to_string(),
                json!([{"full_hash": full}]).to_string(),
                i + 1
            ],
        )
        .unwrap();
    }
    for _ in 0..if bench { 7 } else { 1 } {
        let started = std::time::Instant::now();
        let actual = compile_recall(&tx, SCOPE, &candidates, 32).unwrap();
        if bench {
            println!("T2_MEMORY_FILTER_US {}", started.elapsed().as_micros());
        }
        assert_eq!(actual, wanted);
    }
}

#[test]
fn forgotten_preferences_keep_each_subject_polarity_and_object_together() {
    for invert in [false, true] {
        let mut conn = fixture();
        let subjects = ["我", "她", "你们"];
        let objects = ["咖啡", "牛奶", "茶"];
        let mut facts = Vec::new();
        for (person, subject) in subjects.iter().enumerate() {
            for negative in [false, true] {
                for (item, drink) in objects.iter().enumerate() {
                    let text = format!("{subject}{}喜欢{drink}", if negative { "不" } else { "" });
                    let id = facts.len() as i64 + 1;
                    let should_hide = person == item && negative == (item == 1);
                    add_record(&conn, id, &text, SCOPE, json!([]), json!({}));
                    add_record(
                        &conn,
                        100 + id,
                        &text.replace("喜欢", "喜爱"),
                        SCOPE,
                        json!([]),
                        json!({}),
                    );
                    facts.push((id, should_hide));
                }
            }
        }
        let tx = conn.transaction().unwrap();
        let mut removed: Vec<_> = facts
            .iter()
            .filter(|(_, hide)| *hide)
            .map(|(id, _)| *id)
            .collect();
        if invert {
            removed.reverse();
        }
        for id in removed {
            forget_memory(&tx, SCOPE, id).unwrap();
        }
        let eligible = Eligibility::new(&tx, SCOPE).unwrap().unwrap();
        for (id, hidden) in facts {
            assert_eq!(
                eligible.record(100 + id).unwrap().is_none(),
                hidden,
                "alias for memory {id}"
            );
        }
    }
}

#[test]
fn diary_and_consolidation_filter_history_at_their_respective_page_boundaries() {
    let db = fixture();
    let date = jiff::civil::date(2026, 11, 14);
    let at = date
        .at(12, 0, 0, 0)
        .to_zoned(jiff::tz::TimeZone::UTC)
        .unwrap()
        .timestamp()
        .as_second();
    db.execute("DELETE FROM chat_history", []).unwrap();
    // Repeat independent source conditions across both sides of the 120-row diary window.
    let mut page_candidates = Vec::new();
    let mut visible = Vec::new();
    for id in 1..=336 {
        let case = id % 21;
        let chapter = if case == 18 { 1 } else { 2 };
        let eligible = case != 19;
        let role = if case == 20 {
            "system"
        } else if matches!(case, 0 | 1 | 9) {
            "user"
        } else {
            "assistant"
        };
        let text = if case == 1 {
            "我们已经是恋人"
        } else {
            "普通消息"
        };
        let channel = if matches!(case, 0 | 1 | 6 | 9 | 14 | 15 | 16 | 17) {
            "web"
        } else {
            "proactive"
        };
        let self_published = case == 2;
        db.execute(
            "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,timestamp,
            source_type,assistant_turn_id,vector_status,memory_eligible,created_at,updated_at)
            VALUES(?1,'account',1,?2,?3,?4,?5,?6,?7,?8,0,?9,'today','today')",
            params![
                id,
                chapter,
                text,
                role,
                channel,
                at,
                self_published.then_some("proactive_contact"),
                self_published.then(|| format!("proactive:{id}")),
                eligible
            ],
        )
        .unwrap();
        if (3..=15).contains(&case) && case != 13 {
            let owner = if case == 14 { "another" } else { OWNER };
            let event_role = if case == 15 { 4 } else { 1 };
            let lineage = if case == 8 { "old" } else { "active" };
            let content = if case == 7 { "另一条消息" } else { text };
            let status = if case == 4 { "failed" } else { "fired" };
            db.execute("INSERT INTO proactive_event(id,user_id,character_id,lineage_id,chapter_id,trigger_type,
                content,history_id,held_silence,status,invalidated_at,created_at,updated_at)
                VALUES(?1,?2,?3,?4,2,'small_life',?5,?1,0,?6,?7,'today','today')",
                params![id, owner,event_role,lineage,content,status,(case == 5).then_some(1)]).unwrap();
            if (10..=12).contains(&case) {
                db.execute("INSERT INTO event_pool_event(user_id,role_id,timeline_id,lineage_id,event_type,
                    topic_category,priority,status,source,claim_attempts,proactive_event_id,history_id,created_at,updated_at)
                    VALUES('account',1,2,'active','small_life','daily',1,?1,'schedule',0,?2,?3,'today','today')",
                    params![if case == 11 { "pending" } else { "consumed" },id,
                        if case == 12 { id-1 } else { id }]).unwrap();
            }
        }
        if case == 16 {
            db.execute("INSERT INTO memory_tombstone(owner_user_id,role_id,lineage_id,timeline_scope,semantic_fingerprint,
                source_history_ids,suppression_generation,reason_code,user_confirmed,created_at,updated_at)
                VALUES('account',1,'active','role',?1,?2,?3,'forget',1,'today','today')",
                params![format!("forgot-{id}"),json!([id]).to_string(),id]).unwrap();
        }
        if chapter == 2 && eligible && role != "system" {
            page_candidates.push(id);
        }
        if matches!(case, 0 | 2 | 3 | 6 | 10 | 14 | 15 | 17) {
            visible.push(id);
        }
    }
    let ids = |items: &Value| {
        items
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_i64().unwrap())
            .collect::<Vec<_>>()
    };
    let oldest_on_page = page_candidates[page_candidates.len() - 120];
    let want_diary: Vec<_> = visible
        .iter()
        .copied()
        .filter(|id| *id >= oldest_on_page)
        .collect();
    let want_batch = &visible[..12];
    let bench = std::env::var_os("T2_BENCH_HISTORY").is_some();
    for _ in 0..if bench { 9 } else { 1 } {
        let start = std::time::Instant::now();
        let diary = diary_sources(&db, SCOPE, 2, date, jiff::tz::TimeZone::UTC).unwrap();
        let elapsed = start.elapsed();
        let start = std::time::Instant::now();
        let batch = consolidation_sources(&db, SCOPE, 2).unwrap();
        if bench {
            println!(
                "T2_HISTORY_US diary={} batch={}",
                elapsed.as_micros(),
                start.elapsed().as_micros()
            );
        }
        assert_eq!(ids(&diary["messages"]), want_diary);
        assert_eq!(ids(&batch), want_batch);
    }
}

#[test]
fn diary_sources_match_role_date_at_iana_transition_seconds() {
    for (name, dates, probes) in [
        (
            "Africa/Monrovia",
            ["1972-01-06", "1972-01-07", "1972-01-08"],
            [
                "1972-01-07T00:44:29Z",
                "1972-01-07T00:44:30Z",
                "1972-01-07T00:44:59Z",
                "1972-01-08T00:00:00Z",
            ],
        ),
        (
            "Pacific/Apia",
            ["2011-12-29", "2011-12-30", "2011-12-31"],
            [
                "2011-12-29T09:59:59Z",
                "2011-12-29T10:00:00Z",
                "2011-12-30T09:59:59Z",
                "2011-12-30T10:00:00Z",
            ],
        ),
        (
            "America/Goose_Bay",
            ["1988-10-29", "1988-10-30", "1988-10-31"],
            [
                "1988-10-30T02:00:59Z",
                "1988-10-30T02:01:00Z",
                "1988-10-30T03:59:59Z",
                "1988-10-30T04:00:00Z",
            ],
        ),
    ] {
        let db = fixture();
        let zone = jiff::tz::TimeZone::get(name).unwrap();
        let mut messages = Vec::new();
        for (i, instant) in probes.into_iter().enumerate() {
            let instant: jiff::Timestamp = instant.parse().unwrap();
            let id = 30 + i as i64;
            db.execute(
                "INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,timestamp,vector_status,memory_eligible,created_at,updated_at)
                 VALUES (?1,'account',1,2,'时间边界','user','web',?2,0,1,'today','today')",
                params![id, instant.as_second()],
            ).unwrap();
            messages.push((id, instant.to_zoned(zone.clone()).date()));
        }
        for date in dates {
            let day = date.parse().unwrap();
            let result = diary_sources(&db, SCOPE, 2, day, zone.clone()).unwrap();
            let expected: Vec<_> = messages
                .iter()
                .filter(|(_, local)| *local == day)
                .map(|(id, _)| *id)
                .collect();
            let actual: Vec<_> = result["messages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["id"].as_i64().unwrap())
                .collect();
            assert_eq!(actual, expected, "{name} {date}");
        }
    }
}
