//! FGS存活期间由Rust持有唯一SSE；Kotlin仅报告生命周期，不依赖页面计时器。
use crate::android_credentials::runtime_stage;
use crate::android_delivery::{DeliveryState, NotificationQueue, PolicyInput, PreviewLevel};
use crate::android_http::{NativeHttp, SessionView};
use crate::native_session::{NativeSession, SessionError, SessionSnapshot};
use crate::native_sse::{stream_backoff, SseParser};
use crate::notification_target::NotificationState;
use reqwest::Method;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, AppHandle, Manager};
use tokio::sync::{watch, Notify};

mod notifications;

static RUNTIME: OnceLock<Arc<AndroidRealtime>> = OnceLock::new();
static FOREGROUND: AtomicBool = AtomicBool::new(true);
static SERVICE_RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
struct Connection {
    id: u64,
    generation: u64,
    channel: Channel<Value>,
}

pub struct AndroidRealtime {
    pub session: Arc<NativeSession>,
    pub mutation: Mutex<()>,
    app: AppHandle,
    http: Option<NativeHttp>,
    delivery: Mutex<DeliveryState>,
    notification_queue: Mutex<NotificationQueue>,
    notification_ready: Notify,
    notification_flight: tokio::sync::Mutex<()>,
    connection: Mutex<Option<Connection>>,
    changes: watch::Sender<u64>,
    counter: AtomicU64,
    worker: AtomicBool,
    connected: AtomicBool,
    halted_connection: AtomicU64,
    auth_generation: AtomicU64,
    control_revision: AtomicU64,
    foreground: &'static AtomicBool,
    service_running: &'static AtomicBool,
    exit_deferred: AtomicBool,
}

impl AndroidRealtime {
    /// 原生状态只存内存，HTTP初始化失败时保留登录UI，实时功能失败关闭。
    fn new(app: AppHandle, gate: Arc<t2_core::AccountGate>) -> Self {
        let (changes, _) = watch::channel(0);
        Self {
            session: Arc::new(
                NativeSession::with_persistence(Arc::new(
                    crate::android_credentials::AndroidCredentialStore,
                ))
                .with_backend(crate::native_auth::CONFIGURED_BACKEND)
                .with_local_gate(gate),
            ),
            mutation: Mutex::new(()),
            app,
            http: NativeHttp::new().ok(),
            delivery: Mutex::new(DeliveryState::default()),
            notification_queue: Mutex::new(NotificationQueue::default()),
            notification_ready: Notify::new(),
            notification_flight: tokio::sync::Mutex::new(()),
            connection: Mutex::new(None),
            changes,
            counter: AtomicU64::new(0),
            worker: AtomicBool::new(false),
            connected: AtomicBool::new(false),
            halted_connection: AtomicU64::new(0),
            auth_generation: AtomicU64::new(0),
            control_revision: AtomicU64::new(0),
            foreground: &FOREGROUND,
            service_running: &SERVICE_RUNNING,
            exit_deferred: AtomicBool::new(false),
        }
    }

    /// 最后一个窗口销毁时，已登记的 Android 前台服务仍可持有进程。
    pub(crate) fn defer_windowless_exit(&self) -> bool {
        self.exit_deferred.store(true, Ordering::Release);
        if self.service_running.load(Ordering::Acquire) {
            return true;
        }
        self.exit_deferred.store(false, Ordering::Release);
        false
    }

