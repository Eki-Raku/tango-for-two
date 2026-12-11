use super::*;
use std::collections::HashSet;

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", true).unwrap();
    db.execute_batch(include_str!("../../../../backend/src/storage/schema.sql"))
        .unwrap();
    db.execute_batch(include_str!(
        "../../../../backend/src/storage/shared_game_schema.sql"
    ))
    .unwrap();
    db
}

fn role_for(db: &Connection, owner: &str) -> i64 {
    let uuid = Uuid::new_v4();
    shared::apply_role(db, owner, &json!({
        "role_id":uuid,"name":"测试角色","timezone":"UTC","profile_revision":1,"media_revision":0,"profile":{}
    })).unwrap();
    shared::local_role(db, owner, uuid).unwrap().unwrap()
}

fn page(revision: i64, ids: &[u128]) -> Value {
    let facts: Vec<_> = ids.iter().map(|id| json!({
        "fact_id":Uuid::from_u128(*id),"revision":revision,"body":{"content":format!("  记忆 {id}  ")}
    })).collect();
    json!({"facts":facts,"revision":revision,"diaries":[{"day":"2024-02-29","body":"测试日记"}]})
}

fn show(db: &mut Connection, owner: &str, role: i64, row: &Value) -> DomainResult<Value> {
    let tx = db.transaction()?;
    let value = timeline_view(&tx, owner, role, &Value::Null, row, 0)?;
    tx.commit()?;
    Ok(value)
}

#[test]
fn repeated_and_reordered_pages_keep_owned_ids_and_only_persist_newer_revisions() {
    let mut db = database();
    let roles = [
        ("one", role_for(&db, "one")),
        ("one", role_for(&db, "one")),
        ("two", role_for(&db, "two")),
    ];
    let mut all_ids = HashSet::new();
    for (owner, role) in roles {
        let initial = show(&mut db, owner, role, &page(7, &[1, 2, 3])).unwrap();
        for entry in initial["long_term"]
            .as_array()
            .unwrap()
            .iter()
            .chain(initial["diary"].as_array().unwrap())
        {
            assert!(all_ids.insert(entry["id"].as_i64().unwrap()));
        }
        let mut highest = 7;
        for revision in [7, 4, 10, 9, 10] {
            for order in [[3, 1, 2], [2, 3, 1], [1, 2, 3]] {
                let changes = db.total_changes();
                let next = show(&mut db, owner, role, &page(revision, &order)).unwrap();
                assert_eq!(next["diary"], initial["diary"]);
                assert_eq!(
                    db.total_changes() - changes,
                    if revision > highest { 4 } else { 0 }
                );
                highest = highest.max(revision);
                for (index, remote) in order.into_iter().enumerate() {
                    let entry = &next["long_term"][index];
                    assert_eq!(entry["id"], initial["long_term"][remote as usize - 1]["id"]);
                    assert_eq!(entry["role_id"], role);
                    assert_eq!(entry["title"], format!("记忆 {remote}"));
                    let stored: i64 = db
                        .query_row(
                            "SELECT revision FROM shared_content_reference WHERE id=?1",
                            [entry["id"].as_i64().unwrap()],
                            |r| r.get(0),
                        )
                        .unwrap();
                    assert_eq!(stored, highest);
                }
            }
        }
    }
    assert_eq!(all_ids.len(), 12);
}

