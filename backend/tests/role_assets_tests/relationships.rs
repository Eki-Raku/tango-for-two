use super::*;

#[test]
fn lifecycle_confirmation_is_scoped_stale_safe_and_idempotent() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let preview = || {
        assets
            .preview_lifecycle(role, &json!({"op":"pause_proactive"}))
            .unwrap()
    };
    db.write(&gate, &stamp, |tx| {
        tx.execute(
            "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
             VALUES('first','proactive_role_preferences:'||?1,'{\"enabled\":true}',0,CURRENT_TIMESTAMP)",
            [role],
        )?;
        Ok(())
    })
    .unwrap();
    let first = preview();
    let second = preview();
    let confirm = |preview: &Value| {
        json!({"task_id":preview["task_id"],
        "confirmation_token":preview["confirmation_token"]})
    };
    let mut invalid = confirm(&first);
    invalid["confirmation_token"] = json!("wrong");
    assert!(matches!(
        assets.execute_lifecycle(&invalid),
        Err(T2Error::LocalRoleConflict)
    ));
    let result = assets.execute_lifecycle(&confirm(&first)).unwrap();
    assert_eq!(result["status"], "completed");
    assert_eq!(assets.execute_lifecycle(&confirm(&first)).unwrap(), result);
    assert!(matches!(
        assets.execute_lifecycle(&confirm(&second)),
        Err(T2Error::LocalRoleConflict)
    ));
    for removed in ["archive_role", "restore_role"] {
        assert!(assets.preview_lifecycle(role, &json!({"op":removed})).is_err());
    }
    let (other_db, other_stamp) = open(&root, &gate, "other", 2);
    let other = RoleAssets::new(&other_db, &gate, &other_stamp);
    assert!(matches!(
        other.execute_lifecycle(&confirm(&first)),
        Err(T2Error::LocalRoleConflict)
    ));
}

#[test]
fn end_romantic_preserves_contact_preferences_and_removes_incompatible_summary() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let preference = r#"{"enabled":true,"frequency":"low","quiet_hours_enabled":true}"#;
    db.write(&gate, &stamp, |tx| {
        tx.execute(
            "UPDATE bond SET relationship_track='romantic',allow_intimate_relationship=1 WHERE character_id=?1",
            [role],
        )?;
        tx.execute(
            "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
             VALUES('first','proactive_role_preferences:'||?1,?2,0,CURRENT_TIMESTAMP)",
            params![role, preference],
        )?;
        let lineage: String = tx.query_row(
            "SELECT lineage_id FROM chat_chapter WHERE user_id='first' AND role_id=?1 AND status='active'",
            [role], |row| row.get(0),
        )?;
        tx.execute(
            "INSERT INTO adaptive_persona_profile(owner_user_id,role_id,lineage_id,relationship_summary,
             cognition_revision,drift_score,created_at,updated_at)
             VALUES('first',?1,?2,'我们已经确认彼此是恋人。',0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![role,lineage],
        )?;
        Ok(())
    }).unwrap();
    assert_eq!(
        assets.relationship_overview(role, true).unwrap()["relationship_summary"]["text"],
        "我们已经确认彼此是恋人。"
    );
    let preview = assets
        .preview_lifecycle(role, &json!({"op":"end_romantic"}))
        .unwrap();
    assets.execute_lifecycle(&json!({"task_id":preview["task_id"],"confirmation_token":preview["confirmation_token"]})).unwrap();
    let policy = assets.relationship_overview(role, true).unwrap();
    assert_eq!(policy["allow_intimate_relationship"], false);
    assert_eq!(
        policy["relationship_policy"]["relationship_track"]["type"],
        "companion"
    );
    assert_eq!(policy["relationship_summary"]["text"], "");
    let current: String = db.read(&gate,&stamp,|conn| Ok(conn.query_row(
        "SELECT value FROM system_settings WHERE owner_user_id='first' AND key='proactive_role_preferences:'||?1",
        [role],|row|row.get(0),
    )?)).unwrap();
    assert_eq!(current, preference);
}

