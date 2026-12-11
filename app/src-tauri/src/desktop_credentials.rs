use crate::{
    native_auth::{decode_stored_auth, encode_stored_auth},
    native_session::{
        SessionError, SessionPersistence, SessionScope, SessionSnapshot, SessionTokens, StoredAuth,
        TrustedDevice,
    },
};
use std::path::Path;
#[cfg(target_os = "macos")]
use crate::macos_credentials::{CredentialFiles, CredentialError};
#[cfg(target_os = "windows")]
use crate::windows_credentials::{CredentialFiles, CredentialError};

pub struct DesktopCredentials {
    files: CredentialFiles,
    #[cfg(target_os = "windows")]
    backend: &'static str,
}

impl DesktopCredentials {
    #[cfg(target_os = "macos")]
    pub fn new(app_data: &Path) -> Self {
        Self {
            files: CredentialFiles::new(app_data, "session"),
        }
    }

    #[cfg(target_os = "windows")]
    pub fn new(app_data: &Path, backend: &'static str) -> Self {
        Self {
            files: CredentialFiles::new(app_data, "session"),
            backend,
        }
    }

    #[cfg(target_os = "macos")]
    fn entry(&self) -> &str {
        "current"
    }

    #[cfg(target_os = "windows")]
    fn entry(&self) -> &str {
        self.backend
    }

    #[cfg(target_os = "windows")]
    fn accepts(&self, session: Option<&SessionSnapshot>, trust: Option<&TrustedDevice>) -> bool {
        session.is_none_or(|session| session.scope.backend == self.backend)
            && trust.is_none_or(|trust| {
                trust.backend == self.backend
                    && session.is_none_or(|session| session.scope.account_id == trust.account_id)
            })
    }
}

impl SessionPersistence for DesktopCredentials {
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
        Ok(self
            .restore_auth()?
            .session
            .filter(|snapshot| &snapshot.scope == scope)
            .map(|snapshot| (snapshot.tokens, snapshot.credential_revision)))
    }

    fn restore_auth(&self) -> Result<StoredAuth, SessionError> {
        match self.files.read(self.entry()) {
            Ok(Some(data)) => match decode_stored_auth(&data) {
                Ok(mut auth) => {
                    #[cfg(target_os = "windows")]
                    if !self.accepts(auth.session.as_ref(), auth.trust.as_ref()) {
                        return Ok(StoredAuth::default());
                    }
                    auth.session = auth.session.filter(|snapshot| snapshot.server_verified);
                    Ok(auth)
                }
                Err(SessionError::Invalid) => Ok(StoredAuth::default()),
                Err(error) => Err(error),
            },
            Ok(None) | Err(CredentialError::Unreadable) => Ok(StoredAuth::default()),
            Err(error) => Err(error.into()),
        }
    }

    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
        self.save_auth(Some(snapshot), None)
    }

    fn save_auth(
        &self,
        session: Option<&SessionSnapshot>,
        trust: Option<&TrustedDevice>,
    ) -> Result<(), SessionError> {
        if session.is_none() && trust.is_none() {
            return self.clear();
        }
        #[cfg(target_os = "windows")]
        if !self.accepts(session, trust) {
            return Err(SessionError::Invalid);
        }
        self.files
            .write(self.entry(), &encode_stored_auth(session, trust)?)?;
        Ok(())
    }

    fn clear(&self) -> Result<(), SessionError> {
        self.files.delete(self.entry())?;
        Ok(())
    }
}

pub struct PersonalCredentials(CredentialFiles);

impl PersonalCredentials {
    pub fn new(app_data: &Path) -> Self {
        Self(CredentialFiles::new(app_data, "personal"))
    }

    pub fn read(&self, entry: &str) -> Result<Option<String>, CredentialError> {
        match self.0.read(entry) {
            Ok(Some(data)) => Ok(String::from_utf8(data).ok()),
            Ok(None) | Err(CredentialError::Unreadable) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn has(&self, entry: &str) -> Result<bool, CredentialError> {
        self.read(entry).map(|key| key.is_some())
    }

    pub fn put(&self, entry: &str, key: &str) -> Result<(), CredentialError> {
        self.0.write(entry, key.as_bytes())
    }

    pub fn delete(&self, entry: &str) -> Result<(), CredentialError> {
        self.0.delete(entry)
    }
}
