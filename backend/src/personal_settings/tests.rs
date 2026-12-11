use super::*;
use std::{cell::RefCell, collections::HashMap};

struct TestDirectory(std::path::PathBuf);
impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Default)]
struct Store(RefCell<HashMap<String, String>>);

impl PersonalSecretStore for Store {
    fn has(&self, reference: &str) -> DomainResult<bool> {
        Ok(self.0.borrow().contains_key(reference))
    }

    fn put(&self, reference: &str, key: &str) -> DomainResult<()> {
        self.0.borrow_mut().insert(reference.into(), key.into());
        Ok(())
    }

    fn delete(&self, reference: &str) -> DomainResult<()> {
        self.0.borrow_mut().remove(reference);
        Ok(())
    }
}

fn connection(key: Option<&str>, clear: bool) -> ConnectionInput {
    ConnectionInput {
        name: Some("Test Provider".into()),
        base_url: Some("https://models.example.invalid/v1".into()),
        enabled: Some(true),
        api_key: key.map(str::to_owned),
        clear_api_key: clear,
        protocol: None,
    }
}

fn clean_obsolete(db: &Connection, store: &Store) {
    for reference in obsolete_secret_refs(db).unwrap() {
        store.delete(&reference).unwrap();
        clear_cleanup_reference(db, &reference).unwrap();
    }
}

fn save_connection(
    db: &mut Connection,
    store: &Store,
    id: Option<i64>,
    input: ConnectionInput,
) -> ModelConnection {
    let tx = db.transaction().unwrap();
    let mut pending = prepare_connection(&tx, id, input).unwrap();
    tx.commit().unwrap();
    let mut changes = SecretChanges::new(store);
    pending.stage(&mut changes).unwrap();
    let tx = db.transaction().unwrap();
    let saved = pending.write(&tx).unwrap();
    tx.commit().unwrap();
    changes.commit();
    clean_obsolete(db, store);
    saved
}

fn search(provider: &str, key: Option<&str>) -> SearchInput {
    SearchInput {
        provider: provider.into(),
        api_key: key.map(str::to_owned),
        clear_api_key: false,
    }
}

fn save_search(db: &mut Connection, store: &Store, input: SearchInput) -> SearchSettings {
    let mut pending = prepare_search(db, input).unwrap();
    let mut changes = SecretChanges::new(store);
    pending.stage(&mut changes).unwrap();
    let tx = db.transaction().unwrap();
    let saved = pending.write(&tx).unwrap();
    tx.commit().unwrap();
    changes.commit();
    clean_obsolete(db, store);
    saved
}

#[test]
fn keys_are_updated_cleared_and_never_written_to_the_database() {
    let target = std::env::temp_dir().join(format!("t2-personal-settings-{}.db", Uuid::new_v4()));
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    let _cleanup = Cleanup(target.clone());
    let mut db = Connection::open(&target).unwrap();
    crate::storage::register_cjk_unigram_function(&db).unwrap();
    crate::storage::initialize_schema(&mut db).unwrap();
    let store = Store::default();
    let old = "t2-fixture-old-key";
    let next = "t2-fixture-updated-key";
    let saved = save_connection(&mut db, &store, None, connection(Some(old), false));
    assert!(saved.has_api_key);
    let id = saved.id;
    {
        let mut pending = prepare_connection(&db, Some(id), connection(Some(next), false)).unwrap();
        let mut changes = SecretChanges::new(&store);
        pending.stage(&mut changes).unwrap();
        let tx = db.transaction().unwrap();
        pending.write(&tx).unwrap();
        tx.rollback().unwrap();
    }
    assert_eq!(store.0.borrow().values().collect::<Vec<_>>(), vec![old]);

    let saved = save_connection(&mut db, &store, Some(id), connection(Some(next), false));
    assert_eq!(saved.revision, 2);
    assert_eq!(store.0.borrow().values().collect::<Vec<_>>(), vec![next]);
    assert!(save_search(&mut db, &store, search("brave", Some(old))).has_api_key);
    drop(db);

    let mut db = Connection::open(&target).unwrap();
    assert!(connections(&db, |reference| store.has(reference)).unwrap()[0].has_api_key);
    assert!(search_settings(&db, &store).unwrap().has_api_key);
    assert!(!save_connection(&mut db, &store, Some(id), connection(None, true)).has_api_key);
    assert!(!save_search(&mut db, &store, search("baidu", None)).has_api_key);
    assert!(store.0.borrow().is_empty());

    let data = std::fs::read(&target).unwrap();
    assert!(!data
        .windows(old.len())
        .any(|window| window == old.as_bytes()));
    assert!(!data
        .windows(next.len())
        .any(|window| window == next.as_bytes()));
}

