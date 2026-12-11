use std::sync::atomic::Ordering;
use std::time::Duration;

use jni::objects::{JClass, JObject, JValue};
use jni::JNIEnv;
use tokio::time::Instant;

use reqwest::Method;
use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::android_delivery::{Candidate, DeliveryState, PreviewLevel, QueuedCandidate};
use crate::native_session::{SessionError, SessionSnapshot};
use crate::native_sse::NativeEvent;
use crate::notification_target::NotificationTarget;

use super::{AndroidRealtime, Connection};

impl AndroidRealtime {
    pub(super) fn event(
        &self,
        snapshot: &SessionSnapshot,
        connection: &Connection,
        event: NativeEvent,
    ) {
        if !self.current(snapshot, connection) {
            return;
        }
        let foreground = self.foreground.load(Ordering::Acquire);
        if foreground {
            self.emit(snapshot, connection, json!({"kind":"event","generation":snapshot.generation,"event":{"event":event.event,"id":event.id,"data":event.data}}));
        }
        let candidate = self
            .delivery
            .lock()
            .ok()
            .and_then(|mut delivery| delivery.observe(snapshot, &event, foreground));
        let Some(candidate) = candidate else {
            return;
        };
        if let Ok(mut queue) = self.notification_queue.lock() {
            queue.push(QueuedCandidate {
                generation: snapshot.generation,
                connection_id: connection.id,
                candidate,
            });
            self.notification_ready.notify_one();
        }
    }

    pub(super) async fn process_notifications(&self, app: AppHandle) {
        let Some(http) = &self.http else {
            return;
        };
        let mut disabled = None::<((u64, u64, u64), Instant)>;
        loop {
            self.notification_ready.notified().await;
            // 相邻气泡只读取一次当前世界和隐私设置，收流任务可继续轮询。
            tokio::time::sleep(Duration::from_millis(100)).await;
            let mut batch = match self.notification_queue.lock() {
                Ok(mut queue) => queue.drain(),
                Err(_) => return,
            };
            let _flight = self.notification_flight.lock().await;
            let Some(snapshot) = self.session.snapshot().ok().flatten() else {
                continue;
            };
            let Some(connection) = self.connection.lock().ok().and_then(|slot| slot.clone()) else {
                continue;
            };
            if self.foreground.load(Ordering::Acquire) || !self.current(&snapshot, &connection) {
                continue;
            }
            {
                let Ok(delivery) = self.delivery.lock() else {
                    continue;
                };
                batch.retain(|entry| {
                    entry.connection_id == connection.id
                        && entry.generation == snapshot.generation
                        && delivery.accepts_candidate(&snapshot, entry.candidate.policy_revision)
                });
            }
            let Some(revision) = batch.front().map(|entry| entry.candidate.policy_revision) else {
                continue;
            };
            let scope = (snapshot.generation, connection.id, revision);
            if disabled.is_some_and(|(disabled_scope, checked)| {
                disabled_scope == scope && checked.elapsed() < Duration::from_secs(1)
            }) {
                continue;
            }
            let preferences = http
                .json(
                    self.session.clone(),
                    snapshot.clone(),
                    Method::GET,
                    "/notifications/privacy",
                    None,
                )
                .await;
            if !self.current(&snapshot, &connection) {
                continue;
            }
            let level = preferences.ok().and_then(|value| {
                serde_json::from_value::<PreviewLevel>(value["push_preview_level"].clone()).ok()
            });
            let Some(level) = level.filter(|level| *level != PreviewLevel::Off) else {
                if level == Some(PreviewLevel::Off) {
                    disabled = Some((scope, Instant::now()));
                }
                if let Ok(mut delivery) = self.delivery.lock() {
                    let _ = delivery.query_failed(&app, &self.session, &snapshot, revision);
                }
                continue;
            };
            if self.foreground.load(Ordering::Acquire) {
                continue;
            }
            let summary = http
                .json(
                    self.session.clone(),
                    snapshot.clone(),
                    Method::GET,
                    "/chat/unread-summary",
                    None,
                )
                .await;
            if !self.current(&snapshot, &connection) {
                continue;
            }
            match summary {
                Ok(summary) => {
                    for entry in batch {
                        if DeliveryState::visible(&entry.candidate, &summary) {
                            if !self
                                .schedule_notification(
                                    &app,
                                    &snapshot,
                                    Some(connection.id),
                                    entry.candidate,
                                    level,
                                )
                                .await
                            {
                                break;
                            }
                        }
                    }
                }
                Err(_) => {
                    if let Ok(mut delivery) = self.delivery.lock() {
                        let _ = delivery.query_failed(&app, &self.session, &snapshot, revision);
                    }
                }
            }
        }
    }

