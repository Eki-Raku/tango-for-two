use std::sync::{Mutex, MutexGuard};

use sha2::{Digest, Sha256};
use url::Url;

use crate::{DomainResult, T2Error};

/// Identity of the local storage namespace. Debug output omits identity and origin.
#[derive(Clone, PartialEq, Eq)]
pub struct AccountScope {
    origin: String,
    user_id: String,
}

impl AccountScope {
    /// Use the canonical HTTP(S) origin. Credentials, paths and query strings
    /// must not become part of the local account identity.
    pub fn new(backend_origin: &str, user_id: &str) -> DomainResult<Self> {
        let (_, authority) = backend_origin
            .split_once("://")
            .ok_or(T2Error::InvalidLocalScope)?;
        if authority.trim_end_matches('/').contains('/')
            || authority.ends_with("//")
            || backend_origin.chars().any(char::is_whitespace)
            || backend_origin.chars().any(char::is_control)
        {
            return Err(T2Error::InvalidLocalScope);
        }
        let url = Url::parse(backend_origin).map_err(|_| T2Error::InvalidLocalScope)?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host().is_none()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || backend_origin.contains(['@', '\\'])
            || user_id.is_empty()
            || user_id.trim() != user_id
            || matches!(user_id, "." | "..")
            || user_id.contains(['/', '\\', ':'])
            || user_id.chars().any(char::is_control)
        {
            return Err(T2Error::InvalidLocalScope);
        }
        Ok(Self {
            origin: url.origin().ascii_serialization(),
            user_id: user_id.to_owned(),
        })
    }

    pub fn backend_origin(&self) -> &str {
        &self.origin
    }

    pub fn user_id(&self) -> &str {
        &self.user_id
    }

    pub(super) fn key(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(self.origin.as_bytes());
        hash.update(b":");
        hash.update(self.user_id.as_bytes());
        format!("{:x}", hash.finalize())
    }
}

impl std::fmt::Debug for AccountScope {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        fmt.write_str("AccountScope([redacted])")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionStamp {
    scope: AccountScope,
    session_generation: u64,
}

impl SessionStamp {
    pub fn new(scope: AccountScope, session_generation: u64) -> Self {
        Self {
            scope,
            session_generation,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountStatus {
    Active,
    ReadOnly,
    CoolingOff,
    Deleting,
    Deleted,
    Banned,
}

#[derive(Default)]
pub(super) struct GateState {
    generation: Option<u64>,
    active: Option<(AccountScope, AccountStatus)>,
    revision: u64,
}

/// One gate per native session runtime. Advancing its generation invalidates
/// every outstanding request even if the next sign-in is for the same account.
#[derive(Default)]
pub struct AccountGate {
    state: Mutex<GateState>,
}

impl AccountGate {
    pub fn activate(&self, stamp: SessionStamp, status: AccountStatus) -> DomainResult<()> {
        let mut state = self.lock()?;
        if let Some(generation) = state.generation {
            if stamp.session_generation < generation {
                return Err(T2Error::LocalSessionChanged);
            }
            if stamp.session_generation == generation {
                match &state.active {
                    Some((scope, previous)) if scope == &stamp.scope => {
                        if *previous == status {
                            return Ok(());
                        }
                    }
                    _ => return Err(T2Error::LocalSessionChanged),
                }
            }
        }

        state.revision = next_revision(state.revision)?;
        state.generation = Some(stamp.session_generation);
        state.active = Some((stamp.scope, status));
        Ok(())
    }

    pub fn deactivate(&self, session_generation: u64) -> DomainResult<()> {
        let mut state = self.lock()?;
        if state
            .generation
            .is_some_and(|current| session_generation < current)
        {
            return Err(T2Error::LocalSessionChanged);
        }
        state.revision = next_revision(state.revision)?;
        state.generation = Some(session_generation);
        state.active = None;
        Ok(())
    }

    pub(super) fn lock(&self) -> DomainResult<MutexGuard<'_, GateState>> {
        self.state
            .lock()
            .map_err(|_| T2Error::LocalStorage("session gate unavailable"))
    }
}

fn next_revision(revision: u64) -> DomainResult<u64> {
    revision
        .checked_add(1)
        .ok_or(T2Error::LocalStorage("session revision overflow"))
}

impl GateState {
    pub(super) fn check(
        &self,
        database_scope: &AccountScope,
        expected: &SessionStamp,
        write: bool,
    ) -> DomainResult<u64> {
        let Some((active_scope, status)) = &self.active else {
            return Err(T2Error::LocalSessionChanged);
        };
        if expected.scope != *database_scope
            || active_scope != database_scope
            || self.generation != Some(expected.session_generation)
        {
            return Err(T2Error::LocalSessionChanged);
        }
        if *status == AccountStatus::Active || (!write && *status == AccountStatus::ReadOnly) {
            Ok(self.revision)
        } else {
            Err(T2Error::LocalAccountRestricted)
        }
    }
}
