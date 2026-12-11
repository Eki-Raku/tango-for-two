#[cfg(target_os = "android")]
mod android_commands;
#[cfg(target_os = "android")]
mod android_credentials;
#[cfg(any(target_os = "android", test))]
mod android_delivery;
#[cfg(target_os = "android")]
mod android_http;
#[cfg(target_os = "android")]
mod android_realtime;
#[cfg(target_os = "macos")]
mod macos_credentials;
#[cfg(target_os = "windows")]
mod windows_credentials;
#[cfg(target_os = "windows")]
mod windows_notifications;
#[cfg(target_os = "windows")]
mod windows_power;
#[cfg(target_os = "windows")]
mod windows_instance;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod desktop_credentials;
#[cfg(target_os = "macos")]
mod macos_notifications;
#[cfg(any(target_os = "android", target_os = "windows", target_os = "macos"))]
mod native_auth;
#[cfg(any(target_os = "android", target_os = "windows", target_os = "macos", test))]
mod native_session;
#[cfg(any(target_os = "android", test))]
mod native_sse;
mod notification_target;
mod worker_lifecycle;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
mod app_update;
use notification_target::{NotificationState, NotificationTarget};
#[cfg(any(not(any(target_os = "macos", target_os = "windows")), test))]
use tauri::plugin::PermissionState;
#[cfg(any(desktop, target_os = "android"))]
use tauri::RunEvent;
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    WindowEvent,
};
use tauri::{AppHandle, Manager};
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
use tauri_plugin_notification::NotificationExt;

