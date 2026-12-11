#[cfg(target_os = "android")]
use std::sync::Arc;
use std::time::Duration;

use t2_core::{runtime::instance::RuntimeInstance, DomainResult, T2Error};
use tauri::{AppHandle, Manager};

use crate::local_game::RoleIdentity;

use super::{local_workshop, native_session, ChatAccount, ChatWorker, IDLE_WAKE_INTERVAL};

/// Install once from native setup, independently of WebView/chat subscriptions.
/// Skip missed ticks when the app resumes.
pub(crate) fn install_wakeup(app: AppHandle) {
    if !app.state::<ChatWorker>().claim_wakeup() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        #[cfg(target_os = "android")]
        {
            let restore_app = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                native_session(&restore_app).restore_verified()
            })
            .await;
        }
        let mut shutdown = app
            .state::<crate::worker_lifecycle::WorkerLifecycle>()
            .subscribe_shutdown();
        let mut timer = tokio::time::interval(IDLE_WAKE_INTERVAL);
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            if *shutdown.borrow_and_update() {
                break;
            }
            tokio::select! {
                biased;
                changed = shutdown.changed() => {
                    if changed.is_err() || *shutdown.borrow() {
                        break;
                    }
                }
                _ = timer.tick() => {
                    if !runnable(&app) {
                        continue;
                    }
                    let current_app = app.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || wake_current(&current_app)).await;
                }
            }
        }
    });
}

fn runnable(app: &AppHandle) -> bool {
    if !app
        .state::<crate::worker_lifecycle::WorkerLifecycle>()
        .runnable()
    {
        return false;
    }
    #[cfg(target_os = "android")]
    return app
        .state::<Arc<crate::android_realtime::AndroidRealtime>>()
        .runnable();
    #[cfg(not(target_os = "android"))]
    true
}

/// Restore/synchronize callers use current verified identity, never stale IPC data.
pub(crate) fn wake_current(app: &AppHandle) {
    if !runnable(app) {
        return;
    }
    let Ok((_, Some(current), _)) = native_session(app).verified_status() else {
        return;
    };
    let identity = RoleIdentity {
        generation: current.generation,
        backend_scope: current.scope.backend,
        account_id: current.scope.account_id,
        session_id: current.scope.session_id,
    };
    if let Ok(chat) = ChatAccount::open(app, identity) {
        start_worker(app.clone(), chat);
    }
}

pub(super) fn start_worker(app: AppHandle, chat: ChatAccount) {
    if !runnable(&app) {
        return;
    }
    let worker = app.state::<ChatWorker>();
    let Ok(mut running) = worker.running.lock() else {
        return;
    };
    let generation = chat.identity.generation;
    if running.is_some_and(|value| value >= generation) || chat.current().is_err() {
        return;
    }
    *running = Some(generation);
    drop(running);
    tauri::async_runtime::spawn(async move {
        match run_worker(&app, &chat).await {
            Ok(()) => return,
            Err(T2Error::LocalSessionChanged) => {}
            Err(error) => report_worker_failure(&error),
        }
        if let Ok(mut running) = app.state::<ChatWorker>().running.lock() {
            if *running == Some(generation) {
                *running = None;
            }
        }
    });
}

fn report_worker_failure(error: &T2Error) {
    let stage = match error {
        T2Error::LocalStorage("local scheduler lock unavailable") => {
            "local_worker_lock_unavailable"
        }
        T2Error::LocalStorage("local scheduler directory unavailable") => {
            "local_worker_directory_unavailable"
        }
        T2Error::Database(_) => "local_worker_database_failed",
        T2Error::LocalAccountRestricted => "local_worker_account_restricted",
        _ => "local_worker_failed",
    };
    #[cfg(target_os = "android")]
    crate::android_credentials::runtime_stage(stage);
    #[cfg(not(target_os = "android"))]
    eprintln!("T² native worker: {stage}");
}

async fn run_worker(app: &AppHandle, chat: &ChatAccount) -> DomainResult<()> {
    let unavailable = |_| T2Error::LocalStorage("local scheduler lock unavailable");
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|_| T2Error::LocalStorage("local scheduler directory unavailable"))?;
    // Hold the process lock through personal model dispatch and session handover.
    let _instance = loop {
        chat.current()?;
        if !runnable(app) {
            return Err(T2Error::LocalSessionChanged);
        }
        let target = directory.clone();
        if let Some(instance) = chat
            .blocking(move |_| RuntimeInstance::try_acquire(&target).map_err(unavailable))
            .await?
        {
            break instance;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    let mut next_activity_sync = tokio::time::Instant::now();
    let mut shutdown = app
        .state::<crate::worker_lifecycle::WorkerLifecycle>()
        .subscribe_shutdown();
    loop {
        if *shutdown.borrow_and_update() || !runnable(app) {
            return Err(T2Error::LocalSessionChanged);
        }
        chat.current()?;
        if let Err(error) = super::shared_game::poll(chat).await {
            if matches!(
                error,
                T2Error::LocalSessionChanged | T2Error::LocalAccountRestricted
            ) {
                return Err(error);
            }
        }
        if tokio::time::Instant::now() >= next_activity_sync {
            let _ = super::shared_activity::refresh(chat).await;
            let _ = super::shared_activity::reconcile_avatar_receipts(chat).await;
            next_activity_sync = tokio::time::Instant::now() + Duration::from_secs(20);
        }
        while local_workshop::run_next(app, chat).await? {}
        tokio::select! {
            _ = shutdown.changed() => {},
            _ = tokio::time::sleep(Duration::from_secs(3)) => {},
        }
    }
}
