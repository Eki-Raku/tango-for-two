//! 原生与页面共用的会话；轮换单飞，迟到响应不能覆盖新账号。
use std::{
    cell::RefCell,
    sync::{Arc, Mutex, MutexGuard},
};

thread_local! {
    static ACTIVE_COMMITS: RefCell<Vec<*const NativeSession>> = const { RefCell::new(Vec::new()) };
}

struct CommitGuard;

impl Drop for CommitGuard {
    fn drop(&mut self) {
        ACTIVE_COMMITS.with(|active| active.borrow_mut().pop());
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct SessionScope {
    pub backend: String,
    pub account_id: String,
    pub session_id: String,
}

// 不派生Debug，避免错误日志意外输出凭据；原生不将这些字段落盘。
#[derive(Clone)]
pub struct SessionTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub session_id: String,
}

#[derive(Clone)]
pub struct SessionSnapshot {
    pub scope: SessionScope,
    pub tokens: SessionTokens,
    pub generation: u64,
    pub credential_revision: u64,
    pub server_verified: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionError {
    Replaced,
    Terminal,
    Transient,
    Invalid,
    Forbidden,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrustedDevice {
    pub backend: String,
    pub account_id: String,
    pub device_id: String,
    pub credential: String,
    pub version: String,
}

impl TrustedDevice {
    pub fn valid(&self) -> bool {
        !self.account_id.is_empty()
            && self.account_id.len() <= 256
            && !self.device_id.is_empty()
            && self.device_id.len() <= 128
            && !self.credential.is_empty()
            && self.credential.len() <= 2048
            && self.credential.bytes().all(|byte| byte.is_ascii_graphic())
            && uuid::Uuid::parse_str(&self.version).is_ok()
    }

    fn matches_scope(&self, scope: &SessionScope) -> bool {
        self.backend == scope.backend && self.account_id == scope.account_id
    }
}

#[derive(Default)]
pub(crate) struct StoredAuth {
    pub session: Option<SessionSnapshot>,
    pub trust: Option<TrustedDevice>,
}

pub(crate) struct AuthAttempt<'a> {
    owner: &'a NativeSession,
    generation: u64,
    sequence: u64,
    pub trust: Option<TrustedDevice>,
    pub unsaved: Option<SessionSnapshot>,
}

impl Drop for AuthAttempt<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.owner.lock_state() {
            if state.auth_sequence == self.sequence {
                state.auth_running = false;
            }
        }
    }
}

/// 平台存储必须保护凭据并原子替换；会话锁保证旧响应不能写入新账号。
pub trait SessionPersistence: Send + Sync {
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError>;
    fn restore_verified(&self) -> Result<Option<SessionSnapshot>, SessionError> {
        Ok(None)
    }
    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError>;
    fn clear(&self) -> Result<(), SessionError>;

    fn restore_auth(&self) -> Result<StoredAuth, SessionError> {
        Ok(StoredAuth {
            session: self.restore_verified()?,
            trust: None,
        })
    }

    fn save_auth(
        &self,
        session: Option<&SessionSnapshot>,
        trust: Option<&TrustedDevice>,
    ) -> Result<(), SessionError> {
        debug_assert!(
            trust.is_none(),
            "trusted storage requires a platform implementation"
        );
        match session {
            Some(snapshot) => self.save(snapshot),
            None => self.clear(),
        }
    }
}

#[derive(Default)]
struct SessionState {
    generation: u64,
    current: Option<SessionSnapshot>,
    blocked_scope: Option<SessionScope>,
    durable: bool,
    pending_clear: bool,
    trust: Option<TrustedDevice>,
    auth_sequence: u64,
    auth_running: bool,
}

#[derive(Default)]
pub struct NativeSession {
    state: Mutex<SessionState>,
    refresh_flight: Mutex<()>,
    persistence_flight: Mutex<()>,
    persistence: Option<Arc<dyn SessionPersistence>>,
    local_gate: Option<Arc<t2_core::AccountGate>>,
    allowed_backend: Option<&'static str>,
}