    async fn schedule_notification(
        &self,
        app: &AppHandle,
        snapshot: &SessionSnapshot,
        connection_id: Option<u64>,
        candidate: Candidate,
        level: PreviewLevel,
    ) -> bool {
        let Some(window) = app.get_webview_window("main") else {
            return false;
        };
        let app = app.clone();
        let snapshot = snapshot.clone();
        let (submitted, submitted_result) = tokio::sync::oneshot::channel();
        // 排队时不持有会话或通知锁。界面线程复核后直接调用平台，不等待另一项界面任务。
        if window
            .with_webview(move |webview| {
                webview.jni_handle().exec(move |env, activity, _| {
                    if submitted.is_closed() {
                        return;
                    }
                    let Some(runtime) = super::RUNTIME.get() else {
                        return;
                    };
                    let connection_replaced = connection_id.is_some_and(|id| {
                        runtime
                            .connection
                            .lock()
                            .ok()
                            .and_then(|slot| slot.as_ref().map(|current| current.id))
                            != Some(id)
                    });
                    if !connection_replaced && runtime.runnable() {
                        if let Ok(mut delivery) = runtime.delivery.lock() {
                            let _ = runtime.session.while_current(&snapshot, || {
                                if submitted.is_closed()
                                    || runtime.foreground.load(Ordering::Acquire)
                                {
                                    return Ok(false);
                                }
                                delivery.commit(
                                    &app,
                                    &snapshot,
                                    candidate,
                                    level,
                                    |id, title, body, target| {
                                        submit_notification(env, activity, id, title, body, target)
                                    },
                                )
                            });
                        }
                    }
                    let _ = submitted.send(());
                });
            })
            .is_err()
        {
            return false;
        }
        tokio::time::timeout(Duration::from_secs(3), submitted_result)
            .await
            .is_ok_and(|result| result.is_ok())
    }


}

fn submit_notification(
    env: &mut JNIEnv<'_>,
    activity: &JObject<'_>,
    id: i32,
    title: &str,
    body: &str,
    target: &NotificationTarget,
) -> Result<bool, SessionError> {
    let result = (|| -> jni::errors::Result<bool> {
        let loader = env
            .call_method(activity, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
            .l()?;
        let name = env.new_string("app.tauri.notification.T2NotificationSubmission")?;
        let class = env
            .call_method(
                &loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&name)],
            )?
            .l()?;
        let title = env.new_string(title)?;
        let body = env.new_string(body)?;
        let group = env.new_string(format!(
            "{}:{}:{}",
            target.scope, target.role_id, target.chapter_id
        ))?;
        let target = env.new_string(target.identifier())?;
        env.call_static_method(
            JClass::from(class),
            "showT2Message",
            "(Landroid/app/Activity;ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z",
            &[
                JValue::Object(activity),
                JValue::Int(id),
                JValue::Object(&title),
                JValue::Object(&body),
                JValue::Object(&group),
                JValue::Object(&target),
            ],
        )?
        .z()
    })();
    if result.is_err() {
        let _ = env.exception_clear();
        crate::android_credentials::runtime_stage("notification_submission_failed");
    }
    result.map_err(|_| SessionError::Transient)
}