    fn restore_main_window(&self) {
        let _ = self.app.run_on_main_thread(|| {
            let Some(runtime) = RUNTIME.get() else { return };
            if !runtime.foreground.load(Ordering::Acquire)
                || !runtime.exit_deferred.load(Ordering::Acquire)
            {
                return;
            }

            // 划除任务会销毁主窗口，但收信服务保留 Rust 运行时。Android 已创建
            // 新 Activity 时用原配置为它建窗，进程首次启动的建窗流程不会再执行。
            let app = &runtime.app;
            if app.get_webview_window("main").is_none() {
                let Some(config) = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|item| item.label == "main")
                else {
                    return;
                };
                let restored = tauri::WebviewWindowBuilder::from_config(app, config)
                    .and_then(|window| window.build());
                if let Err(error) = restored {
                    eprintln!("Android 主窗口恢复失败：{error}");
                    return;
                }
            }
            runtime.exit_deferred.store(false, Ordering::Release);
        });
    }

    fn finish_deferred_exit(&self) {
        if !self.exit_deferred.load(Ordering::Acquire) {
            return;
        }
        let _ = self.app.run_on_main_thread(|| {
            let Some(runtime) = RUNTIME.get() else { return };
            if runtime.service_running.load(Ordering::Acquire)
                || runtime.foreground.load(Ordering::Acquire)
                || !runtime.exit_deferred.swap(false, Ordering::AcqRel)
            {
                return;
            }
            if runtime.app.webview_windows().is_empty() {
                runtime.app.exit(0);
            }
        });
    }

    /// 唤醒网络任务重查条件；JNI生命周期回调只碰原子状态，不等网络或UI锁。
    pub(crate) fn wake(&self) {
        self.changes.send_modify(|revision| *revision += 1);
    }

    /// 登录切换先失效凭据，再清旧通知、目标与流，旧响应仍受generation保护。
    pub fn auth_changed(&self, app: &AppHandle, generation: u64) -> Result<(), SessionError> {
        // 调用方持mutation锁，账号替换与SDK清理作为一个原生步骤完成。
        if self.session.generation()? != generation {
            return Err(SessionError::Replaced);
        }
        *self
            .connection
            .lock()
            .map_err(|_| SessionError::Transient)? = None;
        self.wake();
        self.delivery
            .lock()
            .map_err(|_| SessionError::Transient)?
            .reset(app, generation)?;
        self.notification_queue
            .lock()
            .map_err(|_| SessionError::Transient)?
            .drain();
        let state = app.state::<NotificationState>();
        let mut state = state.lock().map_err(|_| SessionError::Transient)?;
        state.scope.clear();
        if generation != 1 {
            state.pending = None;
        }
        drop(state);
        self.auth_generation.store(generation, Ordering::Release);
        // 首次恢复持久登录保留冷启动点击，由页面按账号/世界校验；后续切换清空旧目标。
        self.control(
            app,
            generation,
            if generation == 1 {
                "stopBackgroundMessagingFromNative"
            } else {
                "resetNotificationRuntimeFromNative"
            },
        );
        Ok(())
    }

    /// 首次保存失败后重试也需安装通知身份，不能仅比较会话内存版本是否刚增加。
    pub fn synchronize_auth(&self, app: &AppHandle, generation: u64) -> Result<(), SessionError> {
        if self.auth_generation.load(Ordering::Acquire) != generation {
            self.auth_changed(app, generation)?;
        }
        Ok(())
    }

    /// UI线程排队操作也绑定版本，新订阅或策略使旧的停止请求失效。
    fn control(&self, app: &AppHandle, generation: u64, method: &'static str) {
        let revision = self.control_revision.fetch_add(1, Ordering::AcqRel) + 1;
        android_control(app, generation, revision, method);
    }

    /// 页面只订阅原生流的前台事件，连接身份使迟到清理不能关掉新页面。
    pub fn start(
        self: &Arc<Self>,
        app: AppHandle,
        generation: u64,
        channel: Channel<Value>,
    ) -> Result<u64, SessionError> {
        let _mutation = self.mutation.lock().map_err(|_| SessionError::Transient)?;
        let snapshot = self.session.snapshot()?.ok_or(SessionError::Terminal)?;
        if snapshot.generation != generation {
            return Err(SessionError::Replaced);
        }
        self.control_revision.fetch_add(1, Ordering::AcqRel);
        let id = self.counter.fetch_add(1, Ordering::AcqRel) + 1;
        *self
            .connection
            .lock()
            .map_err(|_| SessionError::Transient)? = Some(Connection {
            id,
            generation,
            channel,
        });
        self.halted_connection.store(0, Ordering::Release);
        self.wake();
        if !self.worker.swap(true, Ordering::AcqRel) {
            let runtime = self.clone();
            tauri::async_runtime::spawn(async move {
                runtime.run(app).await;
            });
        }
        Ok(id)
    }

    /// 只关闭当前页面持有的连接；不借用其他会话的令牌做清理。
    pub fn stop(&self, app: &AppHandle, id: u64) -> Result<(), SessionError> {
        let _mutation = self.mutation.lock().map_err(|_| SessionError::Transient)?;
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| SessionError::Transient)?;
        if connection.as_ref().is_none_or(|current| current.id != id) {
            return Ok(());
        }
        *connection = None;
        runtime_stage("native_stream_subscription_stopped");
        drop(connection);
        self.wake();
        self.control(
            app,
            self.session.generation()?,
            "stopBackgroundMessagingFromNative",
        );
        Ok(())
    }

    /// 本设备隐私切换不等页面恢复；off立即清消息并停止FGS。
    pub fn update_policy(
        &self,
        app: &AppHandle,
        generation: u64,
        policy: PolicyInput,
    ) -> Result<(), SessionError> {
        let _mutation = self.mutation.lock().map_err(|_| SessionError::Transient)?;
        let snapshot = self.session.snapshot()?.ok_or(SessionError::Terminal)?;
        if snapshot.generation != generation {
            return Err(SessionError::Replaced);
        }
        let stop_service = !policy.allowed || policy.preview_level == PreviewLevel::Off;
        if stop_service {
            runtime_stage("native_notification_policy_off");
        }
        let mut delivery = self.delivery.lock().map_err(|_| SessionError::Transient)?;
        self.session
            .while_current(&snapshot, || delivery.apply_policy(app, policy))??;
        drop(delivery);
        self.control_revision.fetch_add(1, Ordering::AcqRel);
        if stop_service {
            self.control(app, generation, "stopBackgroundMessagingFromNative");
        }
        self.wake();
        Ok(())
    }

    /// 只有真实前台或已启动的用户收信服务才能保持连接。
    pub(crate) fn runnable(&self) -> bool {
        self.foreground.load(Ordering::Acquire) || self.service_running.load(Ordering::Acquire)
    }

    /// 统一比较连接、账号版本和生命周期，网络返回后也重新调用。
    fn current(&self, snapshot: &SessionSnapshot, connection: &Connection) -> bool {
        self.runnable()
            && self.session.is_current(snapshot)
            && self
                .connection
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().map(|slot| slot.id))
                == Some(connection.id)
    }

    /// 前台事件与凭据分开；后台仅同步续期结果，不积压聊天正文到WebView。
    fn emit(&self, snapshot: &SessionSnapshot, connection: &Connection, message: Value) {
        if self.current(snapshot, connection) {
            let _ = connection.channel.send(message);
        }
    }

    /// 每次联网后同步权威凭据，前台API还有独立的同步屏障。
    fn credentials(&self, snapshot: &SessionSnapshot, connection: &Connection, revision: &mut u64) {
        if let Ok(Some(current)) = self.session.snapshot() {
            if current.generation == snapshot.generation && current.credential_revision != *revision
            {
                *revision = current.credential_revision;
                self.emit(snapshot, connection, json!({"kind":"credentials","generation":snapshot.generation,"credentials":SessionView::from(current)}));
            }
        }
    }

    /// 单个常驻任务负责连接与有界退避，杀进程不自启，也不持永久唤醒锁。
    async fn run(self: Arc<Self>, app: AppHandle) {
        let mut changes = self.changes.subscribe();
        let mut retry_ceiling = 1_000;
        loop {
            let snapshot = self.session.snapshot().ok().flatten();
            let connection = self.connection.lock().ok().and_then(|slot| slot.clone());
            let Some((snapshot, connection)) = snapshot.zip(connection) else {
                runtime_stage("native_stream_wait_subscription");
                if changes.changed().await.is_err() {
                    return;
                }
                continue;
            };
            if !self.current(&snapshot, &connection)
                || connection.generation != snapshot.generation
                || self.halted_connection.load(Ordering::Acquire) == connection.id
            {
                runtime_stage(if !self.runnable() {
                    "native_stream_wait_lifecycle"
                } else {
                    "native_stream_wait_identity"
                });
                if changes.changed().await.is_err() {
                    return;
                }
                continue;
            }
            let Some(http) = &self.http else {
                self.halted_connection
                    .store(connection.id, Ordering::Release);
                self.emit(&snapshot, &connection, json!({"kind":"closed","reason":"unavailable","generation":snapshot.generation}));
                continue;
            };
            let opened = tokio::select! {
                result = http.open_stream(self.session.clone(), snapshot.clone()) => result,
                _ = changes.changed() => continue,
            };
            let connected_for = match opened {
                Ok((current, response)) => {
                    let connected_at = Instant::now();
                    self.consume(&app, &current, &connection, response, &mut changes)
                        .await;
                    connected_at.elapsed()
                }
                Err(SessionError::Forbidden) => {
                    self.halted_connection
                        .store(connection.id, Ordering::Release);
                    self.emit(&snapshot, &connection, json!({"kind":"closed","reason":"forbidden","generation":snapshot.generation}));
                    continue;
                }
                Err(SessionError::Terminal) => {
                    self.expired(&app, &snapshot, &connection);
                    Duration::ZERO
                }
                Err(_) => {
                    runtime_stage("native_stream_network_retry");
                    Duration::ZERO
                }
            };
            if self.current(&snapshot, &connection) {
                self.emit(
                    &snapshot,
                    &connection,
                    json!({"kind":"reconnecting","generation":snapshot.generation}),
                );
            }
            let (ceiling, next_ceiling) = stream_backoff(retry_ceiling, connected_for);
            let delay = Duration::from_millis(fastrand::u64((ceiling / 2)..=ceiling));
            retry_ceiling = tokio::select! {
                _ = tokio::time::sleep(delay) => next_ceiling,
                result = changes.changed() => {
                    if result.is_err() { return; }
                    1_000
                },
            };
        }
    }

    /// 流、presence和通知均在原生运行；后端继续逐事件检查持久会话。
    async fn consume(
        &self,
        app: &AppHandle,
        snapshot: &SessionSnapshot,
        connection: &Connection,
        mut response: reqwest::Response,
        changes: &mut watch::Receiver<u64>,
    ) {
        let mut parser = SseParser::default();
        let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut credential_revision = 0;
        let mut was_foreground = self.foreground.load(Ordering::Acquire);
        self.connected.store(true, Ordering::Release);
        runtime_stage("native_stream_opened");
        self.credentials(snapshot, connection, &mut credential_revision);
        self.emit(
            snapshot,
            connection,
            json!({"kind":"open","generation":snapshot.generation}),
        );
        loop {
            if !self.current(snapshot, connection) {
                break;
            }
            tokio::select! {
                _ = changes.changed() => {
                    let foreground = self.foreground.load(Ordering::Acquire);
                    if foreground && !was_foreground {
                        self.credentials(snapshot, connection, &mut credential_revision);
                        self.emit(snapshot, connection, json!({"kind":"open","generation":snapshot.generation}));
                    }
                    was_foreground = foreground;
                },
                _ = heartbeat.tick() => {
                    if let Some(http) = &self.http {
                        let expected = self.session.snapshot().ok().flatten().filter(|value| value.generation == snapshot.generation);
                        if let Some(expected) = expected {
                            let _ = http.json(self.session.clone(), expected, Method::POST, "/notifications/presence", Some(json!({"platform":"android"}))).await;
                        }
                    }
                },
                chunk = response.chunk() => {
                    match chunk {
                        Ok(Some(bytes)) => match parser.feed(&bytes) {
                            Ok(events) => for event in events { self.event(snapshot, connection, event); },
                            Err(_) => break,
                        },
                        _ => break,
                    }
                },
            }
            self.credentials(snapshot, connection, &mut credential_revision);
        }
        drop(response);
        self.connected.store(false, Ordering::Release);
        runtime_stage("native_stream_closed");
        if self.session.snapshot().ok().flatten().is_none() {
            self.expired(app, snapshot, connection);
        }
        if let Some(http) = &self.http {
            // 使用捕获的旧会话，只删其自身presence；不续期，不借新账号凭据。
            http.remove_presence(snapshot).await;
        }
    }

    /// 原生终态拒绝只清对应会话；新登录出现后旧终态通知也会被丢弃。
    fn expired(&self, app: &AppHandle, snapshot: &SessionSnapshot, connection: &Connection) {
        let Ok(_mutation) = self.mutation.lock() else {
            return;
        };
        let generation = self.session.generation().unwrap_or(0);
        let same_connection = self
            .connection
            .lock()
            .ok()
            .and_then(|slot| slot.as_ref().map(|slot| slot.id))
            == Some(connection.id);
        if !same_connection || generation != snapshot.generation + 1 {
            return;
        }
        let _ = connection.channel.send(json!({"kind":"expired","generation":snapshot.generation,"backendScope":snapshot.scope.backend,"sessionId":snapshot.scope.session_id}));
        let _ = self.auth_changed(app, generation);
    }
}