#[test]
fn cognition_correction_and_forgetting_take_precedence_over_local_beliefs() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    db.write(&gate, &stamp, |tx| {
        for (id, lineage) in [("base", None), ("later", Some("other-world"))] {
            tx.execute(
                "INSERT INTO relationship_belief_revision(revision_id,belief_id,owner_user_id,role_id,lineage_id,
                 authority_scope,scope_key,stable_key,revision_no,perspective,belief_type,summary,confidence,
                 visibility,authority,status,active_marker,operation,valid_from,created_at,updated_at)
                 SELECT ?1,?1,'first',?2,coalesce(?3,lineage_id),'lineage',coalesce(?3,lineage_id),
                    'user_model.drink',1,'role_about_user','fact','喜欢咖啡',.9,
                    'user_visible','model_derived','active','active','create',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
                 FROM chat_chapter WHERE user_id='first' AND role_id=?2 AND status='active'",
                params![id, role, lineage],
            )?;
        }
        Ok(())
    }).unwrap();
    let change =
        json!({"section":"user_model","key":"drink","summary":"喜欢茶","expected_revision":0});
    let corrected = assets.change_cognition(role, &change, "correct").unwrap();
    assert_eq!(corrected["sections"]["user_model"][0]["summary"], "喜欢茶");
    assert!(assets.change_cognition(role, &change, "correct").is_err());
    let forget = json!({"section":"user_model","key":"drink","expected_revision":1});
    let forgotten = assets.change_cognition(role, &forget, "forget").unwrap();
    assert_eq!(forgotten["sections"]["user_model"], json!([]));
    let undo_correction = json!({"action_id":corrected["audit"][0]["action_id"],"expected_revision":forgotten["revision"]});
    let still_forgotten = assets
        .change_cognition(role, &undo_correction, "undo")
        .unwrap();
    assert_eq!(still_forgotten["sections"]["user_model"], json!([]));
    let undo_forget = json!({"action_id":forgotten["audit"][0]["action_id"],"expected_revision":still_forgotten["revision"]});
    let restored = assets.change_cognition(role, &undo_forget, "undo").unwrap();
    assert_eq!(restored["sections"]["user_model"][0]["summary"], "喜欢咖啡");
    assert_eq!(restored["audit"][0]["can_undo"], false);
    assert_eq!(restored["audit"][1]["can_undo"], false);
    assert!(assets.change_cognition(role, &undo_forget, "undo").is_err());
    assert_eq!(
        assets.cognition_history(role, 1).unwrap()["items"][0]["operation"],
        "user_undo"
    );
}

#[test]
fn cognition_confirmation_preserves_private_history_and_can_be_undone() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    db.write(&gate, &stamp, |tx| {
        tx.execute(
            "INSERT INTO relationship_belief_revision(revision_id,belief_id,owner_user_id,role_id,lineage_id,
             authority_scope,scope_key,stable_key,revision_no,perspective,belief_type,summary,confidence,
             visibility,authority,status,active_marker,operation,valid_from,created_at,updated_at)
             SELECT 'hypothesis','hypothesis','first',?1,lineage_id,'lineage',lineage_id,
                'private_hypotheses.drink',1,'role_about_user','hypothesis','也许喜欢咖啡',.4,
                'private_hypothesis','model_derived','active','active','create',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
             FROM chat_chapter WHERE user_id='first' AND role_id=?1 AND status='active'",
            [role],
        )?;
        Ok(())
    }).unwrap();
    let initial = assets.relationship_cognition(role).unwrap();
    assert_eq!(initial["private_hypotheses"][0]["key"], "drink");
    assert_eq!(initial["belief_history"], json!([]));
    let confirm = json!({"target_section":"user_model","key":"drink","summary":"喜欢茶","expected_revision":initial["revision"]});
    let confirmed = assets
        .change_cognition(role, &confirm, "confirm_hypothesis")
        .unwrap();
    assert_eq!(confirmed["private_hypotheses"], json!([]));
    assert_eq!(confirmed["sections"]["user_model"][0]["summary"], "喜欢茶");
    assert_eq!(
        confirmed["belief_history"][0]["authority"],
        "user_confirmed"
    );
    assert_eq!(
        confirmed["belief_history"][0]["source_categories"],
        json!(["user_action"])
    );
    let undo = json!({"action_id":confirmed["audit"][0]["action_id"],"expected_revision":confirmed["revision"]});
    let reverted = assets.change_cognition(role, &undo, "undo").unwrap();
    assert_eq!(
        reverted["private_hypotheses"],
        initial["private_hypotheses"]
    );
    assert_eq!(reverted["sections"]["user_model"], json!([]));
    assert_eq!(reverted["belief_history"].as_array().unwrap().len(), 2);
}

#[test]
fn intimacy_consent_applies_only_to_the_reviewed_boundary() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let policy = assets.relationship_overview(role, true).unwrap();
    let consent = json!({"allow_intimate_relationship":true,"expected_lineage_id":policy["lineage_id"],
                        "expected_boundary_version":policy["boundary_version"]});
    assert!(assets.enable_intimacy(role,&json!({"allow_intimate_relationship":true,"expected_lineage_id":"other","expected_boundary_version":0})).is_err());
    let enabled = assets.enable_intimacy(role, &consent).unwrap();
    assert_eq!(enabled["allow_intimate_relationship"], true);
    assert_eq!(
        enabled["relationship_policy"]["relationship_track"]["type"],
        "companion"
    );
    assert!(assets.enable_intimacy(role, &consent).is_err());
}