#[test]
fn failure_at_any_position_does_not_publish_partial_references() {
    let mut db = database();
    let role = role_for(&db, "one");
    for position in 0..4 {
        let mut row = page(1, &[1, 2, 3]);
        if position == 3 {
            row["diaries"][0]["day"] = json!("impossible");
        } else {
            row["facts"][position]["revision"] = json!(0);
        }
        assert!(show(&mut db, "one", role, &row).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM shared_content_reference", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }
}

#[test]
fn shared_fact_titles_use_the_original_unicode_text_up_to_eighty_characters() {
    let mut db = database();
    let role = role_for(&db, "one");
    for character in ["鸟", "🦅", "x"] {
        for length in [0, 1, 79, 80, 81, 200] {
            for title in [None, Some(""), Some("原始标题")] {
                let mut row = page(1, &[1]);
                let content = format!("  {}  ", character.repeat(length));
                row["facts"][0]["body"] = json!({"content":content,"title":title});
                let view = show(&mut db, "one", role, &row).unwrap();
                let first = &view["long_term"][0];
                assert_eq!(first["content"], content);
                let expected = match title {
                    Some("原始标题") => "原始标题".to_owned(),
                    _ => character.repeat(length.min(80)),
                };
                assert_eq!(first["title"], expected);
            }
        }
    }
}

#[test]
fn diary_lineage_is_scoped_to_the_account_role_and_current_chapter() {
    let db = database();
    let a = role_for(&db, "one");
    let b = role_for(&db, "two");
    let first = active_diary_lineage(&db, "one", a).unwrap().unwrap();
    let second = active_diary_lineage(&db, "two", b).unwrap().unwrap();
    assert_ne!(first, second);
    assert_eq!(active_diary_lineage(&db, "two", a).unwrap(), None);
    assert_eq!(active_diary_lineage(&db, "one", b).unwrap(), None);
    db.execute(
        "UPDATE chat_chapter SET lineage_id=NULL WHERE user_id='one' AND role_id=?1",
        [a],
    )
    .unwrap();
    assert_eq!(active_diary_lineage(&db, "one", a).unwrap(), None);
    for (state, marker, expected) in [
        ("closed", None, None),
        ("active", None, None),
        ("closed", Some("active"), None),
        ("active", Some("active"), Some("current")),
    ] {
        db.execute("UPDATE chat_chapter SET status=?1,active_marker=?2,lineage_id='current' WHERE user_id='one' AND role_id=?3",
            params![state,marker,a]).unwrap();
        assert_eq!(
            active_diary_lineage(&db, "one", a).unwrap().as_deref(),
            expected
        );
        assert_eq!(
            active_diary_lineage(&db, "two", b).unwrap().as_deref(),
            Some(second.as_str())
        );
    }
}

/// Compare the storage part of a repeat visit. The baseline statement is from
/// 1e609054. Both paths use AccountDb's real file, transaction and feed checks.
#[test]
#[ignore = "explicit local timing run"]
fn measure_reference_reload() {
    use std::time::Instant;
    use t2_core::{AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp};

    let directory = tempfile::tempdir().unwrap();
    let owner = "timing";
    let scope = AccountScope::new("https://example.invalid", owner).unwrap();
    let db = AccountDb::open(directory.path(), scope.clone()).unwrap();
    let gate = AccountGate::default();
    let stamp = SessionStamp::new(scope, 1);
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let role = db
        .write(&gate, &stamp, |tx| Ok(role_for(tx, owner)))
        .unwrap();
    for limit in [9, 54] {
        let keys: Vec<_> = (1..=limit)
            .map(|n| Uuid::from_u128(n).to_string())
            .collect();
        let baseline = || {
            keys.iter().map(|key| db.write_with_chat_feed_change(&gate, &stamp, |tx| {
                Ok(tx.query_row(
                    "INSERT INTO shared_content_reference(owner_user_id,role_id,kind,remote_key,revision)
                     VALUES(?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,role_id,kind,remote_key)
                     DO UPDATE SET revision=max(shared_content_reference.revision,excluded.revision) RETURNING id",
                    params![owner,role,"memory",key,7], |r| r.get::<_, i64>(0))?)
            }).unwrap().0).collect::<Vec<_>>()
        };
        let batched = || {
            db.write_with_chat_feed_change(&gate, &stamp, |tx| {
                keys.iter()
                    .map(|key| reference(tx, owner, role, "memory", key, 7))
                    .collect::<DomainResult<Vec<_>>>()
            })
            .unwrap()
            .0
        };
        let expected = baseline();
        assert_eq!(batched(), expected);
        let mut durations = [Vec::new(), Vec::new()];
        for round in 0..32 {
            for variant in [round % 2, 1 - round % 2] {
                let start = Instant::now();
                let ids = if variant == 0 { baseline() } else { batched() };
                let duration = start.elapsed();
                assert_eq!(ids, expected);
                durations[variant].push(duration);
            }
        }
        for measurements in &mut durations {
            measurements.sort();
        }
        let median_ms = |i: usize| (durations[i][15] + durations[i][16]).as_secs_f64() * 500.;
        println!(
            "references={limit} rounds=32 old_ms={:.4} batched_ms={:.4}",
            median_ms(0),
            median_ms(1)
        );
    }
}
