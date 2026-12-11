#![cfg(any(unix, windows))]

use std::{
    fs,
    path::PathBuf,
    sync::mpsc,
    thread,
};
#[cfg(unix)]
use std::os::unix::fs::{symlink, PermissionsExt};

use t2_core::{AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp, T2Error};
use uuid::Uuid;

struct AppData(PathBuf);

impl AppData {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("t2-account-test-{}", Uuid::new_v4())))
    }
}

impl Drop for AppData {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn activate(
    gate: &AccountGate,
    scope: &AccountScope,
    generation: u64,
    status: AccountStatus,
) -> SessionStamp {
    let stamp = SessionStamp::new(scope.clone(), generation);
    gate.activate(stamp.clone(), status).unwrap();
    stamp
}

fn value(db: &AccountDb, gate: &AccountGate, stamp: &SessionStamp) -> Option<String> {
    db.read(gate, stamp, |conn| {
        use rusqlite::OptionalExtension;
        conn.query_row("SELECT message FROM test_records LIMIT 1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(Into::into)
    })
    .unwrap()
}

fn setup(db: &AccountDb, gate: &AccountGate, stamp: &SessionStamp) {
    db.write(gate, stamp, |tx| {
        tx.execute("CREATE TABLE IF NOT EXISTS test_records(message TEXT)", [])?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn independent_scope_storage_rejects_old_account_and_backend() {
    let data = AppData::new();
    let gate = AccountGate::default();
    let a = AccountScope::new("https://example.invalid", "user-a").unwrap();
    assert_eq!(
        a,
        AccountScope::new("https://EXAMPLE.INVALID:443/", "user-a").unwrap()
    );
    let b = AccountScope::new("https://example.invalid", "user-b").unwrap();
    let c = AccountScope::new("https://other.invalid", "user-a").unwrap();
    let db_a = AccountDb::open(&data.0, a.clone()).unwrap();
    let stamp_a = activate(&gate, &a, 1, AccountStatus::Active);
    setup(&db_a, &gate, &stamp_a);
    db_a.write(&gate, &stamp_a, |tx| {
        tx.execute("INSERT INTO test_records VALUES ('account A only')", [])?;
        Ok(())
    })
    .unwrap();

    for (generation, scope) in [(2, b), (3, c)] {
        let db = AccountDb::open(&data.0, scope.clone()).unwrap();
        let stamp = activate(&gate, &scope, generation, AccountStatus::Active);
        setup(&db, &gate, &stamp);
        assert_eq!(value(&db, &gate, &stamp), None);
        assert!(matches!(
            db_a.read(&gate, &stamp_a, |_| Ok(())),
            Err(T2Error::LocalSessionChanged)
        ));
        assert!(matches!(
            db_a.write(&gate, &stamp, |_| Ok(())),
            Err(T2Error::LocalSessionChanged)
        ));
    }
    assert!(matches!(
        gate.activate(stamp_a, AccountStatus::Active),
        Err(T2Error::LocalSessionChanged)
    ));
    let reopened_a = AccountDb::open(&data.0, a.clone()).unwrap();
    let stamp_a = activate(&gate, &a, 4, AccountStatus::Active);
    assert_eq!(
        value(&reopened_a, &gate, &stamp_a).as_deref(),
        Some("account A only")
    );
    gate.deactivate(5).unwrap();
    assert!(matches!(
        db_a.read(&gate, &stamp_a, |_| Ok(())),
        Err(T2Error::LocalSessionChanged)
    ));
    assert!(matches!(
        gate.activate(SessionStamp::new(a, 5), AccountStatus::Active),
        Err(T2Error::LocalSessionChanged)
    ));
}

#[test]
fn nonactive_lifecycle_never_runs_a_write() {
    let data = AppData::new();
    let gate = AccountGate::default();
    let scope = AccountScope::new("https://example.invalid", "user-a").unwrap();
    let db = AccountDb::open(&data.0, scope.clone()).unwrap();
    let stamp = activate(&gate, &scope, 1, AccountStatus::Active);
    setup(&db, &gate, &stamp);

    for status in [
        AccountStatus::CoolingOff,
        AccountStatus::Deleting,
        AccountStatus::Deleted,
        AccountStatus::Banned,
        AccountStatus::ReadOnly,
    ] {
        gate.activate(stamp.clone(), status).unwrap();
        assert!(matches!(
            db.write::<()>(&gate, &stamp, |_| panic!("restricted write ran")),
            Err(T2Error::LocalAccountRestricted)
        ));
        let read = db.read(&gate, &stamp, |_| Ok(()));
        assert_eq!(read.is_ok(), status == AccountStatus::ReadOnly);
    }
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    assert_eq!(value(&db, &gate, &stamp), None);
}

#[test]
fn chat_feed_observes_only_committed_inserts_and_scoped_cursors() {
    use serde_json::json;
    use t2_core::storage::local_chat::event_feed_tail;

    let data = AppData::new();
    let gate = AccountGate::default();
    let account = AccountScope::new("https://example.invalid", "user-a").unwrap();
    let db = AccountDb::open(&data.0, account.clone()).unwrap();
    let stamp = activate(&gate, &account, 1, AccountStatus::Active);
    let insert_contact = |tx: &rusqlite::Transaction<'_>| -> t2_core::DomainResult<()> {
        tx.execute("INSERT INTO proactive_event(user_id,character_id,trigger_type,held_silence,status,created_at,updated_at)
                    VALUES('user-a',1,'test',0,'fired',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)", [])?;
        Ok(())
    };
    let tail = |owner| {
        db.read(&gate, &stamp, |conn| event_feed_tail(conn, owner))
            .unwrap()
    };

    assert!(db
        .write_with_chat_feed_change(&gate, &stamp, |tx| {
            insert_contact(tx)?;
            Err::<(), _>(T2Error::LocalRoleConflict)
        })
        .is_err());
    assert_eq!(tail("user-a"), json!({"chat":0,"proactive":0}));
    assert!(
        !db.write_with_chat_feed_change(&gate, &stamp, |_| Ok(()))
            .unwrap()
            .1
    );
    assert!(
        db.write_with_chat_feed_change(&gate, &stamp, insert_contact)
            .unwrap()
            .1
    );
    assert_eq!(tail("user-a"), json!({"chat":0,"proactive":1}));
    assert_eq!(tail("user-b"), json!({"chat":0,"proactive":0}));
    assert!(
        !db.write_with_chat_feed_change(&gate, &stamp, |_| Ok(()))
            .unwrap()
            .1
    );
}

#[test]
fn lifecycle_transition_during_write_rolls_back_even_if_restored_before_commit() {
    let data = AppData::new();
    let gate = AccountGate::default();
    let scope = AccountScope::new("https://example.invalid", "user-a").unwrap();
    let db = AccountDb::open(&data.0, scope.clone()).unwrap();
    let stamp = activate(&gate, &scope, 1, AccountStatus::Active);
    setup(&db, &gate, &stamp);
    let (written, waiting_for_write) = mpsc::channel();
    let (restricted_then_restored, waiting_for_restore) = mpsc::channel();

    thread::scope(|threads| {
        let db = &db;
        let gate = &gate;
        let stamp = &stamp;
        let transaction = threads.spawn(move || {
            db.write(gate, stamp, |tx| {
                tx.execute("INSERT INTO test_records VALUES ('must roll back')", [])?;
                written.send(()).unwrap();
                waiting_for_restore.recv().unwrap();
                Ok(())
            })
        });
        waiting_for_write.recv().unwrap();
        gate.activate(stamp.clone(), AccountStatus::CoolingOff)
            .unwrap();
        gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
        restricted_then_restored.send(()).unwrap();
        assert!(matches!(
            transaction.join().unwrap(),
            Err(T2Error::LocalSessionChanged)
        ));
    });
    assert_eq!(value(&db, &gate, &stamp), None);
}

#[cfg(unix)]
#[test]
fn opening_paths_requires_private_modes_and_rejects_linked_database_files() {
    let data = AppData::new();
    let scope = AccountScope::new("https://example.invalid", "user-a").unwrap();
    let db = AccountDb::open(&data.0, scope.clone()).unwrap();
    let accounts = data.0.join("accounts");
    let expected = format!("{:x}", {
        use sha2::{Digest, Sha256};
        Sha256::digest("https://example.invalid:user-a")
    });
    let directory = accounts.join(expected);
    assert_eq!(
        fs::metadata(&accounts).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
        0o700
    );
    for name in ["game.sqlite3", "game.sqlite3-wal", "game.sqlite3-shm"] {
        assert_eq!(
            fs::metadata(directory.join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600,
            "{name}"
        );
    }
    drop(db);

    let unrelated = data.0.join("untouched");
    fs::write(&unrelated, "unrelated data").unwrap();
    let journal = directory.join("game.sqlite3-journal");
    symlink(&unrelated, &journal).unwrap();
    assert!(AccountDb::open(&data.0, scope.clone()).is_err());
    fs::remove_file(journal).unwrap();
    fs::remove_file(directory.join("game.sqlite3")).unwrap();
    fs::hard_link(&unrelated, directory.join("game.sqlite3")).unwrap();
    assert!(AccountDb::open(&data.0, scope).is_err());
    assert_eq!(fs::read_to_string(unrelated).unwrap(), "unrelated data");
}

#[cfg(windows)]
#[test]
fn windows_wal_reopens_and_rejects_unsafe_database_and_sidecar_paths() {
    let data = AppData::new();
    let gate = AccountGate::default();
    let scope = AccountScope::new("https://example.invalid", "user-a").unwrap();
    let stamp = activate(&gate, &scope, 1, AccountStatus::Active);
    let db = AccountDb::open(&data.0, scope.clone()).unwrap();
    setup(&db, &gate, &stamp);
    db.write(&gate, &stamp, |tx| {
        tx.execute("INSERT INTO test_records VALUES ('committed in WAL')", [])?;
        Ok(())
    })
    .unwrap();
    let directory = fs::read_dir(data.0.join("accounts")).unwrap().next().unwrap().unwrap().path();
    for name in ["game.sqlite3", "game.sqlite3-wal", "game.sqlite3-shm"] {
        t2_core::windows_private::check_file(&directory.join(name)).unwrap();
    }
    let second = AccountDb::open(&data.0, scope.clone()).unwrap();
    assert_eq!(value(&second, &gate, &stamp).as_deref(), Some("committed in WAL"));
    drop(second);
    drop(db);

    let source = data.0.join("unrelated");
    fs::write(&source, "untouched").unwrap();
    for name in ["game.sqlite3-wal", "game.sqlite3-shm", "game.sqlite3-journal"] {
        let path = directory.join(name);
        // SQLite may retain its WAL and shared-memory files after the last close.
        let saved = directory.join(format!("{name}.saved"));
        let retained = path.exists();
        if retained {
            fs::rename(&path, &saved).unwrap();
        }
        fs::hard_link(&source, &path).unwrap();
        assert!(AccountDb::open(&data.0, scope.clone()).is_err(), "{name}");
        fs::remove_file(&path).unwrap();
        if retained {
            fs::rename(saved, path).unwrap();
        }
    }
    let link = data.0.join("database-link");
    fs::hard_link(directory.join("game.sqlite3"), &link).unwrap();
    assert!(AccountDb::open(&data.0, scope.clone()).is_err());
    fs::remove_file(link).unwrap();

    let reopened = AccountDb::open(&data.0, scope.clone()).unwrap();
    assert_eq!(value(&reopened, &gate, &stamp).as_deref(), Some("committed in WAL"));
    assert_eq!(fs::read_to_string(source).unwrap(), "untouched");
    drop(reopened);

    let database = directory.join("game.sqlite3");
    let status = std::process::Command::new("icacls.exe")
        .arg(&database)
        .args(["/grant", "*S-1-1-0:(R)"])
        .output()
        .unwrap();
    assert!(status.status.success(), "icacls failed: {:?}", status);
    assert!(AccountDb::open(&data.0, scope).is_err());
}

#[cfg(windows)]
#[test]
fn windows_storage_rejects_junction_ancestors_before_creating_files() {
    let data = AppData::new();
    let target = data.0.join("target");
    fs::create_dir_all(&target).unwrap();
    let junction = data.0.join("junction");
    let status = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "New-Item -ItemType Junction -Path $env:T2_TEST_LINK -Target $env:T2_TEST_TARGET -ErrorAction Stop | Out-Null"])
        .env("T2_TEST_LINK", &junction)
        .env("T2_TEST_TARGET", &target)
        .output()
        .unwrap();
    assert!(status.status.success(), "junction creation failed: {:?}", status);
    let scope = AccountScope::new("https://example.invalid", "user-a").unwrap();
    assert!(AccountDb::open(&junction.join("new-app-data"), scope).is_err());
    assert!(fs::read_dir(target).unwrap().next().is_none());
}

#[test]
fn denied_sql_cannot_break_transactions_or_attach_files() {
    let data = AppData::new();
    let gate = AccountGate::default();
    let scope = AccountScope::new("https://example.invalid", "user-a").unwrap();
    let db = AccountDb::open(&data.0, scope.clone()).unwrap();
    let stamp = activate(&gate, &scope, 1, AccountStatus::Active);
    setup(&db, &gate, &stamp);
    let outside = data.0.join("outside.sqlite");

    assert!(db
        .read(&gate, &stamp, |conn| {
            conn.execute("INSERT INTO test_records VALUES ('denied')", [])?;
            Ok(())
        })
        .is_err());
    assert!(db
        .read(&gate, &stamp, |conn| {
            conn.execute("ATTACH DATABASE ?1 AS other", [outside.to_str().unwrap()])?;
            Ok(())
        })
        .is_err());
    assert!(!outside.exists());

    assert!(db
        .write(&gate, &stamp, |tx| {
            tx.execute("INSERT INTO test_records VALUES ('denied')", [])?;
            tx.execute_batch("COMMIT;")?;
            Ok(())
        })
        .is_err());
    assert_eq!(value(&db, &gate, &stamp), None);
    db.write(&gate, &stamp, |tx| {
        tx.execute("CREATE TABLE unique_records(id INTEGER PRIMARY KEY)", [])?;
        tx.execute("INSERT INTO unique_records VALUES (1)", [])?;
        Ok(())
    })
    .unwrap();
    assert!(db
        .write(&gate, &stamp, |tx| {
            assert!(tx
                .execute("INSERT OR ROLLBACK INTO unique_records VALUES (1)", [])
                .is_err());
            tx.execute(
                "INSERT INTO test_records VALUES ('must not autocommit')",
                [],
            )?;
            Ok(())
        })
        .is_err());
    assert_eq!(value(&db, &gate, &stamp), None);
    db.write(&gate, &stamp, |tx| {
        tx.execute("INSERT INTO test_records VALUES ('accepted')", [])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(value(&db, &gate, &stamp).as_deref(), Some("accepted"));
}

#[test]
fn sensitive_sql_diagnostics_and_identity_are_omitted_from_logs() {
    let data = AppData::new();
    let gate = AccountGate::default();
    let scope = AccountScope::new("https://private-backend.invalid", "secret-account").unwrap();
    let db = AccountDb::open(&data.0, scope.clone()).unwrap();
    let stamp = activate(&gate, &scope, 1, AccountStatus::Active);
    let error = db
        .write(&gate, &stamp, |tx| {
            tx.execute("SELECT 'sensitive-prompt' FROM \"api-key-secret\"", [])?;
            Ok(())
        })
        .unwrap_err();
    let output = format!("{error:?} {stamp:?} {error}");
    for forbidden in [
        "sensitive-prompt",
        "api-key-secret",
        "secret-account",
        "private-backend",
        data.0.to_str().unwrap(),
    ] {
        assert!(!output.contains(forbidden));
    }
}

#[test]
fn invalid_origins_and_traversal_shaped_ids_are_rejected() {
    for origin in [
        "https://example.invalid/a/..",
        "https://example.invalid/?token=secret",
        "https://example.invalid/#secret",
        "https://user:key@example.invalid",
        "file:///etc",
    ] {
        assert!(matches!(
            AccountScope::new(origin, "user-a"),
            Err(T2Error::InvalidLocalScope)
        ));
    }
    for id in ["", "..", "../etc", r"..\etc", "a:1", "a\u{0}b"] {
        assert!(matches!(
            AccountScope::new("https://example.invalid", id),
            Err(T2Error::InvalidLocalScope)
        ));
    }
}

#[test]
fn a_regular_read_keeps_one_wal_snapshot_across_concurrent_writes() {
    use std::time::Duration;
    let data = AppData::new();
    let account = AccountScope::new("https://example.invalid", "test-snapshot").unwrap();
    let gate = AccountGate::default();
    let stamp = activate(&gate, &account, 1, AccountStatus::Active);
    let db = AccountDb::open(&data.0, account).unwrap();
    setup(&db, &gate, &stamp);
    std::thread::scope(|threads| {
        let (reading, began) = mpsc::channel();
        let (written, committed) = mpsc::channel();
        let db_ref = &db;
        let gate_ref = &gate;
        let stamp_ref = &stamp;
        let reader = threads.spawn(move || {
            db_ref.read(gate_ref, stamp_ref, |db| {
                let count = || {
                    db.query_row("SELECT count(*) FROM test_records", [], |r| {
                        r.get::<_, i64>(0)
                    })
                };
                assert_eq!(count()?, 0);
                reading.send(()).unwrap();
                committed.recv_timeout(Duration::from_secs(3)).unwrap();
                assert_eq!(count()?, 0);
                Ok(())
            })
        });
        began.recv_timeout(Duration::from_secs(3)).unwrap();
        db.write(&gate, &stamp, |tx| {
            tx.execute("INSERT INTO test_records(message) VALUES ('updated')", [])?;
            Ok(())
        })
        .unwrap();
        written.send(()).unwrap();
        reader.join().unwrap().unwrap();
    });
    assert_eq!(value(&db, &gate, &stamp).as_deref(), Some("updated"));
}