#[test]
fn protocol_defaults_to_openai_and_protocol_change_bumps_revision_and_clears_catalog() {
    let mut db = crate::storage::test_db();
    let store = Store::default();

    let created = save_connection(&mut db, &store, None, connection(Some("k1"), false));
    assert_eq!(created.protocol, "openai");
    assert_eq!(created.revision, 1);

    let catalog = write_connection_catalog(
        &db,
        created.id,
        1,
        Some(vec![CatalogModel {
            id: "gpt-4o".into(),
            provider: "openai".into(),
        }]),
        Some("2026-11-14T12:00:00Z".into()),
        None,
    )
    .unwrap();
    assert_eq!(catalog.state, "ready");
    assert_eq!(catalog.models.len(), 1);

    let updated = save_connection(
        &mut db,
        &store,
        Some(created.id),
        ConnectionInput {
            name: None,
            base_url: None,
            enabled: None,
            api_key: None,
            clear_api_key: false,
            protocol: Some("anthropic".into()),
        },
    );
    assert_eq!(updated.protocol, "anthropic");
    assert_eq!(updated.revision, 2);

    let after = connection_catalog(&db, created.id).unwrap();
    assert_eq!(after.connection_revision, 2);
    assert_eq!(after.state, "never_synced");
}

#[test]
fn staged_connection_reservations_are_hidden_and_conflicting_changes_are_rejected() {
    let mut db = crate::storage::test_db();
    let store = Store::default();
    let tx = db.transaction().unwrap();
    let mut first = prepare_connection(&tx, None, connection(Some("first-key"), false)).unwrap();
    let mut second = prepare_connection(&tx, None, connection(Some("second-key"), false)).unwrap();
    tx.commit().unwrap();
    assert_ne!(first.connection.id, second.connection.id);
    assert!(connections(&db, |reference| store.has(reference))
        .unwrap()
        .is_empty());

    let mut first_change = SecretChanges::new(&store);
    first.stage(&mut first_change).unwrap();
    let mut second_change = SecretChanges::new(&store);
    second.stage(&mut second_change).unwrap();
    // The newer reservation can be committed first without changing the old id.
    let tx = db.transaction().unwrap();
    let saved_second = second.write(&tx).unwrap();
    tx.commit().unwrap();
    second_change.commit();
    let tx = db.transaction().unwrap();
    let saved_first = first.write(&tx).unwrap();
    tx.commit().unwrap();
    first_change.commit();
    assert!(saved_first.id < saved_second.id);

    let mut pending = prepare_connection(
        &db,
        Some(saved_first.id),
        connection(Some("stale-key"), false),
    )
    .unwrap();
    let mut pending_change = SecretChanges::new(&store);
    pending.stage(&mut pending_change).unwrap();
    let mut rename = connection(None, false);
    rename.name = Some("renamed while writing to the secure store".into());
    let current = save_connection(&mut db, &store, Some(saved_first.id), rename);
    assert_eq!(current.revision, saved_first.revision);
    let tx = db.transaction().unwrap();
    assert!(pending.write(&tx).is_err());
    tx.rollback().unwrap();
    drop(pending_change);
    assert!(!store.0.borrow().values().any(|key| key == "stale-key"));
    assert_eq!(single(&db, saved_first.id).unwrap().0.name, current.name);

    let mut pending = prepare_connection(
        &db,
        Some(saved_second.id),
        connection(Some("deleted-key"), false),
    )
    .unwrap();
    let mut pending_change = SecretChanges::new(&store);
    pending.stage(&mut pending_change).unwrap();
    let tx = db.transaction().unwrap();
    delete_connection(&tx, saved_second.id).unwrap();
    tx.commit().unwrap();
    let tx = db.transaction().unwrap();
    assert!(pending.write(&tx).is_err());
    tx.rollback().unwrap();
    drop(pending_change);
    clean_obsolete(&db, &store);
    assert_eq!(
        store.0.borrow().values().collect::<Vec<_>>(),
        vec!["first-key"]
    );
}

