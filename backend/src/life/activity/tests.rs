use super::*;

fn fixture() -> Connection {
    let conn = crate::storage::test_db();
    seed_role(&conn).unwrap();
    conn
}

fn seed_role(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("INSERT INTO role_character(owner_user_id,role_id,role_name,base_valence,base_arousal,base_control,
         base_trust,base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,created_at,updated_at)
      VALUES ('synthetic',1,'test',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
      INSERT INTO chat_chapter(id,user_id,role_id,lineage_id,title,status,active_marker,created_at,updated_at)
      VALUES (1,'synthetic',1,'test','test','active','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);")
}

#[test]
fn saved_interest_project_and_ordinary_activity_keep_their_progress() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let owner = "synthetic";
    let set = |enabled| {
        save_interest_preference(
            &tx,
            owner,
            1,
            &json!({"enabled":enabled,"lineage_id":"test"}),
        )
        .unwrap()
    };
    set(true);

    // The saved project is active, and its ordinary lane was paused before the upgrade.
    tx.execute_batch(
        r#"INSERT INTO role_life_activity(id,user_id,role_id,lineage_id,timeline_id,activity_key,title,
             status,diagnostic_json,created_at,updated_at)
         VALUES (10,'synthetic',1,'test',1,'painting','画画','active',
             '{"interest_project":{"goal":"画一幅风景","source_revisions":{"77":"old-rev"}}}',
             CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
             (20,'synthetic',1,'test',1,'ordinary','散步','paused',NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO memory_record(id,user_id,role_id,lineage_id,memory_type,memory_key,memory_kind,
             perspective,validity_status,current_revision_no,current_revision_id,content,importance,
             confidence,emotional_intensity,recurrence_count,access_count,is_archived,is_seed,metadata_json,created_at,updated_at)
         VALUES (77,'synthetic',1,'test','long_term','old-life','role_self','role','active',1,'old-rev',
             '蓝色较淡。',.5,1,0,0,0,0,0,'{"life_activity":{"node_id":1}}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO memory_revision(revision_id,owner_user_id,role_id,lineage_id,memory_record_id,revision_no,
             operation,validity_status,memory_kind,perspective,content,importance,confidence,emotional_intensity,
             created_at,updated_at)
         VALUES ('old-rev','synthetic',1,'test',77,1,'create','active','role_self','role','蓝色较淡。',.5,1,0,
             CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO role_life_node(id,user_id,role_id,lineage_id,timeline_id,activity_id,activity_key,seq,title,
             plan_date,status,attempts,memory_id,result_detail,diagnostic_json,created_at,updated_at)
         VALUES (1,'synthetic',1,'test',1,10,'painting',1,'试色','2026-11-14','committed',1,77,'蓝色较淡。',
             '{"project_review":{"learned":"蓝色较淡"}}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
             (2,'synthetic',1,'test',1,10,'painting',2,'构图','2026-11-14','claimed',1,NULL,NULL,
             '{"source_memory_id":77,"source_revision_id":"old-rev"}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
             (3,'synthetic',1,'test',1,20,'ordinary',1,'去公园','2026-11-14','pending',0,NULL,NULL,NULL,
             CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);"#,
    )
    .unwrap();
    let painting = life_activity(&tx, owner, 1).unwrap();
    assert_eq!(painting["current_step"]["title"], "构图");
    assert_eq!(painting["latest_result"]["summary"], "蓝色较淡。");

    let disabled = set(false);
    let project = &disabled["projects"][0];
    assert_eq!(project["paused"], true);
    assert_eq!(project["project"]["goal"], "画一幅风景");
    assert_eq!(project["results"][0]["review"]["learned"], "蓝色较淡");
    assert_eq!(project["current_step"]["status"], "pending");
    assert_eq!(
        life_activity(&tx, owner, 1).unwrap()["current_step"]["title"],
        "去公园"
    );

    set(true);
    assert_eq!(
        life_activity(&tx, owner, 1).unwrap()["current_step"]["title"],
        "构图"
    );
    tx.execute(
        "UPDATE memory_record SET current_revision_id='changed' WHERE id=77",
        [],
    )
    .unwrap();
    let stale_project = interest_status(&tx, owner, 1).unwrap();
    assert_eq!(stale_project["projects"][0]["needs_revision"], true);
    assert!(stale_project["projects"][0]["project"].is_null());
    let stale_activity = life_activity(&tx, owner, 1).unwrap();
    assert!(stale_activity["current_step"].is_null());
    assert_eq!(stale_activity["latest_result"]["result_suppressed"], true);
    assert_eq!(stale_activity["latest_result"]["summary"], "");
}

#[test]
fn companion_snapshot_only_shows_a_saved_budget_pause_for_its_original_context() {
    use crate::runtime::lease;
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let owner = "synthetic";
    let now: Timestamp = "2026-11-14T08:00:00Z".parse().unwrap();
    let paused = |at| {
        crate::life::companion_snapshot(&tx, owner, 1, at).unwrap()["life_planning_budget_paused"]
            .as_bool()
            .unwrap()
    };
    assert!(!paused(now));

    // The previous planner stored this fingerprint for the fixture role and date.
    lease::enqueue(&tx, owner, lease::Job {
        key: "saved-plan",
        lane: LIFE_PLAN_LANE,
        payload: &json!({
            "role_id":1, "budget_retry":1,
            "dedup_fingerprint":"152df595c219198f3292c4be325bade728f5e3e16c34e3118d21e81ba3d223d5"
        }),
        due: now,
    }).unwrap();
    assert!(paused(now));
    assert!(!paused(now + jiff::SignedDuration::from_hours(24)));
    save_interest_preference(&tx, owner, 1, &json!({"enabled":true,"lineage_id":"test"})).unwrap();
    assert!(!paused(now));
}
