use crate::native_session::SessionError;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    ptr,
};
use t2_core::windows_private;
use windows_sys::Win32::{
    Foundation::{LocalFree, ERROR_INVALID_DATA, ERROR_INVALID_PARAMETER, NTE_BAD_DATA},
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

const MAX_SECRET: usize = 65_000;
const MAX_RECORD: usize = 128 * 1024;
const RECORD_VERSION: &[u8] = b"T2-DPAPI-v2\0";
const DIGEST_SIZE: usize = 32;

#[derive(Debug)]
pub enum CredentialError {
    Storage(io::Error),
    Unreadable,
}

impl From<io::Error> for CredentialError {
    fn from(error: io::Error) -> Self {
        Self::Storage(error)
    }
}

impl From<CredentialError> for SessionError {
    fn from(error: CredentialError) -> Self {
        match error {
            CredentialError::Storage(_) => Self::Transient,
            CredentialError::Unreadable => Self::Invalid,
        }
    }
}

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr().cast_mut(),
    }
}

fn dpapi(data: &[u8], entropy: &[u8], protect: bool) -> io::Result<Vec<u8>> {
    let input = blob(data);
    let binding = blob(entropy);
    let mut output = CRYPT_INTEGER_BLOB::default();
    // DPAPI owns its output buffer. Input slices live through the synchronous call.
    let ok = unsafe {
        if protect {
            CryptProtectData(
                &input, ptr::null(), &binding, ptr::null(), ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN, &mut output,
            )
        } else {
            CryptUnprotectData(
                &input, ptr::null_mut(), &binding, ptr::null(), ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN, &mut output,
            )
        }
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    let bytes = if output.cbData == 0 {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec()
    };
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(bytes)
}

fn unprotect_error(error: io::Error) -> CredentialError {
    let code = error.raw_os_error();
    if code == Some(ERROR_INVALID_DATA as i32)
        || code == Some(ERROR_INVALID_PARAMETER as i32)
        || code == Some(NTE_BAD_DATA)
    {
        CredentialError::Unreadable
    } else {
        // Master-key and profile failures, including NTE_BAD_KEY_STATE, can
        // recover after Windows unlocks access to the original key.
        CredentialError::Storage(error)
    }
}

fn checksum(binding: &[u8], bytes: &[u8]) -> [u8; DIGEST_SIZE] {
    let mut hash = Sha256::new();
    hash.update(binding);
    hash.update(bytes);
    hash.finalize().into()
}

pub struct CredentialFiles {
    root: PathBuf,
    purpose: &'static str,
}

impl CredentialFiles {
    pub(crate) fn new(app_data: &Path, purpose: &'static str) -> Self {
        Self {
            root: app_data.to_owned(),
            purpose,
        }
    }

    fn lock(&self) -> io::Result<(PathBuf, File)> {
        let credentials = windows_private::prepare_root(&self.root)?.join("private-credentials");
        let directory = credentials.join(self.purpose);
        for path in [&credentials, &directory] {
            windows_private::private_directory(path)?;
        }
        let lock = windows_private::open_file(
            &directory.join("lock"),
            OpenOptions::new().read(true).write(true).create(true).truncate(false),
        )?;
        lock.lock()?;
        Ok((directory, lock))
    }

    fn path(directory: &Path, entry: &str) -> PathBuf {
        directory.join(format!("{:x}.sealed", Sha256::digest(entry.as_bytes())))
    }

    fn binding(&self, entry: &str) -> Vec<u8> {
        [RECORD_VERSION, self.purpose.as_bytes(), b"\0", entry.as_bytes()].concat()
    }

    pub(crate) fn read(&self, entry: &str) -> Result<Option<Vec<u8>>, CredentialError> {
        self.read_with(entry, |data, binding| dpapi(data, binding, false))
    }

    fn read_with(
        &self,
        entry: &str,
        unprotect: impl FnOnce(&[u8], &[u8]) -> io::Result<Vec<u8>>,
    ) -> Result<Option<Vec<u8>>, CredentialError> {
        let (dir, _lock) = self.lock()?;
        let file = match windows_private::open_file(
            &Self::path(&dir, entry),
            OpenOptions::new().read(true),
        ) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let mut record = Vec::new();
        file.take(MAX_RECORD as u64 + 1).read_to_end(&mut record)?;
        let (digest, sealed) = record
            .strip_prefix(RECORD_VERSION)
            .and_then(|body| body.split_at_checked(DIGEST_SIZE))
            .filter(|(_, sealed)| !sealed.is_empty() && record.len() <= MAX_RECORD)
            .ok_or(CredentialError::Unreadable)?;
        let binding = self.binding(entry);
        if digest != checksum(&binding, sealed) {
            return Err(CredentialError::Unreadable);
        }
        let plaintext = unprotect(sealed, &binding).map_err(unprotect_error)?;
        let (digest, secret) = plaintext
            .split_at_checked(DIGEST_SIZE)
            .filter(|(_, secret)| secret.len() <= MAX_SECRET)
            .ok_or(CredentialError::Unreadable)?;
        if digest != checksum(&binding, secret) {
            return Err(CredentialError::Unreadable);
        }
        Ok(Some(secret.to_vec()))
    }

    pub(crate) fn write(&self, entry: &str, data: &[u8]) -> Result<(), CredentialError> {
        if data.len() > MAX_SECRET {
            return Err(CredentialError::Unreadable);
        }
        let (dir, _lock) = self.lock()?;
        let destination = Self::path(&dir, entry);
        match windows_private::check_file(&destination) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let binding = self.binding(entry);
        let plaintext = [checksum(&binding, data).as_slice(), data].concat();
        let sealed = dpapi(&plaintext, &binding, true)?;
        let mut pending = tempfile::NamedTempFile::new_in(&dir)?;
        windows_private::check_file(pending.path())?;
        pending.write_all(RECORD_VERSION)?;
        pending.write_all(&checksum(&binding, &sealed))?;
        pending.write_all(&sealed)?;
        pending.as_file().sync_all()?;
        pending.persist(destination).map_err(|error| error.error)?;
        Ok(())
    }

    pub(crate) fn delete(&self, entry: &str) -> Result<(), CredentialError> {
        let (dir, _lock) = self.lock()?;
        let path = Self::path(&dir, entry);
        match windows_private::check_file(&path).and_then(|()| fs::remove_file(path)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Foundation::{ERROR_NO_SUCH_LOGON_SESSION, NTE_BAD_KEY_STATE};

    #[test]
    fn persisted_records_are_bound_to_purpose_and_entry() {
        let dir = tempfile::tempdir().unwrap();
        let store = CredentialFiles::new(dir.path(), "personal");
        store.write("a", b"sample private credential").unwrap();
        let reopened = CredentialFiles::new(dir.path(), "personal");
        assert_eq!(reopened.read("a").unwrap().unwrap(), b"sample private credential");
        let records = dir.path().join("private-credentials/personal");
        let a = CredentialFiles::path(&records, "a");
        let original = fs::read(&a).unwrap();
        assert!(!original.windows(7).any(|value| value == b"private"));
        fs::write(CredentialFiles::path(&records, "b"), &original).unwrap();
        assert!(matches!(reopened.read("b"), Err(CredentialError::Unreadable)));

        let session = CredentialFiles::new(dir.path(), "session");
        session.write("a", b"old").unwrap();
        fs::write(
            CredentialFiles::path(&dir.path().join("private-credentials/session"), "a"),
            &original,
        )
        .unwrap();
        assert!(matches!(session.read("a"), Err(CredentialError::Unreadable)));
        reopened.write("a", b"replacement").unwrap();
        assert_eq!(store.read("a").unwrap().unwrap(), b"replacement");
        reopened.delete("a").unwrap();
        reopened.delete("a").unwrap();
        assert!(store.read("a").unwrap().is_none());
    }

    #[test]
    fn recovering_dpapi_key_failures_leave_the_record_intact() {
        let dir = tempfile::tempdir().unwrap();
        let store = CredentialFiles::new(dir.path(), "session");
        store.write("backend", b"original credential").unwrap();
        let record = CredentialFiles::path(&dir.path().join("private-credentials/session"), "backend");
        let original = fs::read(&record).unwrap();
        for code in [NTE_BAD_KEY_STATE, ERROR_NO_SUCH_LOGON_SESSION as i32] {
            let error = store
                .read_with("backend", |_, _| Err(io::Error::from_raw_os_error(code)))
                .unwrap_err();
            assert_eq!(SessionError::from(error), SessionError::Transient);
            assert_eq!(fs::read(&record).unwrap(), original);
        }
        assert_eq!(store.read("backend").unwrap().unwrap(), b"original credential");
        for code in [ERROR_INVALID_DATA as i32, ERROR_INVALID_PARAMETER as i32, NTE_BAD_DATA] {
            assert!(matches!(
                store.read_with("backend", |_, _| Err(io::Error::from_raw_os_error(code))),
                Err(CredentialError::Unreadable)
            ));
        }
        assert!(matches!(
            store.read_with("backend", |_, _| Ok(vec![0; DIGEST_SIZE + 1])),
            Err(CredentialError::Unreadable)
        ));

        let mut corrupt = original;
        *corrupt.last_mut().unwrap() ^= 1;
        fs::write(&record, &corrupt).unwrap();
        assert!(matches!(
            store.read_with("backend", |_, _| panic!("reject corruption before DPAPI")),
            Err(CredentialError::Unreadable)
        ));
        assert_eq!(fs::read(&record).unwrap(), corrupt);
        store.write("backend", b"new credential").unwrap();
        assert_eq!(store.read("backend").unwrap().unwrap(), b"new credential");
    }
}
