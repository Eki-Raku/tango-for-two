//! AndroidKeyStore保护的当前会话记录；JNI初始化只保留应用Context和类引用。
use crate::android_delivery::is_message_notification;
use crate::native_auth::{decode_stored_auth, encode_stored_auth};
use crate::native_session::{
    SessionError, SessionPersistence, SessionScope, SessionSnapshot, SessionTokens, StoredAuth,
    TrustedDevice,
};
use jni::{
    objects::{GlobalRef, JClass, JObject, JObjectArray, JString, JValue},
    JNIEnv, JavaVM,
};
use std::sync::OnceLock;

struct Bridge {
    vm: JavaVM,
    context: GlobalRef,
    class: GlobalRef,
    update_class: Option<GlobalRef>,
}
static BRIDGE: OnceLock<Bridge> = OnceLock::new();
pub struct AndroidCredentialStore;

/// 复用应用类加载器初始化JNI引用，不保存Activity或页面对象。
#[no_mangle]
pub extern "system" fn Java_com_tangofortwo_NativeMessagingRuntime_initialize(
    mut env: JNIEnv<'_>,
    _runtime_class: JClass<'_>,
    context: JObject<'_>,
) {
    let initialized = (|| -> jni::errors::Result<Bridge> {
        let class = env.find_class("com/tangofortwo/NativeCredentialStore")?;
        let update_class = match env.find_class("com/tangofortwo/NativeAppUpdate") {
            Ok(class) => env.new_global_ref(class).ok(),
            Err(_) => {
                let _ = env.exception_clear();
                None
            }
        };
        Ok(Bridge {
            vm: env.get_java_vm()?,
            context: env.new_global_ref(context)?,
            class: env.new_global_ref(class)?,
            update_class,
        })
    })();
    let ready = initialized.is_ok();
    if let Ok(bridge) = initialized {
        let _ = BRIDGE.set(bridge);
    }
    // 初始化失败按不可用处理，清掉Java异常，禁止把凭据或异常正文写日志。
    let _ = env.exception_clear();
    report(
        &mut env,
        if ready {
            "native_store_initialized"
        } else {
            "native_store_initialization_failed"
        },
    );
}

fn update_bridge<T>(
    call: impl FnOnce(&mut JNIEnv<'_>, &JClass<'_>, &JObject<'_>) -> jni::errors::Result<T>,
) -> Result<T, &'static str> {
    const UNAVAILABLE: &str = "系统安装功能暂不可用。";
    let bridge = BRIDGE.get().ok_or(UNAVAILABLE)?;
    let class = bridge.update_class.as_ref().ok_or(UNAVAILABLE)?;
    let mut env = bridge.vm.attach_current_thread().map_err(|_| UNAVAILABLE)?;
    let result = call(&mut env, <&JClass>::from(class.as_obj()), bridge.context.as_obj());
    let _ = env.exception_clear();
    result.map_err(|_| UNAVAILABLE)
}

pub fn installed_update_version() -> Result<(String, i32), &'static str> {
    update_bridge(|env, class, context| {
        let installed = env
            .call_static_method(
                class,
                "installedVersion",
                "(Landroid/content/Context;)Lcom/tangofortwo/NativeAppUpdate$InstalledVersion;",
                &[JValue::Object(context)],
            )?
            .l()?;
        let version_name = env.get_field(&installed, "name", "Ljava/lang/String;")?.l()?;
        let version_name = env.get_string(&JString::from(version_name))?.into();
        let version_code = env.get_field(&installed, "code", "I")?.i()?;
        Ok((version_name, version_code))
    })
}

pub fn open_update_installer(path: &std::path::Path, version: &str, code: i32) -> Result<&'static str, &'static str> {
    let path = path.to_str().ok_or("更新文件路径无效。")?;
    let status = update_bridge(|env, class, context| {
        let path = env.new_string(path)?;
        let version = env.new_string(version)?;
        env.call_static_method(class, "install", "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;I)I", &[
            JValue::Object(context), JValue::Object(path.as_ref()), JValue::Object(version.as_ref()), JValue::Int(code),
        ])?.i()
    })?;
    match status {
        1 => Ok("installer"),
        2 => Ok("permission"),
        3 => Err("更新包标识、版本或签名不匹配，当前版本仍可使用。"),
        4 => Err("系统安装界面已打开。"),
        _ => Err("无法打开系统安装界面。"),
    }
}

