use crate::native_session::SessionError;
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305},
    rand::{SecureRandom, SystemRandom},
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

const FORMAT: &[u8; 4] = b"T2C1";
const KEY_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
const MAX_SECRET: usize = 65_000;
const MAX_RECORD: usize = FORMAT.len() + NONCE_BYTES + MAX_SECRET + 16;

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
            CredentialError::Storage(error) => {
                let _ = error.kind();
                Self::Transient
            }
            CredentialError::Unreadable => Self::Invalid,
        }
    }
}

pub struct CredentialFiles {
    root: PathBuf,
    purpose: &'static str,
}

impl CredentialFiles {
    pub(crate) fn new(app_data: &Path, purpose: &'static str) -> Self {
        Self {
            root: app_data.join("private-credentials"),
            purpose,
        }
    }

    fn lock(&self) -> io::Result<(PathBuf, File)> {
        let app_data = self.root.parent().expect("application data directory");
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(app_data)?;
        verify_directory(app_data, 0o022)?;
        create_private_directory(&self.root)?;
        let directory = self.root.join(self.purpose);
        create_private_directory(&directory)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(directory.join("lock"))?;
        verify_file(&lock)?;
        lock.lock()?;
        Ok((directory, lock))
    }

    fn record_path(directory: &Path, entry: &str) -> PathBuf {
        directory.join(format!("{:x}.sealed", Sha256::digest(entry.as_bytes())))
    }

    fn associated_data(&self, entry: &str) -> Vec<u8> {
        [
            FORMAT.as_slice(),
            self.purpose.as_bytes(),
            b"\0",
            entry.as_bytes(),
        ]
        .concat()
    }

    pub fn read(&self, entry: &str) -> Result<Option<Vec<u8>>, CredentialError> {
        let (directory, _lock) = self.lock()?;
        let Some(record) = read_private(&Self::record_path(&directory, entry), MAX_RECORD)? else {
            return Ok(None);
        };
        if record.len() < FORMAT.len() + NONCE_BYTES + 16 || !record.starts_with(FORMAT) {
            return Err(CredentialError::Unreadable);
        }
        let nonce_start = FORMAT.len();
        let payload_start = nonce_start + NONCE_BYTES;
        let nonce = Nonce::try_assume_unique_for_key(&record[nonce_start..payload_start])
            .map_err(|_| CredentialError::Unreadable)?;
        let key = read_master(&directory)?.ok_or(CredentialError::Unreadable)?;
        let mut payload = record[payload_start..].to_vec();
        let plaintext = key
            .open_in_place(nonce, Aad::from(self.associated_data(entry)), &mut payload)
            .map_err(|_| CredentialError::Unreadable)?;
        let size = plaintext.len();
        payload.truncate(size);
        Ok(Some(payload))
    }

    pub fn write(&self, entry: &str, secret: &[u8]) -> Result<(), CredentialError> {
        if secret.len() > MAX_SECRET {
            return Err(CredentialError::Unreadable);
        }
        let (directory, _lock) = self.lock()?;
        let path = Self::record_path(&directory, entry);
        let rng = SystemRandom::new();
        let mut nonce = [0; NONCE_BYTES];
        let mut payload = secret.to_vec();
        rng.fill(&mut nonce)
            .map_err(|_| io::Error::other("credential random generation failed"))?;
        let master = match read_master(&directory) {
            Ok(Some(key)) => key,
            Ok(None) | Err(CredentialError::Unreadable) => {
                let mut key = [0; KEY_BYTES];
                rng.fill(&mut key)
                    .map_err(|_| io::Error::other("credential random generation failed"))?;
                write_private(&directory, &directory.join("master-key"), &key)?;
                master_key(&key)?
            }
            Err(error) => return Err(error),
        };
        master
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(self.associated_data(entry)),
                &mut payload,
            )
            .map_err(|_| CredentialError::Unreadable)?;
        write_private(
            &directory,
            &path,
            &[FORMAT.as_slice(), &nonce, &payload].concat(),
        )?;
        Ok(())
    }

    pub fn delete(&self, entry: &str) -> Result<(), CredentialError> {
        let (directory, _lock) = self.lock()?;
        match fs::remove_file(Self::record_path(&directory, entry)) {
            Ok(()) => Ok(File::open(directory)?.sync_all()?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

fn verify_directory(path: &Path, forbidden: u32) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & forbidden != 0
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "unsafe credential directory",
        ));
    }
    Ok(())
}

fn create_private_directory(path: &Path) -> io::Result<()> {
    match DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    verify_directory(path, 0o077)
}

fn verify_file(file: &File) -> io::Result<()> {
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.nlink() != 1
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o177 != 0
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "unsafe credential file",
        ));
    }
    Ok(())
}

