use crate::{notification_target::NotificationState, show_main, NotificationTarget};
use tauri::{AppHandle, Emitter, Manager};
use tauri_winrt_notification::Toast;
use windows::{
    core::{HRESULT, HSTRING},
    UI::Notifications::{NotificationSetting, ToastNotificationManager},
};

// WinRT accepts notifications for an unknown AUMID, but the shell needs a
// registered publisher to present them, including unpackaged Dev builds.
pub(crate) fn register_publisher(app: &AppHandle) -> windows_registry::Result<()> {
    let key = windows_registry::CURRENT_USER.create(format!(
        r"Software\Classes\AppUserModelId\{}",
        app.config().identifier
    ))?;
    key.set_string("DisplayName", &app.package_info().name)
}

pub(crate) fn permission_state(app: &AppHandle) -> Result<String, String> {
    let id = HSTRING::from(app.config().identifier.as_str());
    let notifier =
        ToastNotificationManager::CreateToastNotifierWithId(&id).map_err(|err| err.to_string())?;
    match notifier.Setting() {
        Ok(NotificationSetting::Enabled) => Ok("granted".into()),
        Ok(_) => Ok("denied".into()),
        // Windows creates the per-app notification setting on the first delivery.
        Err(err)
            if err.code()
                == HRESULT::from_win32(windows_sys::Win32::Foundation::ERROR_NOT_FOUND) =>
        {
            Ok("prompt".into())
        }
        Err(err) => Err(err.to_string()),
    }
}

pub(crate) fn request_permission(app: &AppHandle) -> Result<String, String> {
    let state = permission_state(app)?;
    if state == "prompt" {
        let owner = app.clone();
        Toast::new(&app.config().identifier)
            .title(&app.package_info().name)
            .text1("点击返回应用，通知偏好可在系统设置中更改。")
            .on_activated(move |_| {
                show_main(&owner);
                Ok(())
            })
            .show()
            .map_err(|err| err.to_string())?;
        return permission_state(app);
    }
    Ok(state)
}

pub(crate) fn clear(app: &AppHandle) -> Result<(), String> {
    let id = HSTRING::from(app.config().identifier.as_str());
    ToastNotificationManager::History()
        .and_then(|history| history.ClearWithId(&id))
        .map_err(|err| err.to_string())
}

pub(crate) fn notify(
    app: &AppHandle,
    title: &str,
    body: &str,
    target: &NotificationTarget,
    silent: bool,
) -> Result<String, String> {
    match permission_state(app)?.as_str() {
        "granted" => {}
        "prompt" => return Ok("permission_required".into()),
        _ => return Ok("denied".into()),
    }
    let mut toast = Toast::new(&app.config().identifier)
        .title(title)
        .text1(body);
    if silent {
        toast = toast.sound(None);
    }
    let app = app.clone();
    let target = target.clone();
    toast
        .on_activated(move |_| {
            let state = app.state::<NotificationState>();
            if let Ok(mut context) = state.lock() {
                if context.scope != target.scope {
                    return Ok(());
                }
                context.pending = Some(target.clone());
            } else {
                return Ok(());
            }
            show_main(&app);
            let _ = app.emit("t2-notification-open", ());
            Ok(())
        })
        .show()
        .map_err(|err| err.to_string())?;
    Ok("sent".into())
}
