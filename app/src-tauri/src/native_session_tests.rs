use super::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc, Arc, Barrier,
};

fn scope(account: &str) -> SessionScope {
    SessionScope {
        backend: "https://qa.invalid".into(),
        account_id: account.into(),
        session_id: format!("sid-{account}"),
    }
}

fn tokens(account: &str, revision: usize) -> SessionTokens {
    SessionTokens {
        access_token: format!("access-{account}-{revision}"),
        refresh_token: format!("refresh-{account}-{revision}"),
        session_id: format!("sid-{account}"),
    }
}

fn login(vault: &NativeSession, account: &str) -> SessionSnapshot {
    vault
        .synchronize(
            vault.generation().unwrap(),
            scope(account),
            tokens(account, 1),
        )
        .unwrap()
}

#[test]
fn a_commit_rejects_nested_session_access_and_releases_the_guard() {
    let vault = NativeSession::default();
    let current = login(&vault, "review");
    let result = vault
        .while_current(&current, || {
            assert!(matches!(
                vault.verified_status(),
                Err(SessionError::Transient)
            ));
            assert!(matches!(
                vault.refresh(&current, |_| panic!("nested refresh must not run")),
                Err(SessionError::Transient)
            ));
            assert_eq!(
                vault.while_current(&current, || ()),
                Err(SessionError::Transient)
            );
            42
        })
        .unwrap();
    assert_eq!(result, 42);
    assert!(vault.is_current(&current));
}

#[test]
fn nested_commits_reject_only_a_session_already_on_this_threads_stack() {
    fn enter(vaults: &[NativeSession], current: &[SessionSnapshot], route: &[usize], active: u8) {
        let Some((&index, rest)) = route.split_first() else {
            return;
        };
        let bit = 1 << index;
        let result = vaults[index].while_current(&current[index], || {
            assert_eq!(
                active & bit,
                0,
                "a repeated commit must not run its callback"
            );
            enter(vaults, current, rest, active | bit);
        });
        assert_eq!(
            result,
            if active & bit == 0 {
                Ok(())
            } else {
                Err(SessionError::Transient)
            }
        );
        for (i, vault) in vaults.iter().enumerate() {
            assert_eq!(vault.is_current(&current[i]), active & (1 << i) == 0);
        }
    }
    let vaults = [
        NativeSession::default(),
        NativeSession::default(),
        NativeSession::default(),
    ];
    let snapshots: Vec<_> = vaults
        .iter()
        .map(|vault| login(vault, "same-account"))
        .collect();
    for a in 0..3 {
        for b in 0..3 {
            for c in 0..3 {
                for d in 0..3 {
                    enter(&vaults, &snapshots, &[a, b, c, d], 0);
                }
            }
        }
    }
}

#[test]
fn concurrent_page_and_stream_refresh_make_one_request() {
    let vault = Arc::new(NativeSession::default());
    let snapshot = login(&vault, "a");
    let barrier = Arc::new(Barrier::new(3));
    let requests = Arc::new(AtomicUsize::new(0));
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let (vault, barrier, requests, snapshot) = (
                vault.clone(),
                barrier.clone(),
                requests.clone(),
                snapshot.clone(),
            );
            std::thread::spawn(move || {
                barrier.wait();
                vault
                    .refresh(&snapshot, |_| {
                        requests.fetch_add(1, Ordering::SeqCst);
                        Ok(tokens("a", 2))
                    })
                    .unwrap()
            })
        })
        .collect();
    barrier.wait();
    for handle in handles {
        assert_eq!(handle.join().unwrap().tokens.refresh_token, "refresh-a-2");
    }
    assert_eq!(requests.load(Ordering::SeqCst), 1);
}

#[test]
fn stale_page_snapshot_adopts_native_rotated_tokens() {
    let vault = NativeSession::default();
    let original = login(&vault, "a");
    vault.refresh(&original, |_| Ok(tokens("a", 2))).unwrap();
    let adopted = vault
        .synchronize(original.generation, scope("a"), tokens("a", 1))
        .unwrap();
    assert_eq!(adopted.tokens.access_token, "access-a-2");
    assert_eq!(adopted.credential_revision, 2);
}

#[test]
fn late_success_after_account_switch_cannot_overwrite_new_account() {
    late_response_after_switch(Ok(tokens("a", 2)));
}