fn read_private(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, CredentialError> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    verify_file(&file)?;
    let mut data = Vec::new();
    file.take((limit + 1) as u64).read_to_end(&mut data)?;
    if data.len() > limit {
        return Err(CredentialError::Unreadable);
    }
    Ok(Some(data))
}

fn write_private(directory: &Path, path: &Path, data: &[u8]) -> io::Result<()> {
    let mut pending = tempfile::NamedTempFile::new_in(directory)?;
    pending.write_all(data)?;
    pending.as_file().sync_all()?;
    pending.persist(path).map_err(|error| error.error)?;
    File::open(directory)?.sync_all()
}

fn master_key(bytes: &[u8]) -> Result<LessSafeKey, CredentialError> {
    UnboundKey::new(&CHACHA20_POLY1305, bytes)
        .map(LessSafeKey::new)
        .map_err(|_| CredentialError::Unreadable)
}

fn read_master(directory: &Path) -> Result<Option<LessSafeKey>, CredentialError> {
    read_private(&directory.join("master-key"), KEY_BYTES)?
        .map(|bytes| master_key(&bytes))
        .transpose()
}

#[cfg(test)]
mod tests {
    use crate::desktop_credentials::PersonalCredentials;
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn concurrent_first_writes_share_one_master_and_files_are_private() {
        let app_data = tempfile::tempdir().unwrap();
        let store = CredentialFiles::new(app_data.path(), "personal");
        std::thread::scope(|scope| {
            for index in 0..8 {
                let store = &store;
                scope.spawn(move || {
                    let entry = format!("account-{index}-model");
                    store.write(&entry, entry.as_bytes()).unwrap();
                });
            }
        });
        let reopened = CredentialFiles::new(app_data.path(), "personal");
        let private = app_data.path().join("private-credentials");
        let directory = private.join("personal");
        for path in [&private, &directory] {
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        for path in fs::read_dir(&directory).unwrap() {
            let path = path.unwrap().path();
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            let bytes = fs::read(&path).unwrap();
            assert!(!bytes.windows(8).any(|part| part == b"account-"));
        }
        for index in 0..8 {
            let entry = format!("account-{index}-model");
            assert_eq!(
                reopened.read(&entry).unwrap().as_deref(),
                Some(entry.as_bytes())
            );
        }
    }

    #[test]
    fn unauthenticated_ciphertext_is_isolated_and_can_be_replaced() {
        let app_data = tempfile::tempdir().unwrap();
        let credentials = PersonalCredentials::new(app_data.path());
        let session = CredentialFiles::new(app_data.path(), "session");
        session.write("current", b"synthetic session").unwrap();
        credentials.put("account-a", "synthetic key a").unwrap();
        credentials.put("account-b", "synthetic key b").unwrap();
        let directory = app_data.path().join("private-credentials/personal");
        let a = CredentialFiles::record_path(&directory, "account-a");
        let b = CredentialFiles::record_path(&directory, "account-b");
        fs::copy(&a, &b).unwrap();
        assert!(!credentials.has("account-b").unwrap());
        assert!(credentials.has("account-a").unwrap());
        credentials
            .put("account-b", "synthetic replacement")
            .unwrap();
        assert_eq!(
            credentials.read("account-b").unwrap().as_deref(),
            Some("synthetic replacement")
        );
        fs::remove_file(directory.join("master-key")).unwrap();
        assert!(!credentials.has("account-a").unwrap());
        assert!(!credentials.has("account-b").unwrap());
        credentials.put("account-b", "synthetic reset").unwrap();
        assert_eq!(
            credentials.read("account-b").unwrap().as_deref(),
            Some("synthetic reset")
        );
        credentials.delete("account-b").unwrap();
        assert!(!credentials.has("account-b").unwrap());
        assert_eq!(
            session.read("current").unwrap().as_deref(),
            Some(b"synthetic session".as_slice())
        );
    }

    #[test]
    fn private_files_refuse_links_and_fail_without_overwriting_existing_entries() {
        let app_data = tempfile::tempdir().unwrap();
        let store = CredentialFiles::new(app_data.path(), "personal");
        store.write("kept", b"unchanged").unwrap();
        let (directory, lock) = store.lock().unwrap();
        drop(lock);
        let kept = CredentialFiles::record_path(&directory, "kept");
        let linked = CredentialFiles::record_path(&directory, "linked");
        symlink(&kept, &linked).unwrap();
        assert!(matches!(
            store.read("linked"),
            Err(CredentialError::Storage(_))
        ));
        let obstructed = CredentialFiles::record_path(&directory, "unwritable");
        fs::create_dir(&obstructed).unwrap();
        assert!(store.write("unwritable", b"aborted").is_err());
        assert_eq!(
            store.read("kept").unwrap().as_deref(),
            Some(b"unchanged".as_slice())
        );
    }
}
