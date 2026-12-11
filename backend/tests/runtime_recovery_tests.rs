use std::{
    fs,
    process::{Child, Command},
    thread,
    time::{Duration, Instant},
};

use jiff::Timestamp;

use jiff::SignedDuration;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::json;
use t2_core::runtime::{instance::RuntimeInstance, lease};

const CHILD_DIRECTORY: &str = "T2_RUNTIME_RECOVERY_CHILD_DIRECTORY";

struct Worker(Child);

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn runtime_recovery_child() {
    let Some(directory) = std::env::var_os(CHILD_DIRECTORY) else {
        return;
    };
    let directory = std::path::PathBuf::from(directory);
    let _lock = RuntimeInstance::try_acquire(&directory).unwrap().unwrap();
    let mut db = Connection::open(directory.join("runtime.sqlite3")).unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let due = Timestamp::new(100, 0).unwrap();
    let claim = lease::claim(&tx, "owner", "life", due, SignedDuration::from_secs(30))
        .unwrap()
        .unwrap();
    assert_eq!(claim.attempt, 1);
    tx.commit().unwrap();
    fs::write(directory.join("claimed"), "").unwrap();
    loop {
        thread::park();
    }
}

#[test]
fn killed_worker_releases_file_lock_and_next_attempt_commits_once() {
    let directory = std::env::temp_dir().join(format!("t2-runtime-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&directory).unwrap();
    let mut db = Connection::open(directory.join("runtime.sqlite3")).unwrap();
    t2_core::storage::register_cjk_unigram_function(&db).unwrap();
    db.execute_batch(include_str!("../src/storage/schema.sql"))
        .unwrap();
    db.execute_batch("CREATE TABLE result (job_key TEXT PRIMARY KEY)")
        .unwrap();
    let due = Timestamp::new(100, 0).unwrap();
    let ttl = SignedDuration::from_secs(30);
    let tx = db.transaction().unwrap();
    lease::enqueue(
        &tx,
        "owner",
        lease::Job {
            key: "tick",
            lane: "life",
            payload: &json!({}),
            due,
        },
    )
    .unwrap();
    tx.commit().unwrap();
    let mut worker = Worker(
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "runtime_recovery_child"])
            .env(CHILD_DIRECTORY, &directory)
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !directory.join("claimed").is_file() {
        assert!(
            worker.0.try_wait().unwrap().is_none(),
            "worker exited before claiming"
        );
        assert!(Instant::now() < deadline, "worker never claimed the job");
        thread::sleep(Duration::from_millis(10));
    }
    assert!(RuntimeInstance::try_acquire(&directory).unwrap().is_none());
    worker.0.kill().unwrap();
    assert!(!worker.0.wait().unwrap().success());

    let lock = RuntimeInstance::try_acquire(&directory).unwrap().unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    assert!(lease::claim(&tx, "owner", "life", due, ttl)
        .unwrap()
        .is_none());
    let recovered = lease::claim(&tx, "owner", "life", due + ttl, ttl)
        .unwrap()
        .unwrap();
    assert_eq!(recovered.attempt, 2);
    recovered
        .complete(&tx, "owner", due + ttl, |tx| {
            tx.execute("INSERT INTO result VALUES (?1)", [&recovered.key])?;
            Ok(())
        })
        .unwrap();
    tx.commit().unwrap();

    let tx = db.transaction().unwrap();
    assert!(lease::claim(&tx, "owner", "life", due + ttl + ttl, ttl)
        .unwrap()
        .is_none());
    assert_eq!(
        tx.query_row("SELECT count(*) FROM result", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    tx.commit().unwrap();
    drop(lock);
    drop(db);
    for file in ["runtime.sqlite3", "scheduler.lock", "claimed"] {
        fs::remove_file(directory.join(file)).unwrap();
    }
    fs::remove_dir(directory).unwrap();
}

#[test]
fn periodic_worker_resumes_through_the_account_gate() {
    use t2_core::{
        life::resume_periodic_planning,
        AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp,
    };

    let directory = std::env::temp_dir().join(format!("t2-worker-{}", uuid::Uuid::new_v4()));
    let scope = AccountScope::new("https://example.invalid", "owner").unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = AccountDb::open(&directory, scope).unwrap();
    let lane = "life-plan";
    let first = Timestamp::new(100, 0).unwrap();
    let resumed = first + SignedDuration::from_secs(30);
    let ttl = SignedDuration::from_secs(15);
    db.write(&gate, &stamp, |tx| resume_periodic_planning(tx, "owner", first))
        .unwrap();
    db.write(&gate, &stamp, |tx| {
        for (key, due) in [
            ("missed", first + SignedDuration::from_secs(10)),
            ("new", resumed),
        ] {
            lease::enqueue(
                tx,
                "owner",
                lease::Job {
                    key,
                    lane,
                    payload: &json!({}),
                    due,
                },
            )?;
        }
        Ok(())
    })
    .unwrap();
    db.write(&gate, &stamp, |tx| {
        resume_periodic_planning(tx, "owner", resumed)?;
        let current = lease::claim(tx, "owner", lane, resumed, ttl)?.unwrap();
        assert_eq!(current.key, "new");
        assert!(lease::claim(tx, "owner", lane, resumed, ttl)?.is_none());
        Ok(())
    })
    .unwrap();
    drop(db);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn concurrent_workers_can_claim_a_single_role_job_once() {
    use std::sync::Barrier;
    use t2_core::{AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp};
    let directory = std::env::temp_dir().join(format!("t2-claims-{}", uuid::Uuid::new_v4()));
    let owner = "owner";
    let scope = AccountScope::new("https://example.invalid", owner).unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = AccountDb::open(&directory, scope).unwrap();
    let now = Timestamp::new(100, 0).unwrap();
    let ttl = SignedDuration::from_secs(10);
    let lane = "life-plan";
    db.write(&gate, &stamp, |tx| {
        lease::enqueue(
            tx,
            owner,
            lease::Job {
                key: "plan-1",
                lane,
                payload: &json!({"role_id":1}),
                due: now,
            },
        )
    })
    .unwrap();
    let contenders = Barrier::new(4);
    let claims = thread::scope(|scope| {
        let attempts: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    contenders.wait();
                    db.write(&gate, &stamp, |tx| lease::claim(tx, owner, lane, now, ttl))
                        .unwrap()
                })
            })
            .collect();
        attempts
            .into_iter()
            .filter_map(|attempt| attempt.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(claims.len(), 1);
    let first = &claims[0];
    let after_expiry = now + ttl;
    db.write(&gate, &stamp, |tx| {
        let next = lease::claim(tx, owner, lane, after_expiry, ttl)?.unwrap();
        assert_eq!(next.key, first.key);
        assert_eq!(next.attempt, first.attempt + 1);
        assert!(first.complete(tx, owner, after_expiry, |_| Ok(())).is_err());
        next.complete(tx, owner, after_expiry, |_| Ok(()))
    })
    .unwrap();
    drop(db);
    fs::remove_dir_all(directory).unwrap();
}

#[tokio::test]
async fn scheduler_retains_directory_lock_until_the_active_tick_finishes() {
    use std::ops::ControlFlow;
    use t2_core::runtime::scheduler;
    use tokio::sync::{oneshot, watch};

    let directory = std::env::temp_dir().join(format!("t2-tick-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&directory).unwrap();
    let instance = RuntimeInstance::try_acquire(&directory).unwrap().unwrap();
    let (shutdown, receiver) = watch::channel(false);
    let (started, start) = oneshot::channel();
    let (finish, finished) = oneshot::channel();
    let mut signals = Some((started, finished));
    let task = tokio::spawn(scheduler::run(
        instance,
        Duration::from_millis(10),
        receiver,
        move || {
            let (started, finished) = signals.take().expect("shutdown must prevent the next tick");
            async move {
                started.send(()).unwrap();
                finished.await.unwrap();
                Ok(ControlFlow::Continue(()))
            }
        },
    ));
    tokio::time::timeout(Duration::from_secs(2), start)
        .await
        .unwrap()
        .unwrap();
    shutdown.send(true).unwrap();
    assert!(RuntimeInstance::try_acquire(&directory).unwrap().is_none());
    finish.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(RuntimeInstance::try_acquire(&directory).unwrap().is_some());
    fs::remove_file(directory.join("scheduler.lock")).unwrap();
    fs::remove_dir(directory).unwrap();
}