#[test]
fn late_terminal_response_cannot_clear_new_account() {
    late_response_after_switch(Err(SessionError::Terminal));
}

fn late_response_after_switch(response: Result<SessionTokens, SessionError>) {
    let vault = Arc::new(NativeSession::default());
    let original = login(&vault, "a");
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let worker_vault = vault.clone();
    let worker = std::thread::spawn(move || {
        worker_vault.refresh(&original, |_| {
            entered_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            response
        })
    });
    entered_rx.recv().unwrap();
    login(&vault, "b");
    release_tx.send(()).unwrap();
    assert!(matches!(
        worker.join().unwrap(),
        Err(SessionError::Replaced)
    ));
    let current = vault.snapshot().unwrap().unwrap();
    assert_eq!(current.scope.account_id, "b");
    assert_eq!(current.tokens.refresh_token, "refresh-b-1");
}

#[test]
fn logout_invalidates_queued_work_and_blocks_old_credentials() {
    let vault = NativeSession::default();
    let original = login(&vault, "a");
    vault.invalidate(&original).unwrap();
    assert!(!vault.is_current(&original));
    assert!(matches!(
        vault.refresh(&original, |_| panic!("must not refresh logged-out session")),
        Err(SessionError::Replaced)
    ));
    assert!(matches!(
        vault.synchronize(vault.generation().unwrap(), scope("a"), tokens("a", 1)),
        Err(SessionError::Terminal)
    ));
    assert!(vault.snapshot().unwrap().is_none());
}

#[test]
fn stale_cleanup_cannot_invalidate_replacement_login() {
    let vault = NativeSession::default();
    let original = login(&vault, "a");
    let replacement = login(&vault, "b");
    assert!(matches!(
        vault.invalidate(&original),
        Err(SessionError::Replaced)
    ));
    assert!(vault.is_current(&replacement));
}

#[test]
fn terminal_refresh_blocks_same_session_until_new_login() {
    let vault = NativeSession::default();
    let original = login(&vault, "a");
    assert!(matches!(
        vault.refresh(&original, |_| Err(SessionError::Terminal)),
        Err(SessionError::Terminal)
    ));
    assert!(vault.snapshot().unwrap().is_none());
    assert!(matches!(
        vault.synchronize(vault.generation().unwrap(), scope("a"), tokens("a", 1)),
        Err(SessionError::Terminal)
    ));
    assert_eq!(login(&vault, "b").scope.account_id, "b");
}

#[test]
fn transient_failure_preserves_valid_credentials() {
    let vault = NativeSession::default();
    let original = login(&vault, "a");
    assert!(matches!(
        vault.refresh(&original, |_| Err(SessionError::Transient)),
        Err(SessionError::Transient)
    ));
    assert!(vault.is_current(&original));
    assert_eq!(
        vault.snapshot().unwrap().unwrap().tokens.refresh_token,
        "refresh-a-1"
    );
}

#[test]
fn wrong_session_in_refresh_result_is_rejected() {
    let vault = NativeSession::default();
    let original = login(&vault, "a");
    assert!(matches!(
        vault.refresh(&original, |_| Ok(tokens("b", 2))),
        Err(SessionError::Invalid)
    ));
    assert_eq!(
        vault.snapshot().unwrap().unwrap().tokens.refresh_token,
        "refresh-a-1"
    );
}

#[test]
fn local_gate_retires_before_replacement_operations_touch_storage() {
    use t2_core::{AccountGate, AccountScope, AccountStatus, SessionStamp, T2Error};

    let gate = Arc::new(AccountGate::default());
    let vault = NativeSession::default().with_local_gate(gate.clone());
    let first = login(&vault, "a");
    let stamp = |session: &SessionSnapshot| {
        SessionStamp::new(
            AccountScope::new(&session.scope.backend, &session.scope.account_id).unwrap(),
            session.generation,
        )
    };
    gate.activate(stamp(&first), AccountStatus::Active).unwrap();
    let replacement = login(&vault, "b");
    assert!(matches!(
        gate.activate(stamp(&first), AccountStatus::Active),
        Err(T2Error::LocalSessionChanged)
    ));
    gate.activate(stamp(&replacement), AccountStatus::Active)
        .unwrap();
    vault.invalidate(&replacement).unwrap();
    assert!(matches!(
        gate.activate(stamp(&replacement), AccountStatus::Active),
        Err(T2Error::LocalSessionChanged)
    ));
}
