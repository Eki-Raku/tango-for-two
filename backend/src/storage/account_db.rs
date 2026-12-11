use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex, OnceLock, RwLock, Weak,
    },
    time::Duration,
};

use rusqlite::{
    config::DbConfig,
    hooks::{Action, AuthAction, AuthContext, Authorization},
    Connection, OpenFlags, Transaction, TransactionBehavior,
};

use crate::{DomainResult, T2Error};

use super::{
    private_paths::PrivatePaths, register_cjk_unigram_function, schema::initialize_schema,
    AccountGate, AccountScope, SessionStamp,
};

const DATABASE_ERROR: T2Error = T2Error::LocalStorage("could not open local database");
const READER_COUNT: usize = 2;

fn account_operations(directory: &Path) -> DomainResult<Arc<RwLock<()>>> {
    type OperationLocks = HashMap<PathBuf, Weak<RwLock<()>>>;
    static LOCKS: OnceLock<Mutex<OperationLocks>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| DATABASE_ERROR)?;
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(directory).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(RwLock::new(()));
    locks.insert(directory.to_owned(), Arc::downgrade(&lock));
    Ok(lock)
}

pub(crate) struct ReadObservation {
    reader: usize,
    session_revision: u64,
    data_version: i64,
}

/// One writer and two WAL readers for a physically isolated account database.
/// Closures are trusted repository code using bound parameters and may not
/// attach another database or control transaction boundaries.
pub struct AccountDb {
    pub(super) scope: AccountScope,
    pub(super) directory: PathBuf,
    pub(super) writer: Mutex<Connection>,
    pub(super) operations: Arc<RwLock<()>>,
    readers: [Mutex<AccountReader>; READER_COUNT],
    next_reader: AtomicUsize,
    chat_feed_changed: Arc<AtomicBool>,
}

impl AccountDb {
    pub fn open(app_data_dir: &Path, scope: AccountScope) -> DomainResult<Self> {
        let paths = PrivatePaths::resolve(app_data_dir, &scope)?;
        let operations = account_operations(&paths.directory)?;
        let opening = operations.read().map_err(|_| DATABASE_ERROR)?;
        paths.create_database_if_missing()?;
        let mut writer = connect(&paths.database, false)?;

        let mode: String = writer
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
            .map_err(|_| DATABASE_ERROR)?;
        if mode != "wal" {
            return Err(DATABASE_ERROR);
        }

        initialize_schema(&mut writer)?;
        let chat_feed_changed = Arc::new(AtomicBool::new(false));
        let updated = Arc::clone(&chat_feed_changed);
        writer.update_hook(Some(move |action, database: &str, table: &str, _| {
            if action == Action::SQLITE_INSERT
                && database == "main"
                && matches!(table, "local_chat_event" | "proactive_event")
            {
                updated.store(true, Ordering::Relaxed);
            }
        }))?;
        let readers = [
            Mutex::new(AccountReader::open(&paths.database)?),
            Mutex::new(AccountReader::open(&paths.database)?),
        ];
        paths.check_files()?;
        drop(opening);

        Ok(Self {
            scope,
            directory: paths.directory,
            writer: Mutex::new(writer),
            operations,
            readers,
            next_reader: AtomicUsize::new(0),
            chat_feed_changed,
        })
    }

    pub(crate) fn scope(&self) -> &AccountScope {
        &self.scope
    }

    pub(crate) fn directory(&self) -> &Path {
        &self.directory
    }

    pub(crate) fn lock_personal_secrets(
        &self,
        cleanup: bool,
    ) -> DomainResult<Option<std::fs::File>> {
        let lock =
            super::private_paths::open_private_lock(&self.directory, "personal-secrets.lock")?;
        if try_personal_secret_lock(&lock, cleanup)? {
            Ok(Some(lock))
        } else {
            Ok(None)
        }
    }

