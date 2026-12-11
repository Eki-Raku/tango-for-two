//! Shared runtime primitives for account-scoped background work.

pub mod clock;
pub mod instance;
pub mod lease;
pub mod scheduler;
pub(crate) mod task_epoch;

/// Run borrowed SQLite and OS work without holding a slot on the native Tokio executor.
pub fn blocking_io<T>(operation: impl FnOnce() -> T) -> T {
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(operation)
    } else {
        operation()
    }
}

#[cfg(test)]
mod tests {
    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn blocking_io_leaves_the_only_runtime_worker_available() {
        let (working, started) = tokio::sync::oneshot::channel();
        let (release, received) = std::sync::mpsc::channel();
        let blocking = tokio::spawn(async move {
            super::blocking_io(|| {
                working.send(()).unwrap();
                received
                    .recv_timeout(std::time::Duration::from_secs(2))
                    .unwrap();
            })
        });
        let asynchronous = tokio::spawn(async move {
            started.await.unwrap();
            release.send(()).unwrap();
        });
        blocking.await.unwrap();
        asynchronous.await.unwrap();
    }
}
