use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Default)]
struct Store(Mutex<Option<SessionSnapshot>>);

impl SessionPersistence for Store {
    /// 模拟进程外密文存储，仅返回完全匹配的登录身份。
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|value| &value.scope == scope)
            .map(|value| (value.tokens.clone(), value.credential_revision)))
    }
    /// 保存独立副本，模拟进程被回收后仍保留的原子记录。
    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
        *self.0.lock().unwrap() = Some(snapshot.clone());
        Ok(())
    }
    /// 删除该会话的持久记录。
    fn clear(&self) -> Result<(), SessionError> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

/// 构造同一账号的明确sid，测试不解析或发送真实JWT。
fn credentials(account: &str, revision: usize) -> (SessionScope, SessionTokens) {
    (
        SessionScope {
            backend: "https://qa.invalid".into(),
            account_id: account.into(),
            session_id: format!("sid-{account}"),
        },
        SessionTokens {
            access_token: format!("access-{revision}"),
            refresh_token: format!("refresh-{revision}"),
            session_id: format!("sid-{account}"),
        },
    )
}

#[test]
fn credential_store_wait_does_not_hold_session_readers() {
    use std::{sync::mpsc, thread, time::Duration};

    struct SlowSave {
        started: mpsc::Sender<()>,
        release: Mutex<mpsc::Receiver<()>>,
    }

    impl SessionPersistence for SlowSave {
        fn restore(&self, _: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
            Ok(None)
        }
        fn save(&self, _: &SessionSnapshot) -> Result<(), SessionError> {
            self.started.send(()).unwrap();
            self.release
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(10))
                .unwrap();
            Ok(())
        }
        fn clear(&self) -> Result<(), SessionError> {
            Ok(())
        }
    }

    let (started, waiting) = mpsc::channel();
    let (release, allowed) = mpsc::channel();
    let session = NativeSession::with_persistence(Arc::new(SlowSave {
        started,
        release: Mutex::new(allowed),
    }));
    let (scope, tokens) = credentials("a", 1);
    thread::scope(|threads| {
        let pending = threads.spawn(|| session.synchronize_verified(0, scope, tokens, None));
        waiting.recv_timeout(Duration::from_secs(5)).unwrap();
        let (send, received) = mpsc::channel();
        let shared = &session;
        threads.spawn(move || {
            send.send(
                shared
                    .verified_status()
                    .map(|(generation, current, _)| (generation, current.is_some())),
            )
            .unwrap()
        });
        let while_waiting = received.recv_timeout(Duration::from_secs(2));
        release.send(()).unwrap();
        assert_eq!(while_waiting.unwrap(), Ok((1, false)));
        assert!(pending.join().unwrap().is_ok());
    });
    assert_eq!(
        session
            .verified_status()
            .unwrap()
            .1
            .unwrap()
            .scope
            .account_id,
        "a"
    );
}

#[test]
fn paused_page_then_process_restart_restores_rotated_pair() {
    let store = Arc::new(Store::default());
    let (scope, old) = credentials("a", 1);
    {
        let session = NativeSession::with_persistence(store.clone());
        let before = session.synchronize(0, scope.clone(), old.clone()).unwrap();
        session
            .refresh(&before, |_| Ok(credentials("a", 2).1))
            .unwrap();
        // 页面从未收到/保存新对，直接模拟进程结束，且不依赖服务端12秒幂等窗口。
    }
    let restored = NativeSession::with_persistence(store);
    let current = restored.synchronize(0, scope, old).unwrap();
    assert_eq!(current.tokens.refresh_token, "refresh-2");
    assert_eq!(current.credential_revision, 2);
}

#[test]
fn different_account_does_not_adopt_previous_persisted_pair() {
    let store = Arc::new(Store::default());
    let first = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials("a", 1);
    first.synchronize(0, scope, tokens).unwrap();
    let second = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials("b", 9);
    let current = second.synchronize(0, scope, tokens).unwrap();
    assert_eq!(current.tokens.refresh_token, "refresh-9");
    assert_eq!(
        store.0.lock().unwrap().as_ref().unwrap().scope.account_id,
        "b"
    );
}

#[test]
fn explicit_logout_removes_persisted_credentials() {
    let store = Arc::new(Store::default());
    let session = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials("a", 1);
    let current = session.synchronize(0, scope, tokens).unwrap();
    session.invalidate(&current).unwrap();
    assert!(store.0.lock().unwrap().is_none());
}

#[test]
fn late_refresh_response_cannot_persist_after_account_replacement() {
    let store = Arc::new(Store::default());
    let session = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials("a", 1);
    let current = session.synchronize(0, scope, tokens).unwrap();
    let result = session.refresh(&current, |_| {
        let (scope, tokens) = credentials("b", 9);
        session
            .synchronize(session.generation().unwrap(), scope, tokens)
            .unwrap();
        Ok(credentials("a", 2).1)
    });
    assert!(matches!(result, Err(SessionError::Replaced)));
    assert_eq!(
        store.0.lock().unwrap().as_ref().unwrap().scope.account_id,
        "b"
    );
}

struct FailOnceStore {
    store: Store,
    writes: AtomicUsize,
    fail_at: usize,
}