pub fn open_project_link(url: &str) -> Result<(), &'static str> {
    let opened = update_bridge(|env, class, context| {
        let url = env.new_string(url)?;
        env.call_static_method(class, "openProject", "(Landroid/content/Context;Ljava/lang/String;)Z", &[
            JValue::Object(context), JValue::Object(url.as_ref()),
        ])?.z()
    })?;
    if opened { Ok(()) } else { Err("无法打开 GitHub。") }
}

/// Android日志只给固定存储分类，不输出凭据、文件内容或异常正文。
fn report(env: &mut JNIEnv<'_>, code: &str) {
    let _ = (|| -> jni::errors::Result<()> {
        let tag = env.new_string("T2NativeAuth")?;
        let message = env.new_string(code)?;
        env.call_static_method(
            "android/util/Log",
            "i",
            "(Ljava/lang/String;Ljava/lang/String;)I",
            &[
                JValue::Object(tag.as_ref()),
                JValue::Object(message.as_ref()),
            ],
        )?;
        Ok(())
    })();
    let _ = env.exception_clear();
}

/// 仅记录原生连接的固定生命周期阶段，不记录账号、事件或网络响应。
pub fn runtime_stage(stage: &'static str) {
    let Some(bridge) = BRIDGE.get() else {
        return;
    };
    if let Ok(mut env) = bridge.vm.attach_current_thread() {
        report(&mut env, stage);
    }
}

/// 通过应用 Context 只撤回普通消息，不读取系统通知正文或附加数据。
pub fn clear_message_notifications() -> Result<(), SessionError> {
    let bridge = BRIDGE.get().ok_or(SessionError::Transient)?;
    let mut env = bridge
        .vm
        .attach_current_thread()
        .map_err(|_| SessionError::Transient)?;
    let result = clear_active_messages(&mut env, bridge.context.as_obj());
    let _ = env.exception_clear();
    match result {
        Ok(()) => Ok(()),
        _ => {
            report(&mut env, "notification_cleanup_failed");
            Err(SessionError::Transient)
        }
    }
}