    pub fn read<T>(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        f: impl FnOnce(&Connection) -> DomainResult<T>,
    ) -> DomainResult<T> {
        self.read_on(gate, expected, None, |conn, _, _| f(conn))
    }

    pub(crate) fn observe_read<T>(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        f: impl FnOnce(&Connection) -> DomainResult<T>,
    ) -> DomainResult<(T, ReadObservation)> {
        self.read_on(gate, expected, None, |conn, reader, session_revision| {
            let data_version = read_data_version(conn)?;
            let value = f(conn)?;
            Ok((
                value,
                ReadObservation { reader, session_revision, data_version },
            ))
        })
    }

    pub(crate) fn finish_observed_read(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        observation: ReadObservation,
        revalidate: impl FnOnce(&Connection) -> DomainResult<()>,
    ) -> DomainResult<()> {
        self.read_on(gate, expected, Some(observation.reader), |conn, _, revision| {
            if revision != observation.session_revision {
                return Err(T2Error::LocalSessionChanged);
            }
            // SQLite only defines data_version comparisons on the same connection.
            // Recheck the reference whenever another connection committed during I/O.
            if read_data_version(conn)? != observation.data_version {
                revalidate(conn)?;
            }
            Ok(())
        })
    }

    fn read_on<T>(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        reader: Option<usize>,
        f: impl FnOnce(&Connection, usize, u64) -> DomainResult<T>,
    ) -> DomainResult<T> {
        let revision = gate.lock()?.check(&self.scope, expected, false)?;
        let _operation = self.operations.read().map_err(|_| DATABASE_ERROR)?;
        let index = reader
            .unwrap_or_else(|| self.next_reader.fetch_add(1, Ordering::Relaxed) % READER_COUNT);
        let reader = self.readers[index]
            .lock()
            .map_err(|_| T2Error::LocalStorage("local reader unavailable"))?;
        self.recheck(gate, expected, false, revision)?;
        let tx = reader
            .connection
            .unchecked_transaction()
            .map_err(|_| T2Error::LocalStorage("could not begin local read"))?;
        let result = {
            let _scope = RepositoryScope::enter(&reader.restricted);
            f(&tx, index, revision).map_err(|error| redact_operation_failure(error, "read"))
        };
        tx.commit()
            .map_err(|_| T2Error::LocalStorage("could not finish local read"))?;
        self.recheck(gate, expected, false, revision)?;
        result
    }