#[test]
fn staged_search_does_not_restore_a_provider_superseded_by_another_save() {
    let mut db = crate::storage::test_db();
    let store = Store::default();
    let mut pending = prepare_search(&db, search("brave", Some("stale-key"))).unwrap();
    let mut changes = SecretChanges::new(&store);
    pending.stage(&mut changes).unwrap();
    let saved = save_search(&mut db, &store, search("baidu", Some("current-key")));
    assert_eq!(saved.provider, "baidu");

    let tx = db.transaction().unwrap();
    assert!(pending.write(&tx).is_err());
    tx.rollback().unwrap();
    drop(changes);
    let (provider, reference) = stored_search(&db).unwrap();
    assert_eq!(provider, saved.provider);
    assert_eq!(
        store.0.borrow().get(&reference.unwrap()).unwrap(),
        "current-key"
    );
}

#[test]
fn blocked_secure_write_does_not_block_account_work_or_publish_after_switch() {
    use crate::{AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp};
    use std::{
        sync::{mpsc, Mutex},
        time::Duration,
    };

    struct BlockingStore {
        values: Mutex<HashMap<String, String>>,
        started: mpsc::Sender<()>,
        resume: mpsc::Receiver<()>,
    }
    impl PersonalSecretStore for BlockingStore {
        fn has(&self, reference: &str) -> DomainResult<bool> {
            Ok(self.values.lock().unwrap().contains_key(reference))
        }
        fn put(&self, reference: &str, key: &str) -> DomainResult<()> {
            self.started.send(()).unwrap();
            self.resume.recv_timeout(Duration::from_secs(3)).unwrap();
            self.values
                .lock()
                .unwrap()
                .insert(reference.into(), key.into());
            Ok(())
        }
        fn delete(&self, reference: &str) -> DomainResult<()> {
            self.values.lock().unwrap().remove(reference);
            Ok(())
        }
    }

    let directory = TestDirectory(
        std::env::temp_dir().join(format!("t2-staged-connection-{}", Uuid::new_v4())),
    );
    let alice = AccountScope::new("https://fixture.invalid", "alice").unwrap();
    let bob = AccountScope::new("https://fixture.invalid", "bob").unwrap();
    let stamp = SessionStamp::new(alice.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = AccountDb::open(&directory.0, alice.clone()).unwrap();
    let pending = db
        .write(&gate, &stamp, |tx| {
            prepare_connection(tx, None, connection(Some("staged-fixture"), false))
        })
        .unwrap();
    let (started, observed) = mpsc::channel();
    let (resume, wait) = mpsc::channel();
    std::thread::scope(|threads| {
        let db = &db;
        let gate = &gate;
        let stamp = &stamp;
        let save = threads.spawn(move || {
            let store = BlockingStore {
                values: Mutex::default(),
                started,
                resume: wait,
            };
            let mut pending = pending;
            let mut changes = SecretChanges::new(&store);
            pending.stage(&mut changes).unwrap();
            assert!(matches!(
                db.write(gate, stamp, |tx| pending.write(tx)),
                Err(T2Error::LocalSessionChanged)
            ));
            drop(changes);
            assert!(store.values.lock().unwrap().is_empty());
        });
        observed.recv_timeout(Duration::from_secs(3)).unwrap();
        db.write(gate, stamp, |tx| {
            assert!(connections(tx, |_| Ok(false))?.is_empty());
            write_memory_retrieval(tx, "full_text")
        })
        .unwrap();
        gate.activate(SessionStamp::new(bob, 2), AccountStatus::Active)
            .unwrap();
        resume.send(()).unwrap();
        save.join().unwrap();
    });
    let reentered = SessionStamp::new(alice, 3);
    gate.activate(reentered.clone(), AccountStatus::Active)
        .unwrap();
    db.read(&gate, &reentered, |conn| {
        assert_eq!(memory_retrieval(conn)?, "full_text");
        assert!(connections(conn, |_| Ok(false))?.is_empty());
        Ok(())
    })
    .unwrap();
}

#[test]
fn hard_stop_reclaims_only_the_unpublished_key_in_a_reopened_account() {
    use crate::{AccountScope, AccountStatus};
    use std::{
        fs,
        path::{Path, PathBuf},
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    struct FileStore<'a>(&'a Path);
    impl PersonalSecretStore for FileStore<'_> {
        fn has(&self, reference: &str) -> DomainResult<bool> {
            Ok(self.0.join(reference).is_file())
        }
        fn put(&self, reference: &str, value: &str) -> DomainResult<()> {
            fs::write(self.0.join(reference), value).unwrap();
            Ok(())
        }
        fn delete(&self, reference: &str) -> DomainResult<()> {
            match fs::remove_file(self.0.join(reference)) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(T2Error::LocalStorage(
                    "fixture secure record cannot be removed",
                )),
            }
        }
    }

    fn open(root: &Path) -> (AccountDb, AccountGate, SessionStamp) {
        let scope = AccountScope::new("https://fixture.invalid", "hard-stop").unwrap();
        let db = AccountDb::open(root, scope.clone()).unwrap();
        let stamp = SessionStamp::new(scope, 1);
        let gate = AccountGate::default();
        gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
        (db, gate, stamp)
    }

    const CHILD_ROOT: &str = "T2_SECRET_HARD_STOP_TEST_DIR";
    if let Some(root) = std::env::var_os(CHILD_ROOT) {
        let root = PathBuf::from(root);
        let secure = root.join("secure-fixture");
        let store = FileStore(&secure);
        let (db, gate, stamp) = open(&root);
        let mut pending = db
            .read(&gate, &stamp, |db| {
                prepare_search(db, search("brave", Some("unpublished-synthetic-key")))
            })
            .unwrap();
        let mut changes = SecretChanges::for_account(&store, &db, &gate, &stamp).unwrap();
        pending.stage(&mut changes).unwrap();
        fs::write(root.join("ready"), []).unwrap();
        // The parent kills this process while the pending key and its lock exist.
        thread::sleep(Duration::from_secs(20));
        panic!("parent must stop the writer before commit");
    }

    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    struct TestChild(std::process::Child);
    impl Drop for TestChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let root =
        Cleanup(std::env::temp_dir().join(format!("t2-secret-hard-stop-{}", Uuid::new_v4())));
    let secure = root.0.join("secure-fixture");
    fs::create_dir_all(&secure).unwrap();
    let store = FileStore(&secure);
    let (db, gate, stamp) = open(&root.0);
    let mut initial = db
        .read(&gate, &stamp, |db| {
            prepare_search(db, search("baidu", Some("committed-synthetic-key")))
        })
        .unwrap();
    let mut changes = SecretChanges::for_account(&store, &db, &gate, &stamp).unwrap();
    initial.stage(&mut changes).unwrap();
    db.write(&gate, &stamp, |tx| initial.write(tx)).unwrap();
    changes.commit();
    let original = db.read(&gate, &stamp, stored_search).unwrap().1.unwrap();

    let mut child = TestChild(Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "personal_settings::tests::hard_stop_reclaims_only_the_unpublished_key_in_a_reopened_account"])
        .env(CHILD_ROOT, &root.0)
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn().unwrap());
    let deadline = Instant::now() + Duration::from_secs(5);
    while !root.0.join("ready").exists() {
        assert!(
            child.0.try_wait().unwrap().is_none() && Instant::now() < deadline,
            "child must stage a durable pending key"
        );
        thread::sleep(Duration::from_millis(10));
    }
    let pending = db.read(&gate, &stamp, obsolete_secret_refs).unwrap();
    assert_eq!(pending.len(), 1);
    assert_ne!(pending[0], original);
    assert!(store.has(&pending[0]).unwrap());
    cleanup_personal_secrets(&db, &gate, &stamp, &store).unwrap();
    assert!(
        store.has(&pending[0]).unwrap(),
        "live writer's key must stay intact"
    );

    child.0.kill().unwrap();
    assert!(!child.0.wait().unwrap().success());
    drop(db);
    let (db, gate, stamp) = open(&root.0);
    cleanup_personal_secrets(&db, &gate, &stamp, &store).unwrap();
    assert!(!store.has(&pending[0]).unwrap());
    assert!(store.has(&original).unwrap());
    assert!(db
        .read(&gate, &stamp, obsolete_secret_refs)
        .unwrap()
        .is_empty());
    assert_eq!(
        db.read(&gate, &stamp, stored_search).unwrap(),
        ("baidu".into(), Some(original))
    );
}

