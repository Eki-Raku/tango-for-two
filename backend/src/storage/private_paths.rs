use std::{
    fs::{File, OpenOptions},
    path::{Path, PathBuf},
};

#[cfg(unix)]
use std::{fs::{self, DirBuilder}, path::Component};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

use crate::{DomainResult, T2Error};

use super::AccountScope;

const PATH_ERROR: T2Error = T2Error::LocalStorage("invalid private storage path");

pub(super) struct PrivatePaths {
    pub directory: PathBuf,
    pub database: PathBuf,
}

impl PrivatePaths {
    #[cfg(unix)]
    pub fn resolve(app_data_dir: &Path, scope: &AccountScope) -> DomainResult<Self> {
        if !app_data_dir.is_absolute()
            || app_data_dir.parent().is_none()
            || app_data_dir
                .components()
                .any(|part| part == Component::ParentDir)
        {
            return Err(PATH_ERROR);
        }

        // The app data root comes from the native runtime. Only the two
        // descendants owned by the local store receive private permissions.
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(app_data_dir)
            .map_err(|_| PATH_ERROR)?;
        let root_metadata = fs::symlink_metadata(app_data_dir).map_err(|_| PATH_ERROR)?;
        if !root_metadata.is_dir() {
            return Err(PATH_ERROR);
        }

        let root = app_data_dir.canonicalize().map_err(|_| PATH_ERROR)?;
        let accounts = root.join("accounts");
        private_directory(&accounts, root_metadata.uid())?;
        let directory = accounts.join(scope.key());
        private_directory(&directory, root_metadata.uid())?;
        if directory.canonicalize().map_err(|_| PATH_ERROR)? != directory {
            return Err(PATH_ERROR);
        }

        let paths = Self {
            database: directory.join("game.sqlite3"),
            directory,
        };
        paths.check_files()?;
        Ok(paths)
    }

    #[cfg(windows)]
    pub fn resolve(app_data_dir: &Path, scope: &AccountScope) -> DomainResult<Self> {
        let root = crate::windows_private::prepare_root(app_data_dir).map_err(|_| PATH_ERROR)?;
        let accounts = root.join("accounts");
        let directory = accounts.join(scope.key());
        for path in [&accounts, &directory] {
            crate::windows_private::private_directory(path).map_err(|_| PATH_ERROR)?;
        }
        let paths = Self {
            database: directory.join("game.sqlite3"),
            directory,
        };
        paths.check_files()?;
        Ok(paths)
    }

    #[cfg(not(any(unix, windows)))]
    pub fn resolve(_: &Path, _: &AccountScope) -> DomainResult<Self> {
        Err(T2Error::LocalStorage("private storage is unavailable on this platform"))
    }

    pub fn create_database_if_missing(&self) -> DomainResult<()> {
        match create_private_file(&self.database) {
            Ok(()) => Ok(()),
            Err(_) if self.database.exists() => self.check_files(),
            Err(error) => Err(error),
        }
    }

    #[cfg(unix)]
    pub fn check_files(&self) -> DomainResult<()> {
        let uid = fs::symlink_metadata(&self.directory)
            .map_err(|_| PATH_ERROR)?
            .uid();
        for name in [
            "game.sqlite3",
            "game.sqlite3-wal",
            "game.sqlite3-shm",
            "game.sqlite3-journal",
        ] {
            match fs::symlink_metadata(self.directory.join(name)) {
                Ok(value)
                    if value.is_file()
                        && value.nlink() == 1
                        && value.uid() == uid
                        && value.mode() & 0o7777 == 0o600 => {}
                Ok(_) => return Err(PATH_ERROR),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(PATH_ERROR),
            }
        }
        Ok(())
    }

    #[cfg(windows)]
    pub fn check_files(&self) -> DomainResult<()> {
        for name in [
            "game.sqlite3",
            "game.sqlite3-wal",
            "game.sqlite3-shm",
            "game.sqlite3-journal",
        ] {
            match crate::windows_private::check_file(&self.directory.join(name)) {
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(PATH_ERROR),
            }
        }
        Ok(())
    }

    #[cfg(not(any(unix, windows)))]
    pub fn check_files(&self) -> DomainResult<()> {
        Err(PATH_ERROR)
    }
}

#[cfg(unix)]
fn private_directory(path: &Path, uid: u32) -> DomainResult<()> {
    let created = match DirBuilder::new().mode(0o700).create(path) {
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(_) => return Err(PATH_ERROR),
    };
    let expected = fs::symlink_metadata(path).map_err(|_| PATH_ERROR)?;
    if !expected.is_dir()
        || expected.uid() != uid
        || (!created && expected.mode() & 0o7777 != 0o700)
    {
        return Err(PATH_ERROR);
    }
    let directory = File::open(path).map_err(|_| PATH_ERROR)?;
    let actual = directory.metadata().map_err(|_| PATH_ERROR)?;
    if !actual.is_dir() || expected.ino() != actual.ino() || expected.dev() != actual.dev() {
        return Err(PATH_ERROR);
    }
    if created && actual.mode() & 0o7777 != 0o700 {
        directory
            .set_permissions(fs::Permissions::from_mode(0o700))
            .map_err(|_| PATH_ERROR)?;
    }
    Ok(())
}

#[cfg(unix)]
pub(super) fn create_private_file(path: &Path) -> DomainResult<()> {
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|_| PATH_ERROR)?;
    file.set_permissions(fs::Permissions::from_mode(0o600))
        .map_err(|_| PATH_ERROR)
}

#[cfg(not(any(unix, windows)))]
pub(super) fn create_private_file(_: &Path) -> DomainResult<()> {
    Err(PATH_ERROR)
}

#[cfg(unix)]
pub(super) fn open_private_lock(directory: &Path, name: &str) -> DomainResult<File> {
    let path = directory.join(name);
    if !path.exists() {
        let _ = create_private_file(&path);
    }
    let expected = fs::symlink_metadata(&path).map_err(|_| PATH_ERROR)?;
    let uid = fs::symlink_metadata(directory)
        .map_err(|_| PATH_ERROR)?
        .uid();
    if !expected.is_file()
        || expected.nlink() != 1
        || expected.mode() & 0o7777 != 0o600
        || expected.uid() != uid
    {
        return Err(PATH_ERROR);
    }
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&path)
        .map_err(|_| PATH_ERROR)?;
    let actual = file.metadata().map_err(|_| PATH_ERROR)?;
    if actual.ino() != expected.ino() || actual.dev() != expected.dev() {
        return Err(PATH_ERROR);
    }
    Ok(file)
}

#[cfg(not(any(unix, windows)))]
pub(super) fn open_private_lock(_: &Path, _: &str) -> DomainResult<File> {
    Err(PATH_ERROR)
}


#[cfg(windows)]
pub(super) fn create_private_file(path: &Path) -> DomainResult<()> {
    crate::windows_private::open_file(path, OpenOptions::new().write(true).create_new(true))
        .map(|_| ()).map_err(|_| PATH_ERROR)
}

#[cfg(windows)]
pub(super) fn open_private_lock(directory: &Path, name: &str) -> DomainResult<File> {
    crate::windows_private::open_file(&directory.join(name),
        OpenOptions::new().read(true).write(true).create(true).truncate(false))
        .map_err(|_| PATH_ERROR)
}