#[cfg(any(not(any(target_os = "macos", target_os = "windows")), test))]
fn notification_permission_label(state: PermissionState) -> &'static str {
    match state {
        PermissionState::Granted => "granted",
        PermissionState::Denied => "denied",
        PermissionState::Prompt => "prompt",
        PermissionState::PromptWithRationale => "prompt-with-rationale",
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[tauri::command]
fn notification_permission_state(app: AppHandle) -> Result<String, String> {
    app.notification()
        .permission_state()
        .map(notification_permission_label)
        .map(str::to_string)
        .map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[tauri::command]
fn request_notification_permission(app: AppHandle) -> Result<String, String> {
    app.notification()
        .request_permission()
        .map(notification_permission_label)
        .map(str::to_string)
        .map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[tauri::command]
fn notify_humanized_reply(
    app: AppHandle,
    title: String,
    body: String,
    target: NotificationTarget,
    silent: Option<bool>,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    if app
        .try_state::<std::sync::Arc<android_realtime::AndroidRealtime>>()
        .is_some_and(|runtime| runtime.session.snapshot().ok().flatten().is_some())
    {
        // HTTPS/v2原生模式只能由收流任务提交；保留旧HTTP调试路径的现有行为。
        return Ok("suppressed".into());
    }
    let _ = silent; // Android plugin updates stable IDs with only-alert-once.
    if !target.valid() {
        return Err("invalid_notification_target".into());
    }
    let state = app.state::<NotificationState>();
    let context = state.lock().map_err(|_| "notification_state_unavailable")?;
    if context.scope != target.scope {
        return Ok("suppressed".into());
    }
    match app
        .notification()
        .permission_state()
        .map_err(|error| error.to_string())?
    {
        PermissionState::Denied => return Ok("denied".to_string()),
        PermissionState::Prompt | PermissionState::PromptWithRationale => {
            return Ok("permission_required".to_string())
        }
        PermissionState::Granted => {}
    }
    let title = if title.trim().is_empty() {
        app.package_info().name.clone()
    } else {
        title
    };
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .id(notification_target::android_notification_id(
            &target.identifier(),
        ))
        .group(format!(
            "{}:{}:{}",
            target.scope, target.role_id, target.chapter_id
        ))
        .extra("t2Target", &target)
        .auto_cancel()
        .show()
        .map(|_| "sent".to_string())
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn notification_permission_state() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(macos_notifications::permission_state)
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn request_notification_permission() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(macos_notifications::request_permission)
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[tauri::command]
async fn notify_humanized_reply(
    app: AppHandle,
    title: String,
    body: String,
    target: NotificationTarget,
    silent: Option<bool>,
) -> Result<String, String> {
    let title = if title.trim().is_empty() {
        app.package_info().name.clone()
    } else {
        title
    };
    tauri::async_runtime::spawn_blocking(move || {
        if !target.valid() {
            return Err("invalid_notification_target".into());
        }
        let state = app.state::<NotificationState>();
        let context = state.lock().map_err(|_| "notification_state_unavailable")?;
        if context.scope != target.scope {
            return Ok("suppressed".into());
        }
        #[cfg(target_os = "windows")]
        return windows_notifications::notify(&app, &title, &body, &target, silent.unwrap_or(false));
        #[cfg(target_os = "macos")]
        macos_notifications::notify(title, body, &target, silent.unwrap_or(false))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn notification_permission_state(app: AppHandle) -> Result<String, String> {
    windows_notifications::permission_state(&app)
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn request_notification_permission(app: AppHandle) -> Result<String, String> {
    windows_notifications::request_permission(&app)
}

#[tauri::command]
fn native_notification_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
fn set_notification_scope(app: AppHandle, scope: String) -> Result<(), String> {
    if scope.len() > 1024 {
        return Err("invalid_notification_scope".into());
    }
    #[cfg(target_os = "android")]
    if app
        .state::<std::sync::Arc<android_realtime::AndroidRealtime>>()
        .session
        .snapshot()
        .ok()
        .flatten()
        .is_some()
    {
        // 原生登录和策略入口负责清理，页面迟到清理不得cancelAll移除FGS。
        return Ok(());
    }
    let state = app.state::<NotificationState>();
    let mut context = state.lock().map_err(|_| "notification_state_unavailable")?;
    if context.scope == scope {
        return Ok(());
    }
    if context
        .pending
        .as_ref()
        .is_some_and(|target| target.scope != scope)
    {
        context.pending = None;
    }
    context.scope = scope;
    #[cfg(target_os = "macos")]
    macos_notifications::clear()?;
    #[cfg(target_os = "windows")]
    windows_notifications::clear(&app)?;
    #[cfg(mobile)]
    // 通知插件2.3.3的Android清理入口要求对象参数，空列表保留清空语义。
    app.notification()
        .remove_active(Vec::new())
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn take_notification_target(app: AppHandle) -> Option<NotificationTarget> {
    app.state::<NotificationState>().lock().ok()?.pending.take()
}

#[cfg(desktop)]
fn show_main(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(main) = app_handle.get_webview_window("main") {
            let _ = main.show();
            let _ = main.unminimize();
            let _ = main.set_focus();
        }
    });
}

#[cfg(desktop)]
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let product_name = app.package_info().name.clone();
    let show_label = format!("显示 {product_name}");
    let quit_label = format!("退出 {product_name}");
    let show_item = MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("t2-main-tray")
        .tooltip(product_name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "quit" => worker_lifecycle::request_tray_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
mod local_chat;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
mod local_game;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
mod local_personal_settings;
mod save_download;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(target_os = "windows")]
    let Some(instance) = windows_instance::acquire(&context.config().identifier)
        .expect("failed to open Windows activation event") else { return };
    let builder = tauri::Builder::default()
        .manage(NotificationState::default())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(any(target_os = "android", target_os = "macos", target_os = "windows"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        app_update::update_info,
        app_update::update_check,
        app_update::update_install,
        app_update::update_cancel,
        app_update::update_restart,
        app_update::update_project_link,
        save_download::save_download,
        notification_permission_state,
        request_notification_permission,
        notify_humanized_reply,
        native_notification_platform,
        set_notification_scope,
        take_notification_target,
        #[cfg(target_os = "android")]
        android_commands::android_auth_status,
        #[cfg(target_os = "android")]
        android_commands::android_auth_synchronize,
        #[cfg(target_os = "android")]
        android_commands::android_auth_refresh,
        #[cfg(target_os = "android")]
        android_commands::android_auth_invalidate,
        #[cfg(target_os = "android")]
        android_commands::android_realtime_start,
        #[cfg(target_os = "android")]
        android_commands::android_realtime_stop,
        #[cfg(target_os = "android")]
        android_commands::android_realtime_policy,
        native_auth::native_auth_status,
        native_auth::exchange::native_auth_exchange,
        native_auth::native_auth_restore_credentials,
        native_auth::native_auth_synchronize,
        native_auth::native_official_origin,
        native_auth::native_auth_refresh,
        native_auth::native_auth_invalidate,
        local_game::local_game_status,
        local_game::local_game_read,
        local_game::local_game_import,
        local_game::local_role_operation,
        local_personal_settings::local_personal_settings,
        local_chat::local_chat_operation,
        local_chat::local_chat_events_since
    ]);
    #[cfg(not(any(target_os = "android", target_os = "windows", target_os = "macos")))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        save_download::save_download,
        notification_permission_state,
        request_notification_permission,
        notify_humanized_reply,
        native_notification_platform,
        set_notification_scope,
        take_notification_target
    ]);
    let app = builder
        .setup(move |_app| {
            _app.manage(worker_lifecycle::WorkerLifecycle::default());
            #[cfg(target_os = "windows")]
            windows_notifications::register_publisher(_app.handle())?;
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
            _app.manage(app_update::Updates::default());
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
            {
                if option_env!("T2_OFFICIAL_DIRECTORY").is_some() {
                    t2_core::providers::official_services::configure(
                        native_auth::CONFIGURED_BACKEND,
                        _app.path().app_data_dir()?.join("official-services.json"),
                    )?;
                }
                _app.manage(std::sync::Arc::new(t2_core::AccountGate::default()));
                _app.manage(local_game::AccountDatabases::default());
                _app.manage(local_chat::ChatWorker::default());
            }
            #[cfg(target_os = "android")]
            {
                android_realtime::install(_app.handle());
                app_update::clear_old_android_download(_app.handle());
            }
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                let directory = _app.path().app_data_dir()?;
                _app.manage(std::sync::Arc::new(
                    desktop_credentials::PersonalCredentials::new(&directory),
                ));
                #[cfg(target_os = "macos")]
                let credentials = desktop_credentials::DesktopCredentials::new(&directory);
                #[cfg(target_os = "windows")]
                let credentials = desktop_credentials::DesktopCredentials::new(
                    &directory,
                    native_auth::CONFIGURED_BACKEND,
                );
                _app.manage(std::sync::Arc::new(
                    native_session::NativeSession::with_persistence(std::sync::Arc::new(
                        credentials,
                    ))
                    .with_backend(native_auth::CONFIGURED_BACKEND)
                    .with_local_gate(
                        _app.state::<std::sync::Arc<t2_core::AccountGate>>()
                            .inner()
                            .clone(),
                    ),
                ));
                #[cfg(target_os = "windows")]
                _app.manage(windows_power::install(_app.handle())?);
                #[cfg(target_os = "windows")]
                instance.listen(_app.handle().clone())?;
                #[cfg(target_os = "macos")]
                worker_lifecycle::install_power_observer(_app.handle());
            }
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "android"))]
            local_chat::install_wakeup(_app.handle().clone());
            #[cfg(target_os = "macos")]
            if let Err(error) = macos_notifications::install(_app.handle()) {
                eprintln!("T² notification delegate unavailable: {error}");
            }
            #[cfg(desktop)]
            if let Err(error) = build_tray(_app.handle()) {
                eprintln!("T² tray init failed: {error}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    #[cfg(target_os = "windows")]
                    if window.app_handle().tray_by_id("t2-main-tray").is_none() {
                        return;
                    }
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .build(context)
        .expect("failed to build Tango for Two desktop shell");

    app.run(move |app_handle, event| {
        #[cfg(target_os = "windows")]
        if matches!(&event, RunEvent::Exit) {
            if let Some(listener) = app_handle.try_state::<windows_instance::ActivationListener>() {
                listener.stop();
            }
        }
        #[cfg(desktop)]
        match &event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                app_handle
                    .state::<worker_lifecycle::WorkerLifecycle>()
                    .begin_shutdown();
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                show_main(app_handle);
            }
            _ => {}
        }
        #[cfg(not(any(desktop, target_os = "android")))]
        let _ = (app_handle, event);
        #[cfg(target_os = "android")]
        if let RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            if let Some(runtime) =
                app_handle.try_state::<std::sync::Arc<android_realtime::AndroidRealtime>>()
            {
                if runtime.defer_windowless_exit() {
                    api.prevent_exit();
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::notification_permission_label;
    use tauri::plugin::PermissionState;

    #[test]
    fn notification_permission_labels_preserve_denied_and_prompt_states() {
        assert_eq!(
            notification_permission_label(PermissionState::Granted),
            "granted"
        );
        assert_eq!(
            notification_permission_label(PermissionState::Denied),
            "denied"
        );
        assert_eq!(
            notification_permission_label(PermissionState::Prompt),
            "prompt"
        );
        assert_eq!(
            notification_permission_label(PermissionState::PromptWithRationale),
            "prompt-with-rationale"
        );
    }
}
