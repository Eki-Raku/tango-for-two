//! 后台 worker 的系统休眠（含 macOS DarkWake 隔离）与优雅退出生命周期门禁。
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
use tokio::sync::watch;

pub(crate) struct WorkerLifecycle {
    sleeping: AtomicBool,
    shutting_down: AtomicBool,
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
    shutdown_tx: watch::Sender<bool>,
}

impl Default for WorkerLifecycle {
    fn default() -> Self {
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
        let (shutdown_tx, _) = watch::channel(false);
        Self {
            sleeping: AtomicBool::new(false),
            shutting_down: AtomicBool::new(false),
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
            shutdown_tx,
        }
    }
}

impl WorkerLifecycle {
    /// 当未处于系统休眠且未触发应用退出时允许后台 worker 运行。
    pub(crate) fn runnable(&self) -> bool {
        !self.sleeping.load(Ordering::Acquire) && !self.shutting_down.load(Ordering::Acquire)
    }

    #[cfg(any(target_os = "macos", target_os = "windows", test))]
    pub(crate) fn set_sleeping(&self, sleeping: bool) {
        self.sleeping.store(sleeping, Ordering::Release);
    }

    #[cfg(target_os = "windows")]
    pub(crate) fn resume_from_sleep(&self) -> bool {
        self.sleeping.swap(false, Ordering::AcqRel) && self.runnable()
    }

    #[cfg(any(desktop, test))]
    pub(crate) fn begin_shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
        let _ = self.shutdown_tx.send(true);
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
    pub(crate) fn subscribe_shutdown(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }
}

#[cfg(desktop)]
pub(crate) fn request_tray_quit(app: &tauri::AppHandle) {
    use tauri::Manager;
    app.state::<WorkerLifecycle>().begin_shutdown();
    let app_handle = app.clone();
    std::thread::spawn(move || {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let worker = app_handle.state::<crate::local_chat::ChatWorker>();
            for _ in 0..25 {
                if !worker.is_running() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
        app_handle.exit(0);
    });
}

#[cfg(target_os = "macos")]
mod macos_power {
    use super::WorkerLifecycle;
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject},
        sel, AnyThread,
    };
    use objc2_foundation::{NSObject, NSObjectProtocol, NSString};
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Manager};

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static OBSERVER: OnceLock<Mutex<Option<Retained<PowerObserver>>>> = OnceLock::new();

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "T2PowerObserver"]
        struct PowerObserver;

        unsafe impl NSObjectProtocol for PowerObserver {}

        impl PowerObserver {
            #[unsafe(method(onWillSleep:))]
            fn on_will_sleep(&self, _notification: *mut AnyObject) {
                if let Some(app) = APP.get() {
                    app.state::<WorkerLifecycle>().set_sleeping(true);
                }
            }

            #[unsafe(method(onDidWake:))]
            fn on_did_wake(&self, _notification: *mut AnyObject) {
                if let Some(app) = APP.get() {
                    app.state::<WorkerLifecycle>().set_sleeping(false);
                    let current_app = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        crate::local_chat::wake_current(&current_app);
                    });
                }
            }
        }
    );

    /// 监听系统级休眠与完全唤醒通知，忽略 DarkWake（不触发 DidWake）并允许仅锁屏期间 7x24 运行。
    pub(crate) fn install_power_observer(app: &AppHandle) {
        let _ = APP.set(app.clone());
        let slot = OBSERVER.get_or_init(|| Mutex::new(None));
        let Ok(mut guard) = slot.lock() else {
            return;
        };
        if guard.is_some() {
            return;
        }
        unsafe {
            let Some(workspace_cls) = AnyClass::get(c"NSWorkspace") else {
                return;
            };
            let workspace: *mut AnyObject = msg_send![workspace_cls, sharedWorkspace];
            if workspace.is_null() {
                return;
            }
            let center: *mut AnyObject = msg_send![workspace, notificationCenter];
            if center.is_null() {
                return;
            }
            let observer: Retained<PowerObserver> = msg_send![PowerObserver::alloc(), init];
            let observer_ptr: &NSObject = &observer;
            let will_sleep = NSString::from_str("NSWorkspaceWillSleepNotification");
            let did_wake = NSString::from_str("NSWorkspaceDidWakeNotification");
            let nil_obj: *const AnyObject = std::ptr::null();
            let _: () = msg_send![
                center,
                addObserver: observer_ptr,
                selector: sel!(onWillSleep:),
                name: &*will_sleep,
                object: nil_obj
            ];
            let _: () = msg_send![
                center,
                addObserver: observer_ptr,
                selector: sel!(onDidWake:),
                name: &*did_wake,
                object: nil_obj
            ];
            *guard = Some(observer);
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) use macos_power::install_power_observer;

#[cfg(test)]
mod tests {
    use super::WorkerLifecycle;

    #[test]
    fn sleep_and_shutdown_gate_worker_execution_without_blocking_active_wake() {
        let lifecycle = WorkerLifecycle::default();
        assert!(lifecycle.runnable());

        // Enter system sleep (DarkWake does not clear sleeping until DidWake)
        lifecycle.set_sleeping(true);
        assert!(!lifecycle.runnable());

        // Real wake restores execution
        lifecycle.set_sleeping(false);
        assert!(lifecycle.runnable());

        // Tray/app shutdown permanently stops runnable and notifies subscribers
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
        let mut rx = lifecycle.subscribe_shutdown();
        lifecycle.begin_shutdown();
        assert!(!lifecycle.runnable());
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
        assert!(*rx.borrow_and_update());
        // Even a late wake event after shutdown cannot re-enable workers
        lifecycle.set_sleeping(false);
        assert!(!lifecycle.runnable());
    }
}