#[test]
fn recall_mode_defaults_to_hybrid_and_accepts_only_current_modes() {
    let db = crate::storage::test_db();
    assert_eq!(memory_retrieval(&db).unwrap(), "hybrid");
    for mode in ["hybrid", "full_text", "semantic"] {
        write_memory_retrieval(&db, mode).unwrap();
        assert_eq!(memory_retrieval(&db).unwrap(), mode);
    }
    for mode in ["device", "server_local", "Hybrid", ""] {
        assert!(write_memory_retrieval(&db, mode).is_err());
    }
    assert_eq!(memory_retrieval(&db).unwrap(), "semantic");
}

#[test]
fn recall_gateway_purposes_are_platform_only_and_hidden_from_editable_routes() {
    use crate::domain::billing::BillingSource;
    use crate::storage::model_gateway::resolve_model_route;
    let db = crate::storage::test_db();
    for purpose in ["recall_chat", "recall_background"] {
        assert!(!PURPOSES.contains(&purpose));
        let route = resolve_model_route(&db, purpose).unwrap();
        assert_eq!(route.source, BillingSource::Platform);
        assert_eq!(route.purpose, purpose);
        assert!(route.model.is_empty());
    }
}

#[test]
fn personal_secret_cleanup_is_exclusive_and_scoped_for_every_lock_order() {
    use crate::AccountScope;

    let root =
        TestDirectory(std::env::temp_dir().join(format!("t2-secret-locks-{}", Uuid::new_v4())));
    let alice = AccountScope::new("https://fixture.invalid", "alice").unwrap();
    let bob = AccountScope::new("https://fixture.invalid", "bob").unwrap();
    let accounts = [
        AccountDb::open(&root.0, alice.clone()).unwrap(),
        AccountDb::open(&root.0, alice).unwrap(),
        AccountDb::open(&root.0, bob).unwrap(),
    ];
    // Each digit either opens a reader, attempts cleanup, or drops all of one process's handles.
    // The two Alice connections reopen the same on-disk lock. Bob has a separate account root.
    for mut sequence in 0..9usize.pow(4) {
        let mut held = Vec::new();
        for _ in 0..4 {
            let digit = sequence % 9;
            sequence /= 9;
            let process = digit / 3;
            if digit % 3 == 2 {
                held.retain(|(holder, _, _)| *holder != process);
                continue;
            }
            let cleanup = digit % 3 == 1;
            let conflict = held.iter().any(|(holder, exclusive, _)| {
                (*holder == 2) == (process == 2) && (cleanup || *exclusive)
            });
            let handle = accounts[process].lock_personal_secrets(cleanup).unwrap();
            assert_eq!(handle.is_none(), conflict);
            if let Some(file) = handle {
                held.push((process, cleanup, file));
            }
        }
    }
}
