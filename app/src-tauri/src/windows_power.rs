use crate::worker_lifecycle::WorkerLifecycle;
use std::{ffi::c_void, ptr, sync::OnceLock};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    System::Power::{PowerRegisterSuspendResumeNotification, PowerUnregisterSuspendResumeNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS},
    UI::WindowsAndMessaging::{DEVICE_NOTIFY_CALLBACK, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND},
};

// The process owns one Tauri application. The callback context remains valid even
// if Windows has queued a power event while the registration is being released.
static APP: OnceLock<AppHandle> = OnceLock::new();

pub(crate) struct Registration(usize);

impl Drop for Registration {
    fn drop(&mut self) {
        unsafe { PowerUnregisterSuspendResumeNotification(self.0 as _); }
    }
}

unsafe extern "system" fn on_power(_: *const c_void, event: u32, _: *const c_void) -> u32 {
    if let Some(app) = APP.get() {
        let lifecycle = app.state::<WorkerLifecycle>();
        match event {
            PBT_APMSUSPEND => lifecycle.set_sleeping(true),
            PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => {
                if lifecycle.resume_from_sleep() {
                    let app = app.clone();
                    tauri::async_runtime::spawn_blocking(move || crate::local_chat::wake_current(&app));
                }
            }
            _ => {}
        }
    }
    0
}

pub(crate) fn install(app: &AppHandle) -> std::io::Result<Registration> {
    let _ = APP.set(app.clone());
    let mut recipient = DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(on_power), Context: ptr::null_mut() };
    let mut handle = ptr::null_mut();
    let code = unsafe {
        PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, (&raw mut recipient).cast(), &mut handle)
    };
    if code != 0 { return Err(std::io::Error::from_raw_os_error(code as i32)); }
    Ok(Registration(handle as usize))
}