    pub fn write<T>(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        f: impl FnOnce(&Transaction<'_>) -> DomainResult<T>,
    ) -> DomainResult<T> {
        self.write_with_chat_feed_change(gate, expected, f)
            .map(|(result, _)| result)
    }

    pub fn write_with_chat_feed_change<T>(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        f: impl FnOnce(&Transaction<'_>) -> DomainResult<T>,
    ) -> DomainResult<(T, bool)> {
        self.write_transaction(gate, expected, |tx, restricted| {
            let _scope = RepositoryScope::enter(restricted);
            f(tx).map_err(|error| redact_operation_failure(error, "write"))
        })
    }

    pub(super) fn write_with_savepoint(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        before: impl FnOnce(&Transaction<'_>) -> DomainResult<()>,
        apply: impl FnOnce(&Transaction<'_>) -> DomainResult<()>,
        keep_outer_on_error: impl FnOnce(&T2Error) -> bool,
    ) -> DomainResult<DomainResult<()>> {
        self.write_transaction(gate, expected, |tx, restricted| {
            {
                let _scope = RepositoryScope::enter(restricted);
                before(tx).map_err(|error| redact_operation_failure(error, "write"))?;
            }
            // These statements are controlled here so the callbacks retain their
            // Transaction API and cannot execute transaction control SQL.
            tx.execute_batch("SAVEPOINT domain_apply")
                .map_err(|_| T2Error::LocalStorage("could not begin local savepoint"))?;
            let applied = {
                let _scope = RepositoryScope::enter(restricted);
                apply(tx)
            };
            match applied {
                Ok(()) => {}
                Err(ref error) if keep_outer_on_error(error) => {
                    tx.execute_batch("ROLLBACK TO domain_apply").map_err(|_| {
                        T2Error::LocalStorage("could not roll back local savepoint")
                    })?;
                }
                Err(error) => return Err(redact_operation_failure(error, "write")),
            }
            tx.execute_batch("RELEASE domain_apply")
                .map_err(|_| T2Error::LocalStorage("could not release local savepoint"))?;
            Ok(applied.map_err(|error| redact_operation_failure(error, "write")))
        })
        .map(|(result, _)| result)
    }

    fn write_transaction<T>(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        f: impl FnOnce(&Transaction<'_>, &AtomicBool) -> DomainResult<T>,
    ) -> DomainResult<(T, bool)> {
        let revision = gate.lock()?.check(&self.scope, expected, true)?;
        let _operation = self.operations.read().map_err(|_| DATABASE_ERROR)?;
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| T2Error::LocalStorage("local writer unavailable"))?;
        self.chat_feed_changed.store(false, Ordering::Relaxed);
        self.recheck(gate, expected, true, revision)?;
        let guard = GuardRepositoryWrite::new(&mut writer)
            .map_err(|_| T2Error::LocalStorage("could not guard local write"))?;
        let restricted = Arc::clone(&guard.restricted);
        let transaction = guard
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| T2Error::LocalStorage("could not begin local write"))?;

        self.recheck(gate, expected, true, revision)?;
        let result = f(&transaction, &restricted)?;
        // A switch invalidates work in progress without waiting for its SQL.
        // The final check and COMMIT are atomic with respect to the live gate.
        let state = gate.lock()?;
        if state.check(&self.scope, expected, true)? != revision {
            return Err(T2Error::LocalSessionChanged);
        }
        transaction
            .commit()
            .map_err(|_| T2Error::LocalStorage("could not commit local write"))?;

        Ok((result, self.chat_feed_changed.load(Ordering::Relaxed)))
    }

    pub(super) fn recheck(
        &self,
        gate: &AccountGate,
        expected: &SessionStamp,
        write: bool,
        revision: u64,
    ) -> DomainResult<()> {
        if gate.lock()?.check(&self.scope, expected, write)? != revision {
            return Err(T2Error::LocalSessionChanged);
        }
        Ok(())
    }
}

fn read_data_version(conn: &Connection) -> DomainResult<i64> {
    Ok(conn.prepare_cached("PRAGMA data_version")?.query_row([], |row| row.get(0))?)
}

fn connect(path: &Path, read_only: bool) -> DomainResult<Connection> {
    let mode = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    };
    let connection = Connection::open_with_flags(
        path,
        mode | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DATABASE_ERROR)?;
    connection
        .busy_timeout(Duration::from_millis(5000))
        .map_err(|_| DATABASE_ERROR)?;
    connection
        .execute_batch(
            "PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;",
        )
        .map_err(|_| DATABASE_ERROR)?;
    connection
        .set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(|_| DATABASE_ERROR)?;
    if read_only {
        connection
            .pragma_update(None, "query_only", true)
            .map_err(|_| DATABASE_ERROR)?;
    }
    register_cjk_unigram_function(&connection).map_err(|_| DATABASE_ERROR)?;
    Ok(connection)
}

struct GuardRepositoryWrite<'a> {
    connection: &'a mut Connection,
    restricted: Arc<AtomicBool>,
}

impl<'a> GuardRepositoryWrite<'a> {
    fn new(connection: &'a mut Connection) -> rusqlite::Result<Self> {
        let guard = Self {
            connection,
            restricted: Arc::new(AtomicBool::new(false)),
        };
        let restriction = Arc::clone(&guard.restricted);
        guard
            .connection
            .authorizer(Some(move |context: AuthContext<'_>| {
                if restriction.load(Ordering::Relaxed) {
                    repository_sql(context)
                } else {
                    Authorization::Allow
                }
            }))?;
        // A SQLite statement can roll back the transaction itself. Veto any
        // accidental implicit commit if repository code continues afterwards.
        let restriction = Arc::clone(&guard.restricted);
        guard
            .connection
            .commit_hook(Some(move || restriction.load(Ordering::Relaxed)))?;
        Ok(guard)
    }
}

