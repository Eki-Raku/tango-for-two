use std::{
    fs::{File, OpenOptions},
    io,
    path::Path,
};

/// The OS releases the lock when the runtime process dies.
/// Keep the file in place so all contenders lock the same inode.
pub struct RuntimeInstance {
    _lock: File,
}

impl RuntimeInstance {
    /// Returns `None` when the existing app data directory already has a worker.
    pub fn try_acquire(app_data_dir: &Path) -> io::Result<Option<Self>> {
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lock = options.open(app_data_dir.join("scheduler.lock"))?;
        #[cfg(target_os = "android")]
        let result = {
            use std::os::fd::AsRawFd;
            // The descriptor belongs to lock and remains open while the guard lives.
            if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        };
        #[cfg(not(target_os = "android"))]
        let result = lock.try_lock().map_err(io::Error::from);
        match result {
            Ok(()) => Ok(Some(Self { _lock: lock })),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(None),
            Err(error) => Err(error),
        }
    }
}
