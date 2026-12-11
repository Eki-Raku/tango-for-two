//! macOS 的通知插件把桌面权限视为默认允许；这里直接读取系统授权与提交结果。
use crate::notification_target::{NotificationState, NotificationTarget};
use block2::RcBlock;
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{Bool, ProtocolObject},
    AnyThread,
};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSettings, UNNotificationSound, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use std::{
    ptr::NonNull,
    sync::{mpsc, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

static APPLICATION: OnceLock<AppHandle> = OnceLock::new();

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "T2NotificationDelegate"]
    struct NotificationDelegate;

    unsafe impl NSObjectProtocol for NotificationDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn received(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &block2::DynBlock<dyn Fn()>,
        ) {
            if response.actionIdentifier().to_string()
                == "com.apple.UNNotificationDefaultActionIdentifier"
            {
                if let (Some(app), Ok(target)) = (
                    APPLICATION.get(),
                    serde_json::from_str::<NotificationTarget>(
                        &response.notification().request().identifier().to_string(),
                    ),
                ) {
                    if target.valid() {
                        if let Ok(mut state) = app.state::<NotificationState>().lock() {
                            // Empty scope is a cold start. The authenticated UI checks it
                            // before activating a role; this callback never switches accounts.
                            if state.scope.is_empty() || state.scope == target.scope {
                                state.pending = Some(target);
                            }
                        }
                        crate::show_main(app);
                        let _ = app.emit("t2-notification-open", ());
                    }
                }
            }
            done.call(());
        }

        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(
            &self,
            _center: &UNUserNotificationCenter,
            notification: &UNNotification,
            done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            // Only background messages reach this command. Replacements have no
            // sound; don't show another banner for each humanized message part.
            let options = if notification.request().content().sound().is_some() {
                UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound
            } else {
                UNNotificationPresentationOptions::List
            };
            done.call((options,));
        }
    }
);

thread_local! { static DELEGATE: std::cell::RefCell<Option<Retained<NotificationDelegate>>> = const { std::cell::RefCell::new(None) }; }

pub fn install(app: &AppHandle) -> Result<(), String> {
    // Bare tauri dev has no bundle identity; keep the app usable without native alerts.
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return Ok(());
    }
    let _ = APPLICATION.set(app.clone());
    let delegate: Retained<NotificationDelegate> =
        unsafe { msg_send![NotificationDelegate::alloc(), init] };
    notification_center()?.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    DELEGATE.with(|slot| *slot.borrow_mut() = Some(delegate));
    Ok(())
}

pub fn clear() -> Result<(), String> {
    let center = notification_center()?;
    center.removeAllDeliveredNotifications();
    center.removeAllPendingNotificationRequests();
    Ok(())
}

fn permission_label(status: UNAuthorizationStatus) -> &'static str {
    match status {
        UNAuthorizationStatus::Authorized
        | UNAuthorizationStatus::Provisional
        | UNAuthorizationStatus::Ephemeral => "granted",
        UNAuthorizationStatus::Denied => "denied",
        _ => "prompt",
    }
}

// 不记录通知正文或系统返回的任意描述，只保留可排查的错误编号。
fn system_result(error: *mut NSError) -> Result<(), String> {
    if error.is_null() {
        Ok(())
    } else {
        // Apple 保证 NSError 在 completion handler 生命周期内有效。
        let code = unsafe { &*error }.code();
        eprintln!("T² notification system failure code={code}");
        Err(format!("macos_notification_error:{code}"))
    }
}

fn notification_center() -> Result<Retained<UNUserNotificationCenter>, String> {
    // 裸开发可执行文件没有应用身份；不要触发系统框架的 bundle 断言。
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return Err("macos_notification_app_bundle_required".to_string());
    }
    Ok(UNUserNotificationCenter::currentNotificationCenter())
}

pub fn permission_state() -> Result<String, String> {
    let (sender, receiver) = mpsc::channel();
    let callback = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // Apple 保证 settings 在 completion handler 生命周期内有效。
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        let _ = sender.send(permission_label(status).to_string());
    });
    notification_center()?.getNotificationSettingsWithCompletionHandler(&callback);
    receiver
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "macos_notification_permission_timeout".to_string())
}

pub fn request_permission() -> Result<String, String> {
    let (sender, receiver) = mpsc::channel();
    let callback = RcBlock::new(move |_granted: Bool, error: *mut NSError| {
        let _ = sender.send(system_result(error));
    });
    notification_center()?.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &callback,
    );
    receiver
        .recv_timeout(Duration::from_secs(120))
        .map_err(|_| "macos_notification_authorization_timeout".to_string())??;
    permission_state()
}

pub fn notify(
    title: String,
    body: String,
    target: &NotificationTarget,
    silent: bool,
) -> Result<String, String> {
    match permission_state()?.as_str() {
        "denied" => return Ok("denied".to_string()),
        "granted" => {}
        _ => return Ok("permission_required".to_string()),
    }
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&title));
    content.setBody(&NSString::from_str(&body));
    content.setThreadIdentifier(&NSString::from_str(&format!(
        "{}:{}:{}",
        target.scope, target.role_id, target.chapter_id
    )));
    if !silent {
        content.setSound(Some(&UNNotificationSound::defaultSound()));
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&target.identifier()),
        &content,
        None,
    );
    let (sender, receiver) = mpsc::channel();
    let callback = RcBlock::new(move |error: *mut NSError| {
        let _ = sender.send(system_result(error));
    });
    notification_center()?.addNotificationRequest_withCompletionHandler(&request, Some(&callback));
    receiver
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "macos_notification_submission_timeout".to_string())??;
    // sent 表示系统接受提交；是否显示横幅仍由系统通知/专注模式设置决定。
    Ok("sent".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actual_authorization_is_not_assumed() {
        assert_eq!(
            permission_label(UNAuthorizationStatus::NotDetermined),
            "prompt"
        );
        assert_eq!(permission_label(UNAuthorizationStatus::Denied), "denied");
        assert_eq!(
            permission_label(UNAuthorizationStatus::Authorized),
            "granted"
        );
        assert_eq!(
            permission_label(UNAuthorizationStatus::Provisional),
            "granted"
        );
        assert_eq!(permission_label(UNAuthorizationStatus(999)), "prompt");
    }
}