impl Drop for GuardRepositoryWrite<'_> {
    fn drop(&mut self) {
        let _ = self.connection.commit_hook(None::<fn() -> bool>);
        let _ = self
            .connection
            .authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
    }
}

struct RepositoryScope<'a>(&'a AtomicBool);

impl<'a> RepositoryScope<'a> {
    fn enter(restricted: &'a AtomicBool) -> Self {
        restricted.store(true, Ordering::Relaxed);
        Self(restricted)
    }
}

impl Drop for RepositoryScope<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Relaxed);
    }
}

struct AccountReader {
    connection: Connection,
    restricted: Arc<AtomicBool>,
}

impl AccountReader {
    fn open(path: &Path) -> DomainResult<Self> {
        let mut connection = connect(path, true)?;
        let restricted = Arc::new(AtomicBool::new(false));
        let scope = restricted.clone();
        connection
            .authorizer(Some(move |context: AuthContext<'_>| {
                if scope.load(Ordering::Relaxed) {
                    repository_sql(context)
                } else {
                    Authorization::Allow
                }
            }))
            .map_err(|_| DATABASE_ERROR)?;
        Ok(Self {
            connection,
            restricted,
        })
    }
}

fn repository_sql(context: AuthContext<'_>) -> Authorization {
    match context.action {
        AuthAction::Attach { .. }
        | AuthAction::Detach { .. }
        | AuthAction::Transaction { .. }
        | AuthAction::Savepoint { .. }
        | AuthAction::Pragma {
            pragma_value: Some(_),
            ..
        } => Authorization::Deny,
        _ => Authorization::Allow,
    }
}

#[cfg(not(target_os = "android"))]
fn try_personal_secret_lock(file: &std::fs::File, cleanup: bool) -> DomainResult<bool> {
    let result = if cleanup {
        file.try_lock()
    } else {
        file.try_lock_shared()
    };
    match result {
        Ok(()) => Ok(true),
        Err(std::fs::TryLockError::WouldBlock) => Ok(false),
        Err(std::fs::TryLockError::Error(_)) => Err(DATABASE_ERROR),
    }
}

#[cfg(target_os = "android")]
fn try_personal_secret_lock(file: &std::fs::File, cleanup: bool) -> DomainResult<bool> {
    use std::{io, os::fd::AsRawFd};

    // Rust 1.95 does not implement File::try_lock on Android. The platform's
    // advisory lock is still released when this File is dropped or the process is killed.
    let mode = if cleanup {
        libc::LOCK_EX
    } else {
        libc::LOCK_SH
    };
    loop {
        // SAFETY: the borrowed File owns this descriptor for the entire call.
        if unsafe { libc::flock(file.as_raw_fd(), mode | libc::LOCK_NB) } == 0 {
            return Ok(true);
        }
        match io::Error::last_os_error().kind() {
            io::ErrorKind::Interrupted => continue,
            io::ErrorKind::WouldBlock => return Ok(false),
            _ => return Err(DATABASE_ERROR),
        }
    }
}

fn redact_operation_failure(error: T2Error, operation: &'static str) -> T2Error {
    match error {
        T2Error::InvalidLocalScope
        | T2Error::LocalSessionChanged
        | T2Error::LocalAccountRestricted
        | T2Error::LocalRoleConflict
        | T2Error::LocalPayloadTooLarge
        | T2Error::LocalStorage(_) => error,
        T2Error::Validation(_) => T2Error::Validation("invalid local data".into()),
        T2Error::NotFound(_) => T2Error::NotFound("local data".into()),
        _ => T2Error::LocalStorage(operation),
    }
}