impl NativeSession {
    fn check_reentry(&self) -> Result<(), SessionError> {
        if ACTIVE_COMMITS.with(|active| active.borrow().contains(&std::ptr::from_ref(self))) {
            return Err(SessionError::Transient);
        }
        Ok(())
    }

    fn lock_state(&self) -> Result<MutexGuard<'_, SessionState>, SessionError> {
        self.check_reentry()?;
        self.state.lock().map_err(|_| SessionError::Transient)
    }

    // Encrypting, saving or deleting credentials can wait for the system.
    // Serialize those operations separately from the in-memory state readers.
    fn lock_persistence(&self) -> Result<MutexGuard<'_, ()>, SessionError> {
        self.check_reentry()?;
        self.persistence_flight
            .lock()
            .map_err(|_| SessionError::Transient)
    }

    fn save_persisted(&self, current: &SessionSnapshot) -> Result<(), SessionError> {
        if let Some(store) = &self.persistence {
            let trust = self.lock_state()?.trust.clone();
            store.save_auth(Some(current), trust.as_ref())?;
        }
        Ok(())
    }

    fn clear_persisted(&self) -> Result<(), SessionError> {
        if let Some(store) = &self.persistence {
            let trust = self.lock_state()?.trust.clone();
            store.save_auth(None, trust.as_ref())?;
        }
        self.lock_state()?.pending_clear = false;
        Ok(())
    }

    /// Android使用系统保护存储；纯内存默认实现仅供无平台依赖的契约测试。
    pub fn with_persistence(persistence: Arc<dyn SessionPersistence>) -> Self {
        Self {
            persistence: Some(persistence),
            ..Self::default()
        }
    }
    pub fn with_local_gate(mut self, gate: Arc<t2_core::AccountGate>) -> Self {
        self.local_gate = Some(gate);
        self
    }

    pub fn with_backend(mut self, backend: &'static str) -> Self {
        self.allowed_backend = Some(backend);
        self
    }

    fn accepts_backend(&self, scope: &SessionScope) -> bool {
        self.allowed_backend
            .is_none_or(|backend| scope.backend == backend)
    }

    fn retire_generation(&self, state: &mut SessionState) -> Result<(), SessionError> {
        if let Some(gate) = &self.local_gate {
            gate.deactivate(state.generation)
                .map_err(|_| SessionError::Transient)?;
        }
        state.generation += 1;
        Ok(())
    }

    /// 在同一临界区读取身份版本，避免状态查询拼接出不同账号的元数据。
    #[cfg(any(target_os = "android", test))]
    pub fn status(
        &self,
    ) -> Result<(u64, Option<SessionScope>, Option<SessionScope>), SessionError> {
        let state = self.lock_state()?;
        let pending = if state.pending_clear {
            state.blocked_scope.clone()
        } else {
            None
        };
        Ok((
            state.generation,
            state.current.as_ref().map(|value| value.scope.clone()),
            pending,
        ))
    }

    /// 读取无凭据的版本号，供页面在异步同步前建立比较条件。
    pub fn generation(&self) -> Result<u64, SessionError> {
        Ok(self.lock_state()?.generation)
    }

    /// 获取原生权威快照；调用方必须继续校验账号和会话归属。
    pub fn snapshot(&self) -> Result<Option<SessionSnapshot>, SessionError> {
        Ok(self.lock_state()?.current.clone())
    }

    /// 仅安全存储中先前经服务器验证的记录可冷启动恢复。
    pub fn restore_verified(&self) -> Result<(), SessionError> {
        let status = || -> Result<bool, SessionError> {
            let state = self.lock_state()?;
            Ok(state.generation != 0 || state.trust.is_some())
        };
        if status()? {
            return Ok(());
        }
        let Some(store) = &self.persistence else {
            return Ok(());
        };
        let _persistence = self.lock_persistence()?;
        if status()? {
            return Ok(());
        }
        let StoredAuth {
            session: mut current,
            trust,
        } = store.restore_auth()?;
        if current
            .as_ref()
            .is_some_and(|snapshot| !self.accepts_backend(&snapshot.scope))
        {
            current = None;
        }
        if let Some(snapshot) = &mut current {
            validate(&snapshot.scope, &snapshot.tokens)?;
            if !snapshot.server_verified || snapshot.credential_revision == 0 {
                return Err(SessionError::Invalid);
            }
            snapshot.generation = 1;
        }
        let trust = trust.filter(|trust| {
            trust.valid()
                && self
                    .allowed_backend
                    .is_none_or(|backend| trust.backend == backend)
                && current
                    .as_ref()
                    .is_none_or(|snapshot| trust.matches_scope(&snapshot.scope))
        });
        let mut state = self.lock_state()?;
        state.generation = u64::from(current.is_some());
        state.durable = current.is_some();
        state.current = current;
        state.trust = trust;
        Ok(())
    }

    pub(crate) fn begin_auth(
        &self,
        recovery: Option<(&str, &str, &str)>,
    ) -> Result<Option<AuthAttempt<'_>>, SessionError> {
        self.restore_verified()?;
        let _persistence = self.lock_persistence()?;
        let mut state = self.lock_state()?;
        if let Some((backend, device_id, version)) = recovery {
            if state.durable
                || state.auth_running
                || state.trust.as_ref().is_none_or(|trust| {
                    trust.backend != backend
                        || trust.device_id != device_id
                        || trust.version != version
                })
            {
                return Ok(None);
            }
            if state.pending_clear {
                drop(state);
                self.clear_persisted()?;
                state = self.lock_state()?;
            }
        }
        state.auth_sequence += 1;
        state.auth_running = true;
        Ok(Some(AuthAttempt {
            owner: self,
            generation: state.generation,
            sequence: state.auth_sequence,
            trust: state.trust.clone(),
            unsaved: state
                .current
                .as_ref()
                .filter(|snapshot| snapshot.server_verified && !state.durable)
                .cloned(),
        }))
    }

    pub(crate) fn trust_version(&self) -> Result<Option<String>, SessionError> {
        self.restore_verified()?;
        Ok(self
            .lock_state()?
            .trust
            .as_ref()
            .map(|trust| trust.version.clone()))
    }

    pub(crate) fn discard_trust(&self, attempt: &AuthAttempt<'_>) -> Result<(), SessionError> {
        let _persistence = self.lock_persistence()?;
        let mut state = self.lock_state()?;
        if state.generation != attempt.generation || state.auth_sequence != attempt.sequence {
            return Err(SessionError::Replaced);
        }
        state.trust = None;
        let current = state.current.clone();
        drop(state);
        if let Some(current) = current {
            self.save_persisted(&current)
        } else {
            self.clear_persisted()
        }
    }

    pub(crate) fn install_auth(
        &self,
        attempt: AuthAttempt<'_>,
        scope: SessionScope,
        tokens: SessionTokens,
        trust: Option<TrustedDevice>,
    ) -> Result<SessionSnapshot, SessionError> {
        if trust
            .as_ref()
            .is_some_and(|trust| !trust.valid() || !trust.matches_scope(&scope))
        {
            return Err(SessionError::Invalid);
        }
        let revision = attempt
            .unsaved
            .as_ref()
            .filter(|snapshot| snapshot.scope == scope)
            .map(|snapshot| snapshot.credential_revision);
        self.synchronize_inner(
            attempt.generation,
            scope,
            tokens,
            true,
            revision,
            Some((attempt.sequence, trust)),
        )
    }

    /// 数据入口仅使用已验证、已安全保存的状态。退出重试仍返回待清理标识。
    pub fn verified_status(
        &self,
    ) -> Result<(u64, Option<SessionSnapshot>, Option<SessionScope>), SessionError> {
        let state = self.lock_state()?;
        let current = state
            .current
            .as_ref()
            .filter(|value| state.durable && value.server_verified)
            .cloned();
        let pending = state
            .pending_clear
            .then(|| state.blocked_scope.clone())
            .flatten();
        Ok((state.generation, current, pending))
    }

    pub fn verified_status_for(
        &self,
        expected: &SessionSnapshot,
    ) -> Result<(u64, Option<SessionSnapshot>, Option<SessionScope>), SessionError> {
        let status = self.verified_status()?;
        if status.1.as_ref().is_some_and(|current| {
            current.generation == expected.generation && current.scope == expected.scope
        }) {
            Ok(status)
        } else {
            Err(SessionError::Replaced)
        }
    }

    /// 同会话返回原生最新令牌，新登录必须匹配调用开始时的账号版本。
    #[cfg(any(target_os = "android", test))]
    pub fn synchronize(
        &self,
        expected_generation: u64,
        scope: SessionScope,
        tokens: SessionTokens,
    ) -> Result<SessionSnapshot, SessionError> {
        self.synchronize_inner(expected_generation, scope, tokens, false, None, None)
    }

    /// 服务端已核实访问令牌。版本比较在锁内完成，迟到验证不可替换更新的凭据。
    pub fn synchronize_verified(
        &self,
        generation: u64,
        scope: SessionScope,
        tokens: SessionTokens,
        expected_revision: Option<u64>,
    ) -> Result<SessionSnapshot, SessionError> {
        self.synchronize_inner(generation, scope, tokens, true, expected_revision, None)
    }

    fn synchronize_inner(
        &self,
        expected_generation: u64,
        scope: SessionScope,
        tokens: SessionTokens,
        server_verified: bool,
        expected_revision: Option<u64>,
        auth: Option<(u64, Option<TrustedDevice>)>,
    ) -> Result<SessionSnapshot, SessionError> {
        validate(&scope, &tokens)?;
        if !self.accepts_backend(&scope) {
            return Err(SessionError::Invalid);
        }
        let _persistence = self.lock_persistence()?;
        let mut state = self.lock_state()?;
        if state.generation != expected_generation
            || auth
                .as_ref()
                .is_some_and(|(sequence, _)| state.auth_sequence != *sequence)
        {
            return Err(SessionError::Replaced);
        }
        let replace_trust = auth.is_some();
        if let Some(current) = state.current.clone() {
            if current.scope == scope {
                if server_verified && expected_revision != Some(current.credential_revision) {
                    return Err(SessionError::Replaced);
                }
                if server_verified {
                    let credentials_changed = current.tokens.refresh_token != tokens.refresh_token
                        || current.tokens.access_token != tokens.access_token;
                    let current = SessionSnapshot {
                        server_verified: true,
                        credential_revision: current.credential_revision
                            + u64::from(credentials_changed),
                        tokens,
                        ..current
                    };
                    if !credentials_changed
                        && !replace_trust
                        && state.durable
                        && state
                            .current
                            .as_ref()
                            .is_some_and(|snapshot| snapshot.server_verified)
                    {
                        return Ok(current);
                    }
                    if let Some((_, trust)) = auth {
                        state.trust = trust;
                    }
                    state.current = Some(current.clone());
                    state.durable = false;
                    drop(state);
                    self.save_persisted(&current)?;
                    self.lock_state()?.durable = true;
                    return Ok(current);
                }
                // 页面可能在后台轮换后仍持有旧localStorage，不能反向覆盖原生。
                if !state.durable {
                    drop(state);
                    self.save_persisted(&current)?;
                    self.lock_state()?.durable = true;
                }
                return Ok(current);
            }
        }
        if state.blocked_scope.as_ref() == Some(&scope) {
            return Err(SessionError::Terminal);
        }
        let restored = if state.generation == 0 && !server_verified {
            drop(state);
            let restored = match &self.persistence {
                Some(store) => store.restore(&scope)?,
                None => None,
            };
            state = self.lock_state()?;
            restored
        } else {
            None
        };
        let (tokens, revision) = restored.unwrap_or((tokens, 1));
        validate(&scope, &tokens)?;
        let previous_scope = state.current.as_ref().map(|value| value.scope.clone());
        let clear_previous = previous_scope
            .as_ref()
            .is_some_and(|previous| previous != &scope);
        self.retire_generation(&mut state)?;
        state.current = None;
        state.durable = false;
        state.blocked_scope = previous_scope;
        if clear_previous
            || state
                .trust
                .as_ref()
                .is_some_and(|trust| !trust.matches_scope(&scope))
        {
            state.trust = None;
            // Retire the previous account before secure-storage work starts.
            state.pending_clear = true;
            drop(state);
            self.clear_persisted()?;
            state = self.lock_state()?;
        }
        let snapshot = SessionSnapshot {
            scope,
            tokens,
            generation: state.generation,
            credential_revision: revision,
            server_verified,
        };
        if let Some((_, trust)) = auth {
            state.trust = trust;
        }
        state.current = Some(snapshot.clone());
        // 恢复出的新对即使重存失败仍是权威，重试不能回退到页面旧refresh。
        drop(state);
        self.save_persisted(&snapshot)?;
        let mut state = self.lock_state()?;
        state.durable = true;
        state.blocked_scope = None;
        state.pending_clear = false;
        Ok(snapshot)
    }

    /// 先失效当前版本；旧刷新、流帧和排队通知均无法再匹配。
    pub fn invalidate(&self, expected: &SessionSnapshot) -> Result<(), SessionError> {
        let _persistence = self.lock_persistence()?;
        let state = self.lock_state()?;
        if !matches(&state, expected) {
            return Err(SessionError::Replaced);
        }
        self.invalidate_locked(state, expected)
    }

    /// 服务端核验旧凭据时，不能顺带清掉已完成轮换的凭据。
    pub fn invalidate_revision(&self, expected: &SessionSnapshot) -> Result<(), SessionError> {
        let _persistence = self.lock_persistence()?;
        let state = self.lock_state()?;
        if !matches(&state, expected)
            || !state
                .current
                .as_ref()
                .is_some_and(|current| current.credential_revision == expected.credential_revision)
        {
            return Err(SessionError::Replaced);
        }
        self.invalidate_locked(state, expected)
    }

    fn invalidate_locked(
        &self,
        mut state: MutexGuard<'_, SessionState>,
        expected: &SessionSnapshot,
    ) -> Result<(), SessionError> {
        self.retire_generation(&mut state)?;
        state.blocked_scope = Some(expected.scope.clone());
        state.current = None;
        state.trust = None;
        state.durable = false;
        state.pending_clear = true;
        drop(state);
        self.clear_persisted()
    }

    /// 清理失败后的显式退出重试仍需匹配旧身份版本，禁止删除新账号密文。
    pub fn retry_invalidation(
        &self,
        generation: u64,
        backend: &str,
        session_id: &str,
    ) -> Result<(), SessionError> {
        let _persistence = self.lock_persistence()?;
        let mut state = self.lock_state()?;
        if state.generation != generation
            || state.current.is_some()
            || !state
                .blocked_scope
                .as_ref()
                .is_some_and(|scope| scope.backend == backend && scope.session_id == session_id)
        {
            return Err(SessionError::Replaced);
        }
        if state.pending_clear || state.trust.is_some() {
            state.trust = None;
            drop(state);
            self.clear_persisted()?;
        }
        Ok(())
    }

    /// 实际提交前再核账号版本；令牌轮换不改变同一登录会话的身份版本。
    pub fn is_current(&self, expected: &SessionSnapshot) -> bool {
        self.lock_state()
            .map(|state| state.durable && matches(&state, expected))
            .unwrap_or(false)
    }

    /// 将最终提交与账号切换串行化；闭包内不得再次访问本会话锁。
    pub fn while_current<T>(
        &self,
        expected: &SessionSnapshot,
        action: impl FnOnce() -> T,
    ) -> Result<T, SessionError> {
        let state = self.lock_state()?;
        if !matches(&state, expected) {
            return Err(SessionError::Replaced);
        }
        if !state.durable {
            return Err(SessionError::Transient);
        }
        ACTIVE_COMMITS.with(|active| active.borrow_mut().push(std::ptr::from_ref(self)));
        let commit = CommitGuard;
        let result = action();
        drop(commit);
        drop(state);
        Ok(result)
    }

    /// 所有原生和页面续期经过此互斥入口，网络期间不持账号状态锁。
    pub fn refresh(
        &self,
        expected: &SessionSnapshot,
        request: impl FnOnce(&SessionSnapshot) -> Result<SessionTokens, SessionError>,
    ) -> Result<SessionSnapshot, SessionError> {
        self.check_reentry()?;
        let _flight = self
            .refresh_flight
            .lock()
            .map_err(|_| SessionError::Transient)?;
        let before = {
            let _persistence = self.lock_persistence()?;
            let state = self.lock_state()?;
            if !matches(&state, expected) {
                return Err(SessionError::Replaced);
            }
            let before = state.current.clone().ok_or(SessionError::Replaced)?;
            drop(state);
            self.save_persisted(&before)?;
            self.lock_state()?.durable = true;
            before
        };
        if before.tokens.refresh_token != expected.tokens.refresh_token {
            return Ok(before);
        }
        let response = request(&before);
        let _persistence = self.lock_persistence()?;
        let mut state = self.lock_state()?;
        if !matches(&state, &before)
            || !state
                .current
                .as_ref()
                .is_some_and(|current| current.credential_revision == before.credential_revision)
        {
            return Err(SessionError::Replaced);
        }
        let tokens = match response {
            Ok(tokens) => tokens,
            Err(SessionError::Terminal) => {
                self.retire_generation(&mut state)?;
                state.blocked_scope = Some(before.scope);
                state.current = None;
                state.durable = false;
                state.pending_clear = true;
                drop(state);
                let _ = self.clear_persisted();
                return Err(SessionError::Terminal);
            }
            Err(error) => return Err(error),
        };
        validate(&before.scope, &tokens)?;
        let updated = SessionSnapshot {
            tokens,
            credential_revision: before.credential_revision + 1,
            ..before
        };
        state.current = Some(updated.clone());
        state.durable = false;
        // 即便磁盘临时失败也保留内存新对；下次采用旧refresh时只重存，不再次轮换。
        drop(state);
        self.save_persisted(&updated)?;
        self.lock_state()?.durable = true;
        Ok(updated)
    }
}

/// 在已持状态锁时检查scope和generation，不比较会正常轮换的令牌版本。
fn matches(state: &SessionState, expected: &SessionSnapshot) -> bool {
    state.generation == expected.generation
        && state
            .current
            .as_ref()
            .is_some_and(|current| current.scope == expected.scope)
}

/// 约束内存输入规模和会话绑定；JWT账号声明与HTTPS校验由IPC入口执行。
fn validate(scope: &SessionScope, tokens: &SessionTokens) -> Result<(), SessionError> {
    if scope.backend.is_empty()
        || scope.backend.len() > 2048
        || scope.account_id.is_empty()
        || scope.account_id.len() > 256
        || scope.session_id.is_empty()
        || scope.session_id.len() > 128
        || tokens.session_id != scope.session_id
        || tokens.access_token.is_empty()
        || tokens.access_token.len() > 16384
        || tokens.refresh_token.is_empty()
        || tokens.refresh_token.len() > 16384
    {
        return Err(SessionError::Invalid);
    }
    Ok(())
}

#[cfg(test)]
#[path = "native_session_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "native_session_persistence_tests.rs"]
mod persistence_tests;

#[cfg(test)]
#[path = "native_session_verified_tests.rs"]
mod verified_tests;