impl SessionPersistence for FailOnceStore {
    /// 恢复仍使用真实已写成功的副本。
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
        self.store.restore(scope)
    }
    /// 第三次写入模拟服务器轮换后的磁盘故障，其他写入正常。
    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
        if self.writes.fetch_add(1, Ordering::SeqCst) == self.fail_at {
            return Err(SessionError::Transient);
        }
        self.store.save(snapshot)
    }
    /// 清除模拟存储。
    fn clear(&self) -> Result<(), SessionError> {
        self.store.clear()
    }
}

#[test]
fn post_rotation_disk_failure_keeps_new_pair_and_never_resends_old_refresh() {
    let store = Arc::new(FailOnceStore {
        store: Store::default(),
        writes: AtomicUsize::new(0),
        fail_at: 2,
    });
    let session = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials("a", 1);
    let before = session.synchronize(0, scope, tokens).unwrap();
    let result = session.refresh(&before, |_| Ok(credentials("a", 2).1));
    assert!(matches!(result, Err(SessionError::Transient)));
    assert_eq!(
        session.snapshot().unwrap().unwrap().tokens.refresh_token,
        "refresh-2"
    );
    assert!(!session.is_current(&before)); // 未安全落盘时禁止通知或发布凭据。
    assert_eq!(
        store
            .store
            .0
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .tokens
            .refresh_token,
        "refresh-1"
    );
    let recovered = session
        .refresh(&before, |_| panic!("旧refresh不得再次发网络请求"))
        .unwrap();
    assert_eq!(recovered.tokens.refresh_token, "refresh-2");
    assert!(session.is_current(&recovered));
    assert_eq!(
        store
            .store
            .0
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .tokens
            .refresh_token,
        "refresh-2"
    );
}

#[test]
fn failed_resave_during_cold_restore_never_reverts_to_page_old_pair() {
    let store = Arc::new(FailOnceStore {
        store: Store::default(),
        writes: AtomicUsize::new(0),
        fail_at: 3,
    });
    let initial = NativeSession::with_persistence(store.clone());
    let (scope, old) = credentials("a", 1);
    let before = initial.synchronize(0, scope.clone(), old.clone()).unwrap();
    initial
        .refresh(&before, |_| Ok(credentials("a", 2).1))
        .unwrap();
    let restarted = NativeSession::with_persistence(store.clone());
    assert!(matches!(
        restarted.synchronize(0, scope.clone(), old.clone()),
        Err(SessionError::Transient)
    ));
    assert_eq!(
        restarted.snapshot().unwrap().unwrap().tokens.refresh_token,
        "refresh-2"
    );
    let current = restarted
        .synchronize(restarted.generation().unwrap(), scope, old)
        .unwrap();
    assert_eq!(current.tokens.refresh_token, "refresh-2");
    assert_eq!(
        store
            .store
            .0
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .tokens
            .refresh_token,
        "refresh-2"
    );
}

struct ClearFailStore {
    store: Store,
    clears: AtomicUsize,
}

impl SessionPersistence for ClearFailStore {
    /// 返回已持久的匹配会话。
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
        self.store.restore(scope)
    }
    /// 保存当前会话。
    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
        self.store.save(snapshot)
    }
    /// 仅首次删除失败，验证显式退出能重试实际删除。
    fn clear(&self) -> Result<(), SessionError> {
        if self.clears.fetch_add(1, Ordering::SeqCst) == 0 {
            return Err(SessionError::Transient);
        }
        self.store.clear()
    }
}

#[test]
fn explicit_logout_retries_pending_delete_until_storage_is_really_removed() {
    let store = Arc::new(ClearFailStore {
        store: Store::default(),
        clears: AtomicUsize::new(0),
    });
    let session = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials("a", 1);
    let before = session.synchronize(0, scope.clone(), tokens).unwrap();
    assert!(matches!(
        session.invalidate(&before),
        Err(SessionError::Transient)
    ));
    let (generation, current, pending) = session.status().unwrap();
    assert!(current.is_none());
    assert!(pending == Some(scope.clone()));
    assert!(store.store.0.lock().unwrap().is_some());
    session
        .retry_invalidation(generation, &scope.backend, &scope.session_id)
        .unwrap();
    assert!(store.store.0.lock().unwrap().is_none());
    assert!(session.status().unwrap().2.is_none());
}

#[test]
fn pending_delete_from_old_account_cannot_remove_new_account_storage() {
    let store = Arc::new(ClearFailStore {
        store: Store::default(),
        clears: AtomicUsize::new(0),
    });
    let session = NativeSession::with_persistence(store.clone());
    let (old_scope, tokens) = credentials("a", 1);
    let before = session.synchronize(0, old_scope.clone(), tokens).unwrap();
    assert!(session.invalidate(&before).is_err());
    let old_generation = session.generation().unwrap();
    let (scope, tokens) = credentials("b", 9);
    session.synchronize(old_generation, scope, tokens).unwrap();
    assert!(matches!(
        session.retry_invalidation(old_generation, &old_scope.backend, &old_scope.session_id),
        Err(SessionError::Replaced)
    ));
    assert_eq!(store.clears.load(Ordering::SeqCst), 1);
    assert_eq!(
        store
            .store
            .0
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .scope
            .account_id,
        "b"
    );
}
