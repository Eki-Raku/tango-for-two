use super::{client, error_code, native_session, verify_login, CONFIGURED_BACKEND};
use crate::native_session::{
    NativeSession, SessionError, SessionScope, SessionSnapshot, TrustedDevice,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, sync::Mutex};
use tauri::AppHandle;
#[cfg(target_os = "android")]
use {std::sync::Arc, tauri::Manager};

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthAction {
    Login,
    Register,
    Recover,
}

impl AuthAction {
    fn route(self) -> &'static str {
        match self {
            Self::Login => "login",
            Self::Register => "register",
            Self::Recover => "silent-login",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuthInput {
    device_id: String,
    device_fingerprint: Value,
    device_label: String,
    target: Option<String>,
    channel: Option<String>,
    code: Option<String>,
    user_name: Option<String>,
    remember_device: Option<bool>,
    trust_version: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthReply {
    http_status: u16,
    envelope: Value,
}

impl AuthInput {
    fn request_body(&self, action: AuthAction) -> Result<Value, SessionError> {
        if self.device_id.is_empty()
            || self.device_id.len() > 128
            || !self.device_id.bytes().all(|byte| byte.is_ascii_graphic())
            || !self.device_fingerprint.is_object()
            || self.device_label.len() > 256
        {
            return Err(SessionError::Invalid);
        }
        let mut body = json!({
            "device_id": self.device_id,
            "device_fingerprint": self.device_fingerprint,
            "device_label": self.device_label,
        });
        if action != AuthAction::Recover {
            body["target"] = json!(self.target);
            body["channel"] = json!(self.channel);
            body["code"] = json!(self.code);
            body["remember_device"] = json!(self.remember_device.unwrap_or(false));
            if action == AuthAction::Register && self.user_name.is_some() {
                body["user_name"] = json!(self.user_name);
            }
        }
        Ok(body)
    }
}

fn submit(backend: &str, action: AuthAction, body: &Value) -> Result<AuthReply, SessionError> {
    let encoded = serde_json::to_vec(body).map_err(|_| SessionError::Invalid)?;
    if encoded.len() > 16_384 {
        return Err(SessionError::Invalid);
    }
    let response = client()?
        .post(format!("{}/api/auth/{}", super::account_origin(backend)?, action.route()))
        .header("Content-Type", "application/json")
        .header(
            "X-T2-Device-Id",
            body["device_id"].as_str().ok_or(SessionError::Invalid)?,
        )
        .body(encoded)
        .send()
        .map_err(|_| SessionError::Transient)?;
    let http_status = response.status().as_u16();
    let mut bytes = Vec::new();
    response
        .take((super::AUTH_BODY_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| SessionError::Transient)?;
    if bytes.len() > super::AUTH_BODY_LIMIT {
        return Err(SessionError::Transient);
    }
    let envelope = serde_json::from_slice(&bytes).map_err(|_| SessionError::Transient)?;
    Ok(AuthReply {
        http_status,
        envelope,
    })
}

fn exchange(
    session: &NativeSession,
    backend: &str,
    action: AuthAction,
    input: AuthInput,
    submit: impl FnOnce(&Value) -> Result<AuthReply, SessionError>,
    verify: impl FnOnce(&SessionScope, &super::SessionTokens) -> Result<Value, SessionError>,
) -> Result<Option<(AuthReply, Option<SessionSnapshot>)>, SessionError> {
    let recovering = action == AuthAction::Recover;
    let mut body = input.request_body(action)?;
    let recovery = if recovering {
        let Some(version) = input.trust_version.as_deref() else {
            return Ok(None);
        };
        Some((backend, input.device_id.as_str(), version))
    } else {
        None
    };
    let Some(attempt) = session.begin_auth(recovery)? else {
        return Ok(None);
    };
    if recovering {
        let trust = attempt.trust.as_ref().ok_or(SessionError::Replaced)?;
        if let Some(snapshot) = attempt.unsaved.clone() {
            let user = verify(&snapshot.scope, &snapshot.tokens)?;
            let trust = trust.clone();
            let snapshot = session.install_auth(
                attempt,
                snapshot.scope,
                snapshot.tokens,
                Some(trust.clone()),
            )?;
            return Ok(Some((
                AuthReply {
                    http_status: 200,
                    envelope: json!({
                        "code": 200, "data": {
                            "access_token": snapshot.tokens.access_token,
                            "refresh_token": snapshot.tokens.refresh_token,
                            "session_id": snapshot.scope.session_id,
                            "user": user,
                            "trusted_session": trust.version,
                        }
                    }),
                },
                Some(snapshot),
            )));
        }
        body["trusted_credential"] = json!(trust.credential);
    }
    let mut reply = submit(&body)?;
    let accepted = (200..300).contains(&reply.http_status) && reply.envelope["code"] == 200;
    if !accepted {
        if recovering
            && reply.http_status == 401
            && reply.envelope["data"]["error_code"] == "AUTH-1013"
        {
            session.discard_trust(&attempt)?;
        }
        let original = reply.envelope;
        reply.envelope = json!({
            "code": original["code"], "msg": original["msg"], "trace_id": original["trace_id"],
            "data": {
                "error_code": original["data"]["error_code"],
                "error_message": original["data"]["error_message"],
            },
        });
        return Ok(Some((reply, None)));
    }

    let data = reply.envelope["data"]
        .as_object_mut()
        .ok_or(SessionError::Invalid)?;
    let secret = data
        .remove("trusted_credential")
        .and_then(|value| value.as_str().map(str::to_owned));
    data.remove("trusted_session");
    let text = |key| {
        data.get(key)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or(SessionError::Invalid)
    };
    let (scope, tokens) = super::CredentialInput {
        backend_scope: backend.to_owned(),
        session_id: text("session_id")?,
        access_token: text("access_token")?,
        refresh_token: text("refresh_token")?,
    }
    .validate()?;
    if data["user"]["user_id"] != scope.account_id
        || recovering
            && attempt
                .trust
                .as_ref()
                .is_none_or(|trust| trust.account_id != scope.account_id)
    {
        return Err(SessionError::Invalid);
    }
    if data["user"]["account_status"] != "active" || data["user"]["is_active"] != true {
        session.discard_trust(&attempt)?;
        if recovering {
            return Err(SessionError::Forbidden);
        }
        // The page still supports actions for a closing account. It receives
        // the tokens without an active native game session.
        return Ok(Some((reply, None)));
    }
    if let Err(error) = verify(&scope, &tokens) {
        if recovering && error == SessionError::Forbidden {
            session.discard_trust(&attempt)?;
        }
        return Err(error);
    }
    let trust = secret
        .filter(|_| recovering || input.remember_device == Some(true))
        .map(|credential| TrustedDevice {
            backend: backend.to_owned(),
            account_id: scope.account_id.clone(),
            device_id: input.device_id,
            credential,
            version: uuid::Uuid::new_v4().simple().to_string(),
        });
    if recovering && trust.is_none() {
        return Err(SessionError::Transient);
    }
    if let Some(trust) = &trust {
        data.insert("trusted_session".into(), json!(trust.version));
    }
    let snapshot = session.install_auth(attempt, scope, tokens, trust)?;
    Ok(Some((reply, Some(snapshot))))
}

#[tauri::command]
pub async fn native_auth_exchange(
    app: AppHandle,
    backend_scope: String,
    action: AuthAction,
    input: AuthInput,
) -> Result<Option<AuthReply>, &'static str> {
    if !CONFIGURED_BACKEND.starts_with("https://") || backend_scope != CONFIGURED_BACKEND {
        return Err(error_code(SessionError::Invalid));
    }
    let session = native_session(&app);
    tauri::async_runtime::spawn_blocking(move || {
        static RECOVERY: Mutex<()> = Mutex::new(());
        let _recovery = if action == AuthAction::Recover {
            Some(RECOVERY.try_lock().map_err(|_| SessionError::Transient)?)
        } else {
            None
        };
        let result = exchange(
            &session,
            CONFIGURED_BACKEND,
            action,
            input,
            |body| submit(CONFIGURED_BACKEND, action, body),
            verify_login,
        )?;
        let Some((reply, snapshot)) = result else {
            return Ok(None);
        };
        if let Some(snapshot) = snapshot {
            #[cfg(target_os = "android")]
            {
                let runtime = app.state::<Arc<crate::android_realtime::AndroidRealtime>>();
                let _mutation = runtime
                    .mutation
                    .lock()
                    .map_err(|_| SessionError::Transient)?;
                session.verified_status_for(&snapshot)?;
                runtime.synchronize_auth(&app, snapshot.generation)?;
                runtime.wake();
            }
            session.verified_status_for(&snapshot)?;
            crate::local_chat::wake_current(&app);
        }
        Ok(Some(reply))
    })
    .await
    .map_err(|_| error_code(SessionError::Transient))?
    .map_err(error_code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_session::{SessionPersistence, SessionTokens, StoredAuth};
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use std::sync::Arc;

    const BACKEND: &str = "https://fixture.invalid";

    #[derive(Default)]
    struct TestStore {
        bytes: Mutex<Option<Vec<u8>>>,
        fail: std::sync::atomic::AtomicBool,
    }

    impl SessionPersistence for TestStore {
        fn restore(&self, _: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
            Ok(None)
        }
        fn restore_auth(&self) -> Result<StoredAuth, SessionError> {
            match &*self.bytes.lock().unwrap() {
                Some(bytes) => super::super::decode_stored_auth(bytes),
                None => Ok(StoredAuth::default()),
            }
        }
        fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
            self.save_auth(Some(snapshot), None)
        }
        fn save_auth(
            &self,
            snapshot: Option<&SessionSnapshot>,
            trust: Option<&TrustedDevice>,
        ) -> Result<(), SessionError> {
            if self.fail.swap(false, std::sync::atomic::Ordering::SeqCst) {
                return Err(SessionError::Transient);
            }
            *self.bytes.lock().unwrap() = Some(super::super::encode_stored_auth(snapshot, trust)?);
            Ok(())
        }
        fn clear(&self) -> Result<(), SessionError> {
            *self.bytes.lock().unwrap() = None;
            Ok(())
        }
    }

    fn input(remember: bool, version: Option<String>) -> AuthInput {
        AuthInput {
            device_id: "fixture-device".into(),
            device_label: "fixture mac".into(),
            device_fingerprint: json!({"platform":"fixture"}),
            target: Some("fixture@example.invalid".into()),
            channel: Some("email".into()),
            code: Some("123456".into()),
            user_name: None,
            remember_device: Some(remember),
            trust_version: version,
        }
    }

    fn user(account: &str) -> Value {
        json!({"user_id":account,"account_status":"active","is_active":true})
    }

    fn accepted(account: &str, sid: &str, trust: &str) -> AuthReply {
        let token = format!(
            "fixture.{}.signature",
            URL_SAFE_NO_PAD.encode(json!({"user_id":account,"sid":sid}).to_string())
        );
        AuthReply {
            http_status: 200,
            envelope: json!({
                "code": 200,
                "data": {
                    "user": user(account), "session_id": sid, "access_token": token, "refresh_token": token,
                    "trusted_credential": trust,
                }
            }),
        }
    }

    fn login(session: &NativeSession, remember: bool) -> SessionSnapshot {
        let (reply, snapshot) = exchange(
            session,
            BACKEND,
            AuthAction::Login,
            input(remember, None),
            |body| {
                assert_eq!(body["remember_device"], remember);
                assert!(body.get("trusted_credential").is_none());
                Ok(accepted("account-a", "initial", "fixture-secret"))
            },
            |scope, _| Ok(user(&scope.account_id)),
        )
        .unwrap()
        .unwrap();
        assert!(reply.envelope["data"].get("trusted_credential").is_none());
        assert!(!reply.envelope.to_string().contains("fixture-secret"));
        assert_eq!(
            reply.envelope["data"]["trusted_session"].is_string(),
            remember
        );
        snapshot.unwrap()
    }

    fn expire(session: &NativeSession, before: &SessionSnapshot) {
        assert!(matches!(
            session.refresh(before, |_| Err(SessionError::Terminal)),
            Err(SessionError::Terminal)
        ));
        assert!(session.verified_status().unwrap().1.is_none());
    }

    #[test]
    fn stored_credentials_reject_partial_records_and_preserve_each_optional_component() {
        use crate::native_auth::{decode_stored_auth, encode_stored_auth};

        let store = Arc::new(TestStore::default());
        let session = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        let snapshot = login(&session, true);
        let restored = store.restore_auth().unwrap();
        let trust = restored.trust.unwrap();
        for include_session in [false, true] {
            for include_trust in [false, true] {
                let bytes = encode_stored_auth(
                    include_session.then_some(&snapshot),
                    include_trust.then_some(&trust),
                )
                .unwrap();
                let decoded = decode_stored_auth(&bytes).unwrap();
                assert_eq!(decoded.session.is_some(), include_session);
                assert_eq!(decoded.trust.is_some(), include_trust);
                assert!(
                    encode_stored_auth(decoded.session.as_ref(), decoded.trust.as_ref()).unwrap()
                        == bytes
                );
                for end in 0..bytes.len() {
                    assert!(matches!(
                        decode_stored_auth(&bytes[..end]),
                        Err(SessionError::Invalid)
                    ));
                }
            }
        }
        let bytes = encode_stored_auth(Some(&snapshot), Some(&trust)).unwrap();
        let original: Value = serde_json::from_slice(&bytes).unwrap();
        for (field, value) in [
            ("/version", json!(1)),
            ("/version", json!(3)),
            ("/session/accountId", json!("different-account")),
            ("/session/sessionId", json!("old-session")),
            ("/session/credentialRevision", json!(0)),
            ("/trust/version", json!("bad-version")),
        ] {
            let mut changed = original.clone();
            *changed.pointer_mut(field).unwrap() = value;
            assert!(matches!(
                decode_stored_auth(&serde_json::to_vec(&changed).unwrap()),
                Err(SessionError::Invalid)
            ));
        }
    }

    fn prove_restart(store: Arc<dyn SessionPersistence>) {
        let session = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        let initial = login(&session, true);
        let original_version = session.trust_version().unwrap();
        let restarted = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        assert_eq!(restarted.trust_version().unwrap(), original_version);
        assert!(exchange(
            &restarted,
            BACKEND,
            AuthAction::Recover,
            input(false, original_version.clone()),
            |_| { panic!("restored normal session must take precedence") },
            |_, _| unreachable!()
        )
        .unwrap()
        .is_none());
        let before = restarted.verified_status().unwrap().1.unwrap();
        assert_eq!(before.scope.session_id, initial.scope.session_id);
        expire(&restarted, &before);

        let restarted = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        assert!(restarted.snapshot().unwrap().is_none());
        let (reply, after) = exchange(
            &restarted,
            BACKEND,
            AuthAction::Recover,
            input(false, original_version.clone()),
            |body| {
                assert_eq!(body["trusted_credential"], "fixture-secret");
                assert!(body.get("code").is_none());
                Ok(accepted("account-a", "recovered", "fixture-rotated-secret"))
            },
            |scope, _| {
                assert_eq!(scope.account_id, "account-a");
                Ok(user(&scope.account_id))
            },
        )
        .unwrap()
        .unwrap();
        assert!(!reply
            .envelope
            .to_string()
            .contains("fixture-rotated-secret"));
        let rotated = restarted.trust_version().unwrap();
        assert_ne!(rotated, original_version);
        assert_eq!(after.unwrap().scope.session_id, "recovered");

        let restarted = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        assert_eq!(restarted.trust_version().unwrap(), rotated);
        restarted
            .invalidate(&restarted.verified_status().unwrap().1.unwrap())
            .unwrap();
        let restarted = NativeSession::with_persistence(store).with_backend(BACKEND);
        assert!(restarted.trust_version().unwrap().is_none());
        assert!(restarted.verified_status().unwrap().1.is_none());
    }

    #[test]
    fn restores_rotates_and_clears_trust_across_restarts() {
        prove_restart(Arc::new(TestStore::default()));
        let session =
            NativeSession::with_persistence(Arc::new(TestStore::default())).with_backend(BACKEND);
        login(&session, false);
        assert!(session.trust_version().unwrap().is_none());
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn desktop_files_preserve_and_rotate_the_independent_trust_record() {
        let directory = tempfile::tempdir().unwrap();
        use crate::desktop_credentials::DesktopCredentials;
        #[cfg(target_os = "macos")]
        let store = DesktopCredentials::new(directory.path());
        #[cfg(target_os = "windows")]
        let store = DesktopCredentials::new(directory.path(), BACKEND);
        prove_restart(Arc::new(store));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_auth_persists_by_backend_and_retires_the_previous_account() {
        use crate::desktop_credentials::DesktopCredentials;

        const OTHER_BACKEND: &str = "https://other.example.invalid";
        let directory = tempfile::tempdir().unwrap();
        let store = Arc::new(DesktopCredentials::new(directory.path(), BACKEND));
        let other = DesktopCredentials::new(directory.path(), OTHER_BACKEND);
        let session = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        let account_a = login(&session, true);
        let trust_a = store.restore_auth().unwrap().trust.unwrap();
        assert!(other.restore_auth().unwrap().session.is_none());
        assert!(other.restore_auth().unwrap().trust.is_none());
        assert!(matches!(other.save(&account_a), Err(SessionError::Invalid)));

        let mut other_snapshot = account_a.clone();
        other_snapshot.scope.backend = OTHER_BACKEND.into();
        other.save(&other_snapshot).unwrap();

        exchange(
            &session,
            BACKEND,
            AuthAction::Login,
            input(true, None),
            |_| Ok(accepted("account-b", "second", "another-fixture-secret")),
            |scope, _| Ok(user(&scope.account_id)),
        )
        .unwrap()
        .unwrap();
        let restored = store.restore_auth().unwrap();
        assert!(store.restore(&account_a.scope).unwrap().is_none());
        assert_eq!(restored.session.as_ref().unwrap().scope.account_id, "account-b");
        assert_eq!(restored.trust.unwrap().account_id, "account-b");
        assert!(matches!(store.save_auth(restored.session.as_ref(), Some(&trust_a)), Err(SessionError::Invalid)));
        assert!(other.restore(&other_snapshot.scope).unwrap().is_some());
        store.clear().unwrap();
        assert!(other.restore(&other_snapshot.scope).unwrap().is_some());
    }

    #[test]
    fn a_pending_recovery_cannot_replace_manual_login_or_clear_it_on_rejection() {
        let session =
            NativeSession::with_persistence(Arc::new(TestStore::default())).with_backend(BACKEND);
        let initial = login(&session, true);
        expire(&session, &initial);
        let before = session.trust_version().unwrap();
        let result = exchange(
            &session,
            BACKEND,
            AuthAction::Recover,
            input(false, before),
            |_| {
                exchange(
                    &session,
                    BACKEND,
                    AuthAction::Login,
                    input(false, None),
                    |_| Ok(accepted("manual-account", "manual", "unused")),
                    |scope, _| Ok(user(&scope.account_id)),
                )
                .unwrap()
                .unwrap();
                Ok(accepted("account-a", "stale", "stale-secret"))
            },
            |scope, _| Ok(user(&scope.account_id)),
        );
        assert!(matches!(result, Err(SessionError::Replaced)));
        assert_eq!(
            session
                .verified_status()
                .unwrap()
                .1
                .unwrap()
                .scope
                .session_id,
            "manual"
        );
        assert!(session.trust_version().unwrap().is_none());
    }

    #[test]
    fn transient_recovery_keeps_trust_and_disk_retry_does_not_repeat_rotation() {
        let store = Arc::new(TestStore::default());
        let session = NativeSession::with_persistence(store.clone()).with_backend(BACKEND);
        let initial = login(&session, true);
        expire(&session, &initial);
        let version = session.trust_version().unwrap();
        assert!(matches!(
            exchange(
                &session,
                BACKEND,
                AuthAction::Recover,
                input(false, version.clone()),
                |_| { Err(SessionError::Transient) },
                |_, _| unreachable!()
            ),
            Err(SessionError::Transient)
        ));
        assert_eq!(session.trust_version().unwrap(), version);
        store.fail.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(matches!(
            exchange(
                &session,
                BACKEND,
                AuthAction::Recover,
                input(false, version),
                |_| { Ok(accepted("account-a", "after", "rotated")) },
                |scope, _| Ok(user(&scope.account_id))
            ),
            Err(SessionError::Transient)
        ));
        assert!(session.verified_status().unwrap().1.is_none());
        assert!(exchange(
            &session,
            BACKEND,
            AuthAction::Recover,
            input(false, session.trust_version().unwrap()),
            |_| {
                panic!("retry must write the already-rotated credential without sending it again")
            },
            |scope, _| Ok(user(&scope.account_id))
        )
        .unwrap()
        .is_some());
        assert_eq!(
            session
                .verified_status()
                .unwrap()
                .1
                .unwrap()
                .scope
                .session_id,
            "after"
        );
    }

    #[test]
    fn authoritative_rejection_and_inactive_account_do_not_recover() {
        let session =
            NativeSession::with_persistence(Arc::new(TestStore::default())).with_backend(BACKEND);
        let initial = login(&session, true);
        expire(&session, &initial);
        let version = session.trust_version().unwrap();
        let result = exchange(
            &session,
            BACKEND,
            AuthAction::Recover,
            input(false, version.clone()),
            |_| Ok(accepted("other-account", "unexpected", "rotated")),
            |_, _| panic!("foreign account cannot reach verification"),
        );
        assert!(matches!(result, Err(SessionError::Invalid)));
        let result = exchange(
            &session,
            BACKEND,
            AuthAction::Recover,
            input(false, version),
            |_| Ok(accepted("account-a", "inactive", "rotated")),
            |_, _| Err(SessionError::Forbidden),
        );
        assert!(matches!(result, Err(SessionError::Forbidden)));
        assert!(session.trust_version().unwrap().is_none());
        assert!(session.verified_status().unwrap().1.is_none());
    }
}