fn clear_active_messages(env: &mut JNIEnv<'_>, context: &JObject<'_>) -> jni::errors::Result<()> {
    let service = env.new_string("notification")?;
    let manager = env
        .call_method(
            context,
            "getSystemService",
            "(Ljava/lang/String;)Ljava/lang/Object;",
            &[JValue::Object(service.as_ref())],
        )?
        .l()?;
    let active = JObjectArray::from(
        env.call_method(
            &manager,
            "getActiveNotifications",
            "()[Landroid/service/notification/StatusBarNotification;",
            &[],
        )?
        .l()?,
    );
    let supports_channels = env
        .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?
        .i()?
        >= 26;
    for index in 0..env.get_array_length(&active)? {
        env.with_local_frame(8, |env| -> jni::errors::Result<()> {
            let item = env.get_object_array_element(&active, index)?;
            let id = env.call_method(&item, "getId", "()I", &[])?.i()?;
            let tag = env
                .call_method(&item, "getTag", "()Ljava/lang/String;", &[])?
                .l()?;
            if !is_message_notification(id, !tag.is_null(), None) {
                return Ok(());
            }
            let channel = if supports_channels {
                let notification = env
                    .call_method(
                        &item,
                        "getNotification",
                        "()Landroid/app/Notification;",
                        &[],
                    )?
                    .l()?;
                let channel = JString::from(
                    env.call_method(notification, "getChannelId", "()Ljava/lang/String;", &[])?
                        .l()?,
                );
                Some(if channel.is_null() {
                    String::new()
                } else {
                    env.get_string(&channel)?.into()
                })
            } else {
                None
            };
            if is_message_notification(id, false, channel.as_deref()) {
                env.call_method(&manager, "cancel", "(I)V", &[JValue::Int(id)])?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

impl AndroidCredentialStore {
    /// 在调用线程附着JVM；存储代码独立于WebView和页面计时器。
    fn read() -> Result<Option<String>, SessionError> {
        let bridge = BRIDGE.get().ok_or(SessionError::Transient)?;
        let mut env = bridge
            .vm
            .attach_current_thread()
            .map_err(|_| SessionError::Transient)?;
        let result = (|| -> jni::errors::Result<Option<String>> {
            let class = <&JClass>::from(bridge.class.as_obj());
            let value = env
                .call_static_method(
                    class,
                    "read",
                    "(Landroid/content/Context;)Ljava/lang/String;",
                    &[JValue::Object(bridge.context.as_obj())],
                )?
                .l()?;
            if value.is_null() {
                return Ok(None);
            }
            Ok(Some(env.get_string(&JString::from(value))?.into()))
        })();
        let _ = env.exception_clear();
        if result.is_err() {
            report(&mut env, "native_store_read_failed");
        }
        result.map_err(|_| SessionError::Transient)
    }

    /// 写入和清除均返回真实成功状态；Java只将密文写到不参与备份的私有文件。
    fn mutate(plaintext: Option<&str>) -> Result<(), SessionError> {
        let bridge = BRIDGE.get().ok_or(SessionError::Transient)?;
        let mut env = bridge
            .vm
            .attach_current_thread()
            .map_err(|_| SessionError::Transient)?;
        let result = (|| -> jni::errors::Result<bool> {
            let class = <&JClass>::from(bridge.class.as_obj());
            match plaintext {
                Some(plaintext) => {
                    let text = env.new_string(plaintext)?;
                    env.call_static_method(
                        class,
                        "write",
                        "(Landroid/content/Context;Ljava/lang/String;)Z",
                        &[
                            JValue::Object(bridge.context.as_obj()),
                            JValue::Object(text.as_ref()),
                        ],
                    )?
                    .z()
                }
                None => env
                    .call_static_method(
                        class,
                        "clear",
                        "(Landroid/content/Context;)Z",
                        &[JValue::Object(bridge.context.as_obj())],
                    )?
                    .z(),
            }
        })();
        let _ = env.exception_clear();
        match result {
            Ok(true) => Ok(()),
            _ => {
                report(&mut env, "native_store_mutation_failed");
                Err(SessionError::Transient)
            }
        }
    }
}

impl SessionPersistence for AndroidCredentialStore {
    fn restore(&self, scope: &SessionScope) -> Result<Option<(SessionTokens, u64)>, SessionError> {
        Ok(Self::read()?
            .map(|text| decode_stored_auth(text.as_bytes()))
            .transpose()?
            .and_then(|auth| auth.session)
            .filter(|snapshot| &snapshot.scope == scope)
            .map(|snapshot| (snapshot.tokens, snapshot.credential_revision)))
    }

    fn restore_auth(&self) -> Result<StoredAuth, SessionError> {
        let mut auth = match Self::read()? {
            Some(text) => match decode_stored_auth(text.as_bytes()) {
                Ok(auth) => auth,
                Err(SessionError::Invalid) => {
                    self.clear()?;
                    StoredAuth::default()
                }
                Err(error) => return Err(error),
            },
            None => StoredAuth::default(),
        };
        auth.session = auth.session.filter(|snapshot| snapshot.server_verified);
        Ok(auth)
    }

    fn save(&self, snapshot: &SessionSnapshot) -> Result<(), SessionError> {
        self.save_auth(Some(snapshot), None)
    }

    fn save_auth(
        &self,
        snapshot: Option<&SessionSnapshot>,
        trust: Option<&TrustedDevice>,
    ) -> Result<(), SessionError> {
        if snapshot.is_none() && trust.is_none() {
            return self.clear();
        }
        let encoded = encode_stored_auth(snapshot, trust)?;
        let text = std::str::from_utf8(&encoded).map_err(|_| SessionError::Invalid)?;
        Self::mutate(Some(text))
    }

    fn clear(&self) -> Result<(), SessionError> {
        Self::mutate(None)
    }
}

pub struct AndroidPersonalCredentials;

impl AndroidPersonalCredentials {
    pub(crate) fn read(&self, entry: &str) -> Result<Option<String>, SessionError> {
        let bridge = BRIDGE.get().ok_or(SessionError::Transient)?;
        let mut env = bridge
            .vm
            .attach_current_thread()
            .map_err(|_| SessionError::Transient)?;
        let result = (|| -> jni::errors::Result<Option<String>> {
            let class = <&JClass>::from(bridge.class.as_obj());
            let entry = env.new_string(entry)?;
            let key = env
                .call_static_method(
                    class,
                    "readPersonal",
                    "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                    &[
                        JValue::Object(bridge.context.as_obj()),
                        JValue::Object(entry.as_ref()),
                    ],
                )?
                .l()?;
            if key.is_null() {
                return Ok(None);
            }
            let key = JString::from(key);
            let value: String = env.get_string(&key)?.into();
            Ok(Some(value))
        })();
        let _ = env.exception_clear();
        match result {
            Ok(Some(key)) if (1..=16384).contains(&key.len()) => Ok(Some(key)),
            Ok(None) => Ok(None),
            _ => Err(SessionError::Transient),
        }
    }

    pub fn has(&self, entry: &str) -> Result<bool, SessionError> {
        let bridge = BRIDGE.get().ok_or(SessionError::Transient)?;
        let mut env = bridge
            .vm
            .attach_current_thread()
            .map_err(|_| SessionError::Transient)?;
        let result = (|| -> jni::errors::Result<i32> {
            let class = <&JClass>::from(bridge.class.as_obj());
            let entry = env.new_string(entry)?;
            env.call_static_method(
                class,
                "hasPersonal",
                "(Landroid/content/Context;Ljava/lang/String;)I",
                &[
                    JValue::Object(bridge.context.as_obj()),
                    JValue::Object(entry.as_ref()),
                ],
            )?
            .i()
        })();
        let _ = env.exception_clear();
        match result {
            Ok(0) => Ok(false),
            Ok(1) => Ok(true),
            _ => Err(SessionError::Transient),
        }
    }

    pub fn put(&self, entry: &str, key: &str) -> Result<(), SessionError> {
        self.mutate(entry, Some(key))
    }

    pub fn delete(&self, entry: &str) -> Result<(), SessionError> {
        self.mutate(entry, None)
    }

    fn mutate(&self, entry: &str, key: Option<&str>) -> Result<(), SessionError> {
        let bridge = BRIDGE.get().ok_or(SessionError::Transient)?;
        let mut env = bridge
            .vm
            .attach_current_thread()
            .map_err(|_| SessionError::Transient)?;
        let result = (|| -> jni::errors::Result<bool> {
            let class = <&JClass>::from(bridge.class.as_obj());
            let entry = env.new_string(entry)?;
            let args = [
                JValue::Object(bridge.context.as_obj()),
                JValue::Object(entry.as_ref()),
            ];
            if let Some(key) = key {
                let text = env.new_string(key)?;
                env.call_static_method(
                    class,
                    "writePersonal",
                    "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Z",
                    &[
                        JValue::Object(bridge.context.as_obj()),
                        JValue::Object(entry.as_ref()),
                        JValue::Object(text.as_ref()),
                    ],
                )?
                .z()
            } else {
                env.call_static_method(
                    class,
                    "deletePersonal",
                    "(Landroid/content/Context;Ljava/lang/String;)Z",
                    &args,
                )?
                .z()
            }
        })();
        let _ = env.exception_clear();
        if matches!(result, Ok(true)) {
            Ok(())
        } else {
            Err(SessionError::Transient)
        }
    }
}
