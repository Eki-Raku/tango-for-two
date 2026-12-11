use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
struct Store(Mutex<Option<SessionSnapshot>>, AtomicBool);

impl SessionPersistence for Store {
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|snapshot| &snapshot.scope == scope)
            .map(|snapshot| (snapshot.tokens.clone(), snapshot.credential_revision)))
    }

    fn restore_verified(&self) -> Result<Option<SessionSnapshot>, SessionError> {
        if self.1.swap(false, Ordering::AcqRel) {
            return Err(SessionError::Transient);
        }
        Ok(self
            .0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|snapshot| snapshot.server_verified)
            .cloned())
    }

    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
        *self.0.lock().unwrap() = Some(snapshot.clone());
        Ok(())
    }

    fn clear(&self) -> Result<(), SessionError> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

fn credentials() -> (SessionScope, SessionTokens) {
    (
        SessionScope {
            backend: "https://qa.invalid".into(),
            account_id: "qa".into(),
            session_id: "sid".into(),
        },
        SessionTokens {
            session_id: "sid".into(),
            access_token: "access".into(),
            refresh_token: "refresh".into(),
        },
    )
}

#[test]
fn temporarily_unreadable_store_restores_the_same_verified_account_when_available() {
    let store = Arc::new(Store::default());
    let (scope, tokens) = credentials();
    let first = NativeSession::with_persistence(store.clone());
    first
        .synchronize_verified(0, scope.clone(), tokens.clone(), None)
        .unwrap();

    let restarted = NativeSession::with_persistence(store.clone());
    store.1.store(true, Ordering::Release);
    assert!(matches!(
        restarted.restore_verified(),
        Err(SessionError::Transient)
    ));
    assert!(restarted.snapshot().unwrap().is_none());
    assert!(store.0.lock().unwrap().is_some());
    restarted.restore_verified().unwrap();
    let restored = restarted.snapshot().unwrap().unwrap();
    assert!(restored.scope == scope);
    assert_eq!(restored.tokens.access_token, tokens.access_token);
    assert_eq!(restored.credential_revision, 1);
}

#[test]
fn packaged_backend_rejects_foreign_login_and_restore_without_changing_credentials() {
    let store = Arc::new(Store::default());
    let (scope, tokens) = credentials();
    let session = NativeSession::with_persistence(store.clone()).with_backend("https://qa.invalid");
    let current = session
        .synchronize_verified(0, scope.clone(), tokens.clone(), None)
        .unwrap();

    for backend in [
        "https://foreign.invalid",
        "https://qa.invalid/other",
        "https://qa.invalid:8443",
    ] {
        let mismatched = SessionScope {
            backend: backend.into(),
            ..scope.clone()
        };
        assert!(matches!(
            session.synchronize_verified(current.generation, mismatched, tokens.clone(), None),
            Err(SessionError::Invalid)
        ));
    }
    assert!(session.is_current(&current));
    assert_eq!(
        store.0.lock().unwrap().as_ref().unwrap().scope.backend,
        scope.backend
    );

    let other_package =
        NativeSession::with_persistence(store.clone()).with_backend("https://other.invalid");
    other_package.restore_verified().unwrap();
    assert!(other_package.snapshot().unwrap().is_none());
    assert!(store.0.lock().unwrap().is_some());
}

#[test]
fn unverified_credentials_cannot_restore_offline_identity_until_verified() {
    let store = Arc::new(Store::default());
    let unverified = NativeSession::with_persistence(store.clone());
    let (scope, tokens) = credentials();
    let snapshot = unverified
        .synchronize(0, scope.clone(), tokens.clone())
        .unwrap();
    assert!(unverified.verified_status().unwrap().1.is_none());
    let restarted = NativeSession::with_persistence(store.clone());
    restarted.restore_verified().unwrap();
    assert!(restarted.verified_status().unwrap().1.is_none());

    unverified
        .synchronize_verified(
            snapshot.generation,
            scope.clone(),
            tokens.clone(),
            Some(snapshot.credential_revision),
        )
        .unwrap();
    let mut stale_tokens = tokens.clone();
    stale_tokens.access_token = "stale".into();
    let late = unverified
        .synchronize(snapshot.generation, scope, stale_tokens)
        .unwrap();
    assert!(late.server_verified);
    assert_eq!(late.tokens.access_token, tokens.access_token);
    restarted.restore_verified().unwrap();
    let (_, current, _) = restarted.verified_status().unwrap();
    let current = current.unwrap();
    assert!(current.server_verified);
    assert_eq!(current.credential_revision, 1);
    restarted.invalidate(&current).unwrap();
    let after_logout = NativeSession::with_persistence(store);
    after_logout.restore_verified().unwrap();
    assert!(after_logout.verified_status().unwrap().1.is_none());
}

#[test]
fn old_verification_and_terminal_decisions_do_not_overwrite_rotated_credentials() {
    let session = NativeSession::default();
    let (scope, tokens) = credentials();
    let old = session
        .synchronize_verified(0, scope.clone(), tokens.clone(), None)
        .unwrap();
    let updated = session
        .refresh(&old, |_| {
            let mut rotated = tokens.clone();
            rotated.refresh_token = "rotated".into();
            Ok(rotated)
        })
        .unwrap();

    assert!(matches!(
        session.synchronize_verified(old.generation, scope, tokens, Some(old.credential_revision)),
        Err(SessionError::Replaced)
    ));
    assert_eq!(
        session.invalidate_revision(&old),
        Err(SessionError::Replaced)
    );
    assert!(session.is_current(&updated));
    assert_eq!(
        session
            .verified_status()
            .unwrap()
            .1
            .unwrap()
            .credential_revision,
        2
    );
}