/// 原生仅通过已存在的Activity对象停止服务、清导航，不注入凭据或读取页面。
fn android_control(app: &AppHandle, generation: u64, revision: u64, method: &'static str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(move |webview| {
            let _ = webview.jni_handle().exec(move |env, activity, _| {
                let Some(runtime) = RUNTIME.get() else {
                    return;
                };
                if runtime.session.generation().ok() != Some(generation)
                    || runtime.control_revision.load(Ordering::Acquire) != revision
                {
                    return;
                }
                if env.call_method(activity, method, "()V", &[]).is_err() {
                    let _ = env.exception_clear();
                }
            });
        });
    }
}

/// 安装一次原生状态；所有凭据和去重事实随进程退出消失。
pub fn install(app: &AppHandle) {
    let runtime = Arc::new(AndroidRealtime::new(
        app.clone(),
        app.state::<Arc<t2_core::AccountGate>>().inner().clone(),
    ));
    let _ = RUNTIME.set(runtime.clone());
    let app_handle = app.clone();
    let notification_runtime = runtime.clone();
    tauri::async_runtime::spawn(async move {
        notification_runtime.process_notifications(app_handle).await
    });
    app.manage(runtime);
}

/// Kotlin生命周期JNI只传布尔状态，不传账号、令牌或消息正文。
#[no_mangle]
pub extern "system" fn Java_com_tangofortwo_NativeMessagingRuntime_setForeground(
    _env: jni::JNIEnv<'_>,
    _class: jni::objects::JClass<'_>,
    foreground: jni::sys::jboolean,
) {
    FOREGROUND.store(foreground != 0, Ordering::Release);
    runtime_stage(if foreground != 0 {
        "native_app_foreground"
    } else {
        "native_app_background"
    });
    if let Some(runtime) = RUNTIME.get() {
        runtime.wake();
        if foreground != 0 {
            runtime.restore_main_window();
        }
    }
}

/// 服务停止立即唤醒任务关流；不改变START_NOT_STICKY和划掉任务即停止的规则。
#[no_mangle]
pub extern "system" fn Java_com_tangofortwo_NativeMessagingRuntime_setServiceRunning(
    _env: jni::JNIEnv<'_>,
    _class: jni::objects::JClass<'_>,
    running: jni::sys::jboolean,
) {
    SERVICE_RUNNING.store(running != 0, Ordering::Release);
    runtime_stage(if running != 0 {
        "native_service_started"
    } else {
        "native_service_stopped"
    });
    if let Some(runtime) = RUNTIME.get() {
        runtime.wake();
        if running == 0 {
            runtime.finish_deferred_exit();
        }
    }
}
