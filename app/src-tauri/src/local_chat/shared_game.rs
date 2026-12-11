//! Device session bridge for the account-owned game service.
use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};
use t2_core::{
    providers::official_services::Service,
    role_assets::{shared, RoleAssets},
    DomainResult, T2Error,
};
use uuid::Uuid;

use super::{refresh, shared_personal, ChatAccount, RoleIdentity};

pub(super) const UNAVAILABLE: &str = "账号存档暂不可用";

pub(super) fn client() -> DomainResult<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(12))
                .build()
                .ok()
        })
        .as_ref()
        .ok_or(T2Error::LocalStorage(UNAVAILABLE))
}

pub(super) async fn request<T: DeserializeOwned>(
    chat: &ChatAccount,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> DomainResult<T> {
    let opening = chat.current()?;
    request_for_session(&chat.session, opening, method, path, body).await
}

pub(crate) async fn request_for_session<T: DeserializeOwned>(
    session: &std::sync::Arc<crate::native_session::NativeSession>,
    opening: crate::native_session::SessionSnapshot,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> DomainResult<T> {
    request_service(
        session,
        opening,
        Service::Game,
        method,
        &format!("/api/game/v1/{path}"),
        body,
    )
    .await
}

pub(super) async fn account_data(chat: &ChatAccount) -> DomainResult<Value> {
    request_service(
        &chat.session,
        chat.current()?,
        Service::Account,
        Method::GET,
        "/api/account/data",
        None,
    )
    .await
}

async fn request_service<T: DeserializeOwned>(
    session: &std::sync::Arc<crate::native_session::NativeSession>,
    opening: crate::native_session::SessionSnapshot,
    service: Service,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> DomainResult<T> {
    let current = || {
        session
            .verified_status_for(&opening)
            .map_err(|_| T2Error::LocalSessionChanged)?
            .1
            .ok_or(T2Error::LocalSessionChanged)
    };
    current()?;
    let origin = crate::native_auth::official_origin(&opening.scope.backend, service)
        .await
        .map_err(|_| T2Error::LocalStorage(UNAVAILABLE))?;
    let endpoint = format!("{origin}{path}");
    let send = |state: &crate::native_session::SessionSnapshot| {
        let request = client()?
            .request(method.clone(), &endpoint)
            .bearer_auth(&state.tokens.access_token);
        let request = if path.ends_with("/avatar-crops") || path.ends_with("/role-card-imports") {
            request.timeout(Duration::from_secs(36))
        } else {
            request
        };
        Ok::<_, T2Error>(if let Some(body) = body {
            request.json(body)
        } else {
            request
        })
    };
    let unavailable = |_| T2Error::LocalStorage(UNAVAILABLE);
    let mut response = send(&opening)?.send().await.map_err(unavailable)?;
    if response.status() == StatusCode::UNAUTHORIZED {
        let next = refresh(session.clone(), opening.clone())
            .await
            .map_err(|_| T2Error::LocalSessionChanged)?;
        response = send(&next)?.send().await.map_err(unavailable)?;
    }
    current()?;
    match response.status() {
        StatusCode::UNAUTHORIZED => return Err(T2Error::LocalSessionChanged),
        StatusCode::FORBIDDEN => {
            if path.ends_with("/regenerate") {
                let data = response.json::<Value>().await.unwrap_or(Value::Null);
                if data["msg"] == "device_chat_session_required" {
                    return Err(T2Error::LocalStorage(shared_personal::WRONG_DEVICE));
                }
            }
            return Err(T2Error::LocalAccountRestricted);
        }
        StatusCode::BAD_REQUEST if path.ends_with("/recall-rebuild") => {
            return Err(T2Error::Validation("请先启用混合或仅语义检索".into()))
        }
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
            if path.ends_with("/messages") =>
        {
            let data = response.json::<Value>().await.unwrap_or(Value::Null);
            return Err(T2Error::LocalStorage(if data["msg"] == "CHAT-3010" {
                "CHAT-3010"
            } else {
                "SHARED_SEND_REJECTED"
            }));
        }
        StatusCode::NOT_FOUND => return Err(T2Error::NotFound("shared game resource".into())),
        StatusCode::PAYLOAD_TOO_LARGE => return Err(T2Error::LocalPayloadTooLarge),
        StatusCode::CONFLICT => {
            let error = response.json::<Value>().await.unwrap_or(Value::Null);
            if error["msg"] == "avatar_busy" {
                return Err(T2Error::LocalStorage("头像任务正在处理，请稍后再试"));
            }
            return Err(T2Error::LocalRoleConflict);
        }
        status if !status.is_success() => return Err(T2Error::LocalStorage(UNAVAILABLE)),
        _ => {}
    }
    #[derive(serde::Deserialize)]
    struct Envelope<T> {
        data: T,
    }
    let data = response
        .json::<Envelope<T>>()
        .await
        .map_err(unavailable)?
        .data;
    current()?;
    Ok(data)
}

fn shared_contact(
    db: &rusqlite::Connection,
    owner: &str,
    role: Uuid,
    message: &Value,
) -> DomainResult<Option<Value>> {
    use rusqlite::OptionalExtension;
    let Some(expiry) = message["notice_expires_at"].as_i64() else {
        return Ok(None);
    };
    let Some(local) = shared::local_role(db, owner, role)? else {
        return Ok(None);
    };
    let Some(cursor) = message["cursor"].as_i64() else {
        return Ok(None);
    };
    let contact = db.query_row(
        "SELECT cache.history_id, chapter.id, chapter.lineage_id, history.message
         FROM shared_message_cache cache JOIN chat_history history ON history.id=cache.history_id
         JOIN chat_chapter chapter ON chapter.id=history.chapter_id AND chapter.user_id=cache.owner_user_id
         WHERE cache.owner_user_id=?1 AND cache.role_id=?2 AND cache.message_cursor=?3
           AND cache.part=0 AND chapter.active_marker='active' AND chapter.lineage_id IS NOT NULL",
        rusqlite::params![owner, local, cursor],
        |row| Ok(json!({"roleId":local,"historyId":row.get::<_,i64>(0)?,"chapterId":row.get::<_,i64>(1)?,
            "lineageId":row.get::<_,String>(2)?,"body":row.get::<_,String>(3)?,"expiresAt":expiry})),
    ).optional()?;
    Ok(contact)
}

pub(super) async fn sync(chat: &ChatAccount) -> DomainResult<()> {
    for _ in 0..16 {
        let previous = chat.read(shared::position)?;
        let (next, roles, messages, more) = if let Some(previous) = previous {
            let changes: shared::AccountChanges = request(
                chat,
                Method::GET,
                &format!("account/changes?after={previous}"),
                None,
            )
            .await?;
            let mut expected = previous;
            let mut roles = Vec::new();
            let mut messages = Vec::new();
            for change in changes.changes {
                expected += 1;
                if change.position != expected {
                    return Err(T2Error::LocalStorage("invalid shared game position"));
                }
                match change.kind.as_str() {
                    "role" => roles.push(
                        change
                            .role
                            .filter(|role| role["role_id"] == json!(change.role_id))
                            .ok_or(T2Error::LocalStorage("invalid shared role update"))?,
                    ),
                    "message" => {
                        let message = change
                            .message
                            .filter(|message| message["cursor"].as_i64() == change.message_cursor)
                            .ok_or(T2Error::LocalStorage("invalid shared message update"))?;
                        messages.push((change.role_id, message));
                    }
                    _ => return Err(T2Error::LocalStorage("invalid shared game change")),
                }
            }
            if changes.position != expected {
                return Err(T2Error::LocalStorage("invalid shared game position"));
            }
            (changes.position, roles, messages, changes.has_more)
        } else {
            let snapshot: shared::AccountSnapshot =
                request(chat, Method::GET, "account/snapshot", None).await?;
            let messages = snapshot_messages(chat, &snapshot.roles).await?;
            let mut roles = snapshot.roles;
            roles.extend(snapshot.deleted_roles.into_iter().map(|role| json!({"role_id":role,"deleted":true})));
            (snapshot.position, roles, messages, false)
        };
        let assets = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp);
        let applied = chat.write(|tx| {
            if !shared::advance(tx, previous, next)? {
                return Ok(None);
            }
            let mut content_roles = Vec::new();
            let mut roles_changed = false;
            for role in &roles {
                let remote: Uuid = serde_json::from_value(role["role_id"].clone())?;
                if role["deleted"] == true {
                    roles_changed |= assets.apply_shared_deletion(tx, remote)?;
                    continue;
                }
                let local = shared::local_role(tx, chat.owner(), remote)?;
                let previous_role = local.map(|id| shared::cached_role(tx, chat.owner(), id)).transpose()?;
                if previous_role.as_ref() == Some(role) {
                    continue;
                }
                shared::apply_role(tx, chat.owner(), role)?;
                if previous.is_none() && role["message_head"].is_number() {
                    if let Some(id)=shared::local_role(tx,chat.owner(),remote)? {
                        tx.execute("INSERT OR IGNORE INTO shared_rich_history_backfill(owner_user_id,role_id,cursor) VALUES(?1,?2,-1)",
                            rusqlite::params![chat.owner(),id])?;
                    }
                }
                if let (Some(id), Some(previous_role)) = (local, previous_role) {
                    if ["profile_revision","grant_revision","media_revision","archived_at","timezone"]
                        .iter().any(|key| previous_role[*key] != role[*key])
                    {
                        roles_changed = true;
                    }
                    if previous_role["timeline_version"] != role["timeline_version"]
                        || previous_role["capability_revision"] != role["capability_revision"]
                        || previous_role["background_enabled"] != role["background_enabled"]
                        || previous_role["timezone"] != role["timezone"]
                    {
                        tx.execute(
                            "DELETE FROM shared_content_cache WHERE owner_user_id=?1 AND role_id=?2 AND resource NOT LIKE '%/relationship-policy'",
                            rusqlite::params![chat.owner(), id],
                        )?;
                        if !content_roles.contains(&id) {
                            content_roles.push(id);
                        }
                    }
                } else {
                    roles_changed = true;
                }
            }
            let mut contacts = Vec::new();
            for (role, message) in &messages {
                shared::apply_message(tx, chat.owner(), *role, message)?;
                if cfg!(any(target_os = "macos", target_os = "windows")) && previous.is_some() {
                    contacts.extend(shared_contact(tx, chat.owner(), *role, message)?);
                }
            }
            Ok(Some((roles_changed,content_roles,contacts)))
        })?;
        if let Some((roles_changed, content_roles, contacts)) = applied {
            let _ = assets.prune_deleted_media();
            if previous != Some(next) {
                use tauri::Emitter;
                let _ = chat.app.emit(
                    "t2-shared-game-updated",
                    json!({"generation": chat.identity.generation,"rolesChanged":roles_changed,
                        "messagesChanged":!messages.is_empty(),"contentRoles":content_roles,"contacts":contacts}),
                );
            }
            if !more {
                return Ok(());
            }
        }
    }
    Err(T2Error::LocalStorage("shared game sync needs another page"))
}

async fn snapshot_messages(
    chat: &ChatAccount,
    roles: &[Value],
) -> DomainResult<Vec<(Uuid, Value)>> {
    #[derive(serde::Deserialize)]
    struct Page {
        messages: Vec<Value>,
        next_cursor: i64,
    }
    let mut messages = Vec::new();
    for role in roles {
        let role_id: Uuid = serde_json::from_value(role["role_id"].clone())?;
        let head = role["message_head"]
            .as_i64()
            .ok_or(T2Error::LocalStorage("invalid shared role head"))?;
        let mut after = 0;
        while after < head {
            let page: Page = request(
                chat,
                Method::GET,
                &format!("roles/{role_id}/messages?after={after}"),
                None,
            )
            .await?;
            if page.next_cursor <= after {
                return Err(T2Error::LocalStorage("shared message snapshot incomplete"));
            }
            after = page.next_cursor;
            messages.extend(
                page.messages
                    .into_iter()
                    .filter(|row| row["cursor"].as_i64().is_some_and(|cursor| cursor <= head))
                    .map(|row| (role_id, row)),
            );
        }
    }
    Ok(messages)
}

pub(super) async fn backfill_history(chat: &ChatAccount) -> DomainResult<()> {
    let roles=chat.read(|db| {
        let mut query=db.prepare("SELECT role.role_id,role.card_id,coalesce(progress.cursor,0)
            FROM role_character role JOIN shared_role_cache cache USING(owner_user_id,role_id)
            LEFT JOIN shared_rich_history_backfill progress USING(owner_user_id,role_id)
            WHERE role.owner_user_id=?1 AND role.archived_at IS NULL AND coalesce(progress.cursor,0)>=0
            ORDER BY progress.cursor NULLS FIRST,role.role_id LIMIT 4")?;
        let rows=query.query_map([chat.owner()],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,String>(1)?,row.get::<_,i64>(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })?;
    for (role, remote, after) in roles {
        let uuid = Uuid::parse_str(&remote).map_err(|_| T2Error::LocalRoleConflict)?;
        let page: Value = match request(
            chat,
            Method::GET,
            &format!("roles/{remote}/messages?after={after}"),
            None,
        )
        .await
        {
            Ok(page) => page,
            Err(T2Error::NotFound(_)) => continue,
            Err(error) => return Err(error),
        };
        let rows = page["messages"]
            .as_array()
            .ok_or(T2Error::LocalStorage(UNAVAILABLE))?;
        let next = rows
            .last()
            .and_then(|row| row["cursor"].as_i64())
            .filter(|cursor| *cursor > after)
            .unwrap_or(-1);
        chat.write(|db| {
            if shared::local_role(db,chat.owner(),uuid)?!=Some(role) { return Ok(()); }
            for row in rows {
                shared::apply_message(db,chat.owner(),uuid,row)?;
            }
            db.execute("INSERT INTO shared_rich_history_backfill(owner_user_id,role_id,cursor) VALUES(?1,?2,?3)
                ON CONFLICT(owner_user_id,role_id) DO UPDATE SET cursor=excluded.cursor
                WHERE shared_rich_history_backfill.cursor=?4",rusqlite::params![chat.owner(),role,next,after])?;
            Ok(())
        })?;
        if !rows.is_empty() {
            use tauri::Emitter;
            let _ = chat.app.emit(
                "t2-shared-game-updated",
                json!({"generation":chat.identity.generation,
                "rolesChanged":false,"messagesChanged":true,"contentRoles":[],"contacts":[]}),
            );
        }
    }
    Ok(())
}

pub(super) async fn history(chat: &ChatAccount, input: &Value) -> DomainResult<Value> {
    let mut query = input.clone();
    let read = |query: &Value| {
        chat.read(|db| {
            let mut rows = t2_core::storage::local_chat::history(db, chat.owner(), query)?;
            shared::annotate_history(db, chat.owner(), &mut rows)?;
            Ok(rows)
        })
    };
    let Some(role) = input["role_id"].as_i64() else {
        return read(input);
    };
    let fetch = |cursor, part| fetch_quote(chat, role, cursor, part);
    let id = match (input["reply_cursor"].as_i64(), input["reply_part"].as_i64()) {
        (Some(cursor), Some(part)) if cursor > 0 && part >= 0 => fetch(cursor, part)
            .await?
            .ok_or(T2Error::LocalStorage("CHAT-3010"))?,
        (None, None) => {
            let rows = read(input)?;
            let mut resolved = false;
            for quote in rows
                .as_array()
                .into_iter()
                .flatten()
                .map(|row| &row["reply_to"])
                .filter(|quote| quote.is_object() && quote["id"].is_null())
                .take(2)
            {
                let (Some(cursor), Some(part)) = (quote["cursor"].as_i64(), quote["part"].as_i64())
                else {
                    continue;
                };
                match fetch(cursor, part).await {
                    Ok(Some(_)) => resolved = true,
                    Err(T2Error::LocalSessionChanged) => return Err(T2Error::LocalSessionChanged),
                    _ => {}
                }
            }
            return if resolved { read(input) } else { Ok(rows) };
        }
        _ => return Err(T2Error::LocalStorage("CHAT-3010")),
    };
    query["around_id"] = json!(id);
    read(&query)
}

async fn fetch_quote(
    chat: &ChatAccount,
    role: i64,
    cursor: i64,
    part: i64,
) -> DomainResult<Option<i64>> {
    let existing = chat.read(|db| shared::history_id(db, chat.owner(), role, cursor, part))?;
    if existing.is_some() {
        return Ok(existing);
    }
    let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), role))?;
    let remote: Uuid = serde_json::from_value(snapshot["role_id"].clone())?;
    let page: Value = request(
        chat,
        Method::GET,
        &format!("roles/{remote}/messages?from={cursor}"),
        None,
    )
    .await?;
    let Some(exact) = page["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|row| row["cursor"] == cursor && row["role_id"] == json!(remote))
    else {
        return Ok(None);
    };
    if !exact["segments"].as_array().is_some_and(|segments| {
        usize::try_from(part)
            .ok()
            .is_some_and(|part| part < segments.len())
    }) {
        return Ok(None);
    }
    chat.write(|db| {
        shared::apply_message(db, chat.owner(), remote, exact)?;
        shared::history_id(db, chat.owner(), role, cursor, part)
    })
}

pub(crate) async fn list_roles(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    match sync(&chat).await {
        Ok(()) | Err(T2Error::LocalStorage(UNAVAILABLE)) => {}
        Err(error) => return Err(super::wire_error(error)),
    }
    let mut roles = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp)
        .list_shared_roles()
        .map_err(super::wire_error)?;
    for role in roles.as_array_mut().into_iter().flatten() {
        if let Some(id) = role["role_id"].as_i64() {
            if let Ok(previews) = cache_previews(&chat, id, None).await {
                if let Some(thumbnail) = previews.thumbnail {
                    role["avatar_url"] = json!(thumbnail);
                    if let Some(portrait) = previews.portrait {
                        role["portrait_url"] = json!(portrait);
                    }
                }
            }
        }
    }
    chat.current().map_err(super::wire_error)?;
    Ok(json!({"code":200,"msg":"操作成功","data":roles}))
}

pub(super) async fn create_workshop(chat: &ChatAccount, payload: &Value) -> DomainResult<Value> {
    let mut registration = shared::workshop_registration(chat.owner(), payload)?;
    let references = super::shared_role_reference::for_registration(chat, payload).await?;
    if !references.is_empty() {
        registration["references"] = json!(references);
    }
    let result: Value = request(chat, Method::POST, "roles", Some(&registration)).await?;
    let role: Uuid = serde_json::from_value(result["role_id"].clone())?;
    if let Some(ids) = payload["user_sticker_ids"].as_array() {
        super::shared_media::derive_stickers(chat, role, ids).await?;
    }
    sync(chat).await?;
    let character_id = chat
        .read(|db| shared::local_role(db, chat.owner(), role))?
        .ok_or_else(|| T2Error::NotFound("shared game role".into()))?;
    let mut avatar_start_unconfirmed = false;
    let avatar_task = if payload["generate_avatar"] == true {
        let request = uuid::Builder::from_custom_bytes(*role.as_bytes()).into_uuid();
        match start_avatar(chat, character_id, request).await {
            Ok(task) => task,
            Err(T2Error::LocalSessionChanged) => return Err(T2Error::LocalSessionChanged),
            Err(_) => {
                avatar_start_unconfirmed = true;
                Value::Null
            }
        }
    } else {
        Value::Null
    };
    let data = json!({"character_id":character_id,"name":registration["name"],"avatar_task":avatar_task,
               "avatar_start_unconfirmed":avatar_start_unconfirmed});
    Ok(json!({"code":200,"data":{"status":"ok","data":data},"trace_id":null}))
}

async fn start_avatar(chat: &ChatAccount, id: i64, request_id: Uuid) -> DomainResult<Value> {
    let role = chat.read(|db| shared::cached_role(db, chat.owner(), id))?;
    let remote: Uuid = serde_json::from_value(role["role_id"].clone())?;
    let body = json!({"request_id":request_id,"media_revision":role["media_revision"],
                    "profile_revision":role["profile_revision"]});
    let mut response: Value = request(
        chat,
        Method::POST,
        &format!("roles/{remote}/avatar"),
        Some(&body),
    )
    .await?;
    response["role_id"] = json!(id);
    Ok(response)
}

pub(super) async fn avatar_operation(
    chat: &ChatAccount,
    operation: &str,
    payload: &Value,
) -> DomainResult<Value> {
    let values = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp).list_shared_roles()?;
    let role_id = payload["role_id"].as_i64().filter(|id| *id > 0);
    match operation {
        "workshop_avatar_start" | "workshop_avatar_start_raw" => {
            let id = role_id.ok_or_else(|| T2Error::Validation("invalid avatar role".into()))?;
            let response = start_avatar(chat, id, Uuid::new_v4()).await?;
            if operation == "workshop_avatar_start" {
                return Ok(
                    json!({"code":200,"data":{"status":"ok","data":response},"trace_id":null}),
                );
            }
            Ok(response)
        }
        "workshop_avatar_cancel" => {
            let request_id: Uuid = serde_json::from_value(payload["task_id"].clone())?;
            let mut response: Value = request(
                chat,
                Method::DELETE,
                &format!("avatar-jobs/{request_id}"),
                None,
            )
            .await?;
            super::shared_activity::cancelled_notice(&mut response);
            Ok(response)
        }
        "workshop_avatar_status" => {
            let mut statuses = Vec::new();
            for local in values
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|row| row["role_id"].as_i64())
            {
                if role_id.is_some_and(|id| id != local) {
                    continue;
                }
                let role = chat.read(|db| shared::cached_role(db, chat.owner(), local))?;
                let remote: Uuid = serde_json::from_value(role["role_id"].clone())?;
                let mut rows: Vec<Value> =
                    request(chat, Method::GET, &format!("roles/{remote}/avatar"), None).await?;
                for row in &mut rows {
                    row["role_id"] = json!(local);
                }
                statuses.extend(rows);
            }
            if statuses.iter().any(|row| row["state"] == "succeeded") {
                sync(chat).await?;
                for row in &mut statuses {
                    if row["state"] == "succeeded" {
                        if let Some(local) = row["role_id"].as_i64() {
                            row["avatar_url"] =
                                json!(cache_previews(chat, local, None).await?.thumbnail);
                        }
                    }
                }
            }
            Ok(json!(statuses))
        }
        _ => Err(T2Error::Validation(
            "unsupported shared avatar operation".into(),
        )),
    }
}

pub(super) struct DownloadedMedia {
    pub(super) bytes: Vec<u8>,
    pub(super) sha256: String,
    pub(super) media_type: String,
}

impl DownloadedMedia {
    fn parts(&self) -> (&[u8], &str, &str) {
        (&self.bytes, &self.sha256, &self.media_type)
    }
}

async fn download_media(
    chat: &ChatAccount,
    remote: Uuid,
    asset: Uuid,
    variant: &str,
) -> DomainResult<DownloadedMedia> {
    let limit = if variant == "original" {
        t2_core::MAX_IMAGE_BYTES
    } else {
        512 * 1024
    };
    download_link(
        chat,
        &format!("roles/{remote}/avatars/{asset}/{variant}"),
        limit,
    )
    .await
}

pub(super) async fn download_link(
    chat: &ChatAccount,
    path: &str,
    limit: usize,
) -> DomainResult<DownloadedMedia> {
    #[derive(serde::Deserialize)]
    struct Link {
        url: reqwest::Url,
        media_type: String,
        sha256: String,
        size: usize,
    }
    let link: Link = request(chat, Method::GET, path, None).await?;
    if link.url.scheme() != "https"
        || !link.url.username().is_empty()
        || link.url.password().is_some()
        || link.size == 0
        || link.size > limit
    {
        return Err(T2Error::LocalStorage("invalid shared avatar download"));
    }
    let mut response = client()?
        .get(link.url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| T2Error::LocalStorage(UNAVAILABLE))?;
    let mut bytes = Vec::with_capacity(link.size);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| T2Error::LocalStorage(UNAVAILABLE))?
    {
        if bytes.len().saturating_add(chunk.len()) > link.size {
            return Err(T2Error::LocalPayloadTooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    use sha2::{Digest, Sha256};
    if bytes.len() != link.size || format!("{:x}", Sha256::digest(&bytes)) != link.sha256 {
        return Err(T2Error::LocalStorage(UNAVAILABLE));
    }
    chat.current()?;
    Ok(DownloadedMedia {
        bytes,
        sha256: link.sha256,
        media_type: link.media_type,
    })
}

fn avatar_snapshot(
    chat: &ChatAccount,
    role: i64,
    expected: Option<Uuid>,
) -> DomainResult<Option<(Uuid, Uuid)>> {
    let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), role))?;
    let Some(media) = snapshot["avatar_asset_id"].as_str() else {
        return Ok(None);
    };
    let asset =
        Uuid::parse_str(media).map_err(|_| T2Error::LocalStorage("invalid shared avatar ID"))?;
    if expected.is_some_and(|expected| expected != asset) {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(Some((serde_json::from_value(snapshot["role_id"].clone())?, asset)))
}

async fn cache_previews(
    chat: &ChatAccount,
    role: i64,
    expected: Option<Uuid>,
) -> DomainResult<shared::AvatarPreviews> {
    let Some((remote, asset)) = avatar_snapshot(chat, role, expected)? else {
        return Ok(shared::AvatarPreviews::default());
    };
    let assets = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp);
    let previews = assets.shared_avatar_previews(role, asset)?;
    if previews.portrait.is_some() && previews.thumbnail.is_some() {
        return Ok(previews);
    }
    let (portrait, thumbnail) = tokio::try_join!(
        download_media(chat, remote, asset, "portrait"),
        download_media(chat, remote, asset, "thumbnail"),
    )?;
    chat.blocking(move |chat| {
        RoleAssets::new(&chat.database, &chat.gate, &chat.stamp).cache_shared_media_pair(
            role,
            asset,
            [portrait.parts(), thumbnail.parts()],
        )
    })
    .await?;
    assets.shared_avatar_previews(role, asset)
}

async fn cache_original(chat: &ChatAccount, role: i64, expected: Uuid) -> DomainResult<Option<String>> {
    let Some((remote, asset)) = avatar_snapshot(chat, role, Some(expected))? else {
        return Ok(None);
    };
    let assets = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp);
    if let Some(original) = assets.shared_avatar_original(role, asset)? {
        return Ok(Some(original));
    }
    let original = download_media(chat, remote, asset, "original").await?;
    chat.blocking(move |chat| {
        RoleAssets::new(&chat.database, &chat.gate, &chat.stamp).cache_shared_avatar_original(
            role,
            asset,
            &original.bytes,
            &original.sha256,
            &original.media_type,
        )
    })
    .await
    .map(Some)
}

pub(crate) async fn save_role_images(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    input: &Value,
) -> Result<Value, &'static str> {
    async fn save(chat: &ChatAccount, input: &Value) -> DomainResult<Value> {
        let invalid = || T2Error::Validation("invalid avatar crop".into());
        let role = input["role_id"]
            .as_i64()
            .filter(|id| *id > 0)
            .ok_or_else(invalid)?;
        let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), role))?;
        let remote: Uuid = serde_json::from_value(snapshot["role_id"].clone())?;
        let body = json!({
            "operation_id": input["operation_id"],
            "media_revision": input["media_revision"],
            "original_asset_id": input["original_asset_id"],
            "original": input["original"],
            "portrait": input["portrait"]["content"],
            "thumbnail": input["avatar"]["content"],
        });
        let saved: Value = request(
            chat,
            Method::PUT,
            &format!("roles/{remote}/avatar-crops"),
            Some(&body),
        )
        .await?;
        let asset: Uuid = serde_json::from_value(saved["asset_id"].clone())?;
        sync(chat).await?;
        let previews = cache_previews(chat, role, Some(asset)).await?;
        let avatar = previews.thumbnail.ok_or_else(invalid)?;
        let portrait = previews.portrait.ok_or_else(invalid)?;
        Ok(
            json!({"role_id":role,"media_revision":saved["media_revision"],
            "avatar_url":avatar,"portrait_url":portrait,"source_asset_id":input["original_asset_id"],
            "original_url":format!("t2-shared-original:{role}:{asset}"),"original_asset_id":asset}),
        )
    }

    let chat = ChatAccount::open(app, identity)?;
    save(&chat, input).await.map_err(|error| match error {
        T2Error::LocalRoleConflict => "ROLE_MEDIA_CHANGED",
        T2Error::LocalPayloadTooLarge => "图片超过上传大小限制",
        T2Error::LocalStorage(UNAVAILABLE) => "本次图片保存尚未确认，裁剪仍保留，可用原选区重试",
        other => super::wire_error(other),
    })
}

pub(crate) async fn role_detail(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    body: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    let role = body["role_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or(UNAVAILABLE)?;
    match sync(&chat).await {
        Ok(()) | Err(T2Error::LocalStorage(UNAVAILABLE)) => {}
        Err(error) => return Err(super::wire_error(error)),
    }
    let snapshot = chat
        .read(|db| shared::cached_role(db, chat.owner(), role))
        .map_err(role_read_error)?;
    let _ = cache_previews(&chat, role, None).await;
    let mut detail = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp)
        .role_config(role)
        .map_err(role_read_error)?;
    detail["shared"] = json!(true);
    if let Ok(references) = super::shared_role_reference::list(&chat, role).await {
        detail["visual_reference_urls"] = references["visual_reference_urls"].clone();
        detail["visual_reference_evidence"] = references["visual_reference_evidence"].clone();
    }
    if let Some(asset) = snapshot["avatar_asset_id"].as_str() {
        detail["original_url"] = json!(format!("t2-shared-original:{role}:{asset}"));
        detail["original_asset_id"] = json!(asset);
    }
    chat.read(|db| shared::cached_role(db, chat.owner(), role))
        .map_err(role_read_error)?;
    Ok(detail)
}

fn role_read_error(error: T2Error) -> &'static str {
    match error {
        T2Error::NotFound(_) => "SHARED_ROLE_UNAVAILABLE",
        error => super::wire_error(error),
    }
}

pub(crate) async fn read_original(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    reference: &str,
) -> Result<Value, &'static str> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let chat = ChatAccount::open(app, identity)?;
    let (role, asset) = reference
        .strip_prefix("t2-shared-original:")
        .and_then(|reference| reference.split_once(':'))
        .ok_or(UNAVAILABLE)?;
    let role = role.parse::<i64>().map_err(|_| UNAVAILABLE)?;
    let asset = Uuid::parse_str(asset).map_err(|_| UNAVAILABLE)?;
    let reference = cache_original(&chat, role, asset)
        .await
        .map_err(super::wire_error)?
        .ok_or(UNAVAILABLE)?;
    let assets = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp);
    let (mime, data) = assets.read_media(&reference).map_err(super::wire_error)?;
    // Another role or sticker can keep these bytes alive after this avatar changes.
    let current = assets.shared_avatar_original(role, asset).map_err(super::wire_error)?;
    if current.as_deref() != Some(reference.as_str()) {
        return Err(super::wire_error(T2Error::LocalRoleConflict));
    }
    chat.current().map_err(super::wire_error)?;
    Ok(json!({"mime_type":mime,"content":STANDARD.encode(data)}))
}

async fn flush_outbox(chat: &ChatAccount) -> DomainResult<()> {
    let current = chat.current()?.scope;
    let pending = chat.read(|conn| shared::pending_text(conn,chat.owner(),Some(&current.session_id)))?;
    for (id, role, operation, text, session, frozen) in pending {
        if session
            .as_ref()
            .is_some_and(|owner| owner != &current.session_id)
        {
            continue;
        }
        let body = frozen.unwrap_or_else(
            || json!({"request_id":operation,"text":text,"device_model":session.is_some()}),
        );
        let data: Value = match request(
            chat,
            Method::POST,
            &format!("roles/{role}/messages"),
            Some(&body),
        )
        .await
        {
            Ok(data) => data,
            Err(T2Error::LocalStorage(UNAVAILABLE)) => {
                chat.write(|db| {
                    db.execute("UPDATE shared_chat_outbox SET status='reconcile' WHERE owner_user_id=?1 AND id=?2 AND job_id IS NULL",
                        rusqlite::params![chat.owner(),id])?;
                    Ok(())
                })?;
                continue;
            }
            Err(
                error @ (T2Error::LocalStorage("CHAT-3010" | "SHARED_SEND_REJECTED")
                | T2Error::LocalRoleConflict
                | T2Error::LocalPayloadTooLarge
                | T2Error::LocalAccountRestricted
                | T2Error::NotFound(_)),
            ) => {
                chat.write(|db| {
                    db.execute("UPDATE shared_chat_outbox SET status='rejected',error_code=?3 WHERE owner_user_id=?1 AND id=?2 AND job_id IS NULL",
                        rusqlite::params![chat.owner(),id,super::wire_error(error)])?;
                    Ok(())
                })?;
                continue;
            }
            Err(error) => return Err(error),
        };
        let job: Uuid = serde_json::from_value(data["job_id"].clone())?;
        chat.write(|tx| {
            tx.execute(
                "UPDATE shared_chat_outbox SET job_id=?3,status='accepted',error_code=NULL WHERE owner_user_id=?1 AND id=?2 AND job_id IS NULL",
                rusqlite::params![chat.owner(),id,job.to_string()],
            )?;
            if session.is_some() {
                shared_personal::attach_job(tx,chat.owner(),operation,job)?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

pub(super) async fn send_text(chat: &ChatAccount, payload: &Value) -> DomainResult<Value> {
    let id = chat.write(|tx| {
        let (id, role, operation, added) = shared::enqueue_text(tx, chat.owner(), payload)?;
        if added {
            let personal=shared_personal::register(chat, tx, role, operation, None)?;
            tx.execute("UPDATE shared_chat_outbox SET payload_json=json_set(payload_json,'$.device_model',json(?3))
                WHERE owner_user_id=?1 AND id=?2",rusqlite::params![chat.owner(),id,if personal { "true" } else { "false" }])?;
        }
        Ok(id)
    })?;
    match flush_outbox(chat).await {
        Ok(()) => match sync(chat).await {
            Ok(()) | Err(T2Error::LocalStorage(UNAVAILABLE)) => {}
            Err(error) => return Err(error),
        },
        Err(T2Error::LocalStorage(UNAVAILABLE)) => {}
        Err(error) => return Err(error),
    }
    chat.read(|conn| shared::text_ack(conn, chat.owner(), id))
}

pub(super) async fn retry_reply(chat: &ChatAccount, payload: &Value) -> DomainResult<Value> {
    let attempt = chat.read(|db| shared::reply_retry(db, chat.owner(), payload))?;
    if shared_personal::is_personal(chat, attempt.job)? {
        shared_personal::retry(chat, &attempt).await?;
        return Ok(retry_ack(&attempt));
    }
    let result: DomainResult<Value> = request(
        chat,
        Method::POST,
        &format!("jobs/{}/regenerate", attempt.job),
        Some(&json!({"request_id":attempt.request})),
    )
    .await;
    let data = match result {
        Err(T2Error::LocalRoleConflict) => {
            let _ = sync(chat).await;
            return Err(T2Error::LocalRoleConflict);
        }
        result => result?,
    };
    if data["turn_request_id"] != json!(attempt.turn)
        || serde_json::from_value::<Uuid>(data["job_id"].clone()).is_err()
    {
        return Err(T2Error::LocalStorage(
            "invalid shared reply acknowledgement",
        ));
    }
    Ok(retry_ack(&attempt))
}

fn retry_ack(attempt: &shared::SharedReplyRetry) -> Value {
    json!({"phase":"queued","job_id":null,"role_id":attempt.role,
        "chapter_id":attempt.chapter,"user_message_id":attempt.message,
        "source_message_ids":[attempt.message],"selected_message_ids":[attempt.message],
        "skipped_message_ids":[],"burst_key":attempt.request,"generation_due_at":0,"reply_pending":false})
}

pub(super) async fn poll(chat: &ChatAccount) -> DomainResult<()> {
    sync(chat).await?;
    flush_outbox(chat).await?;
    shared_personal::poll(chat).await?;
    backfill_history(chat).await?;
    super::shared_media::refresh_inventories(chat).await
}

pub(crate) async fn edit_role(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    body: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    let id = body["role_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or("找不到当前共享角色")?;
    let before = chat
        .read(|conn| shared::cached_role(conn, chat.owner(), id))
        .map_err(role_read_error)?;
    let role: Uuid = serde_json::from_value(before["role_id"].clone()).map_err(|_| UNAVAILABLE)?;
        let mut profile = before["profile"].clone();
        for key in [
            "companion_name",
            "role_name_en",
            "source_work",
            "tags",
            "speech_pattern",
            "world_setting",
            "extra_rules",
            "summaries",
        ] {
            if let Some(value) = body.get(key) {
                profile[key] = value.clone();
            }
        }
        for (field, column) in [
            ("background", "role_background"),
            ("appearance", "role_appearance"),
        ] {
            if let Some(value) = body.get(column).or_else(|| body.get(field)) {
                profile[field] = value.clone();
            }
        }
        let mut edit = json!({"profile_revision":body["profile_revision"],
                              "name":body["role_name"],"profile":profile});
        if let Some(timezone) = body.get("role_timezone") {
            edit["timezone"] = if timezone.is_null() {
                json!({"mode":"follow"})
            } else {
                json!({"mode":"fixed","timezone":timezone})
            };
        }
        request::<Value>(
            &chat,
            Method::PUT,
            &format!("roles/{role}/profile"),
            Some(&edit),
        )
        .await.map_err(|error| match error {
        T2Error::LocalRoleConflict => "ROLE_PROFILE_CHANGED",
        error => role_read_error(error),
    })?;
    sync(&chat).await.map_err(super::wire_error)?;
    RoleAssets::new(&chat.database, &chat.gate, &chat.stamp)
        .role_config(id)
        .map_err(role_read_error)
}

pub(crate) async fn role_deletion(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    operation: &str,
    body: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    let invalid = "删除确认已失效，请关闭后重新打开";
    let (role, method, payload) = match operation {
        "prepare_role_deletion" => {
            let id = body["role_id"].as_i64().ok_or(invalid)?;
            let role = chat.read(|conn| shared::cached_role(conn, chat.owner(), id))
                .map_err(super::wire_error)?;
            let remote = serde_json::from_value(role["role_id"].clone()).map_err(|_| invalid)?;
            (remote, Method::POST, None)
        }
        "delete_role" | "cancel_role_deletion" => {
            let remote = serde_json::from_value::<Uuid>(body["remote_role"].clone()).map_err(|_| invalid)?;
            let confirmation = serde_json::from_value::<Uuid>(body["confirmation"].clone()).map_err(|_| invalid)?;
            let method = if operation == "delete_role" { Method::PUT } else { Method::DELETE };
            (remote, method, Some(json!({"confirmation":confirmation})))
        }
        _ => return Err(invalid),
    };
    let mut result: Value = request(&chat, method, &format!("roles/{role}/deletion"), payload.as_ref())
        .await
        .map_err(|error| match error {
            T2Error::LocalRoleConflict => invalid,
            error => super::wire_error(error),
        })?;
    if operation == "prepare_role_deletion" {
        result["remote_role"] = json!(role);
    } else if operation == "delete_role" {
        // A committed deletion cannot be rolled back if a device loses its connection during sync.
        let assets = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp);
        if chat.write(|tx| assets.apply_shared_deletion(tx, role)).map_err(super::wire_error)? {
            use tauri::Emitter;
            let _ = chat.app.emit(
                "t2-shared-game-updated",
                json!({"generation":chat.identity.generation,"rolesChanged":true,"messagesChanged":false}),
            );
        }
        let _ = assets.prune_deleted_media();
        let _ = sync(&chat).await;
    }
    Ok(result)
}

pub(crate) async fn export_card(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    body: &Value,
) -> Result<Value, &'static str> {
    async fn export(chat: &ChatAccount, id: i64) -> DomainResult<Value> {
        sync(chat).await?;
        let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), id))?;
        let role: Uuid = serde_json::from_value(snapshot["role_id"].clone())?;
        let seeds: Value = request(chat, Method::GET, &format!("roles/{role}/card-seeds"), None).await?;
        if !seeds["asset_id"].is_null() {
            let asset = serde_json::from_value(seeds["asset_id"].clone())?;
            cache_previews(chat, id, Some(asset))
                .await?
                .portrait
                .ok_or(T2Error::LocalStorage(UNAVAILABLE))?;
        }
        RoleAssets::new(&chat.database, &chat.gate, &chat.stamp).export_shared_card(id, &seeds)
    }
    let chat = ChatAccount::open(app, identity)?;
    let id = body["role_id"].as_i64().ok_or("找不到当前共享角色")?;
    export(&chat, id).await.map_err(super::wire_error)
}

pub(crate) async fn card_import(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    operation: &str,
    input: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    async fn run(chat: &ChatAccount, operation: &str, input: &Value) -> DomainResult<Value> {
        const INVALID: T2Error = T2Error::LocalStorage("角色卡格式无效");
        let action = if operation == "preview_card" {
            "preview"
        } else {
            input["action"].as_str().ok_or(INVALID)?
        };
        let (_, raw) =
            crate::local_game::decode_role_file(input, t2_core::role_assets::CARD_FILE_LIMIT)?;
        let action_owned = action.to_owned();
        let (mut preview, normalized, media) = tauri::async_runtime::spawn_blocking(move || {
            t2_core::role_assets::prepare_shared_card(&raw, &action_owned)
        })
        .await
        .map_err(|_| INVALID)??;
        let card: Uuid = serde_json::from_value(preview["card_id"].clone())?;
        if operation == "preview_card" {
            let mode = preview["interaction_mode"].as_str().ok_or(INVALID)?;
            let target: Value = match request(
                chat,
                Method::GET,
                &format!("role-card-imports/{card}?interaction_mode={mode}"),
                None,
            )
            .await
            {
                Ok(target) => target,
                Err(T2Error::LocalStorage(UNAVAILABLE)) => {
                    preview["allowed_actions"] = json!([]);
                    preview["can_overwrite"] = json!(false);
                    return Ok(preview);
                }
                Err(error) => return Err(error),
            };
            for key in [
                "target_state",
                "allowed_actions",
                "target_revision",
                "can_overwrite",
                "overwrite_reason",
                "existing_role",
            ] {
                preview[key] = target[key].clone();
            }
            if preview["existing_role"].is_object() {
                if target["archived_role"].is_object() {
                    chat.write(|db| {
                        shared::apply_archived_role(db, chat.owner(), &target["archived_role"])
                    })?;
                }
                preview["existing_role"]["role_id"] =
                    json!(chat.read(|db| shared::local_role(db, chat.owner(), card))?);
            }
            return Ok(preview);
        }
        let operation_id: Uuid =
            serde_json::from_value(input["operation_id"].clone()).map_err(|_| INVALID)?;
        let body = json!({"operation_id":operation_id,"action":action,"card_id":card,"target_revision":input["target_revision"],
            "normalized_card":normalized,"media":media});
        let submit = || request::<Value>(chat, Method::POST, "role-card-imports", Some(&body));
        let mut result = match submit().await {
            Err(T2Error::LocalStorage(UNAVAILABLE)) => submit().await?,
            result => result?,
        };
        let remote: Uuid = serde_json::from_value(result["role_id"].clone())?;
        sync(chat).await?;
        let role = chat
            .read(|db| shared::local_role(db, chat.owner(), remote))?
            .ok_or(T2Error::LocalRoleConflict)?;
        result["role_id"] = json!(role);
        Ok(result)
    }
    run(&chat, operation, input)
        .await
        .map_err(super::wire_error)
}

pub(crate) async fn relationship_policy(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    operation: &str,
    input: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    async fn run(chat: &ChatAccount, operation: &str, input: &Value) -> DomainResult<Value> {
        let id = input["role_id"]
            .as_i64()
            .ok_or(T2Error::LocalRoleConflict)?;
        let row = chat.read(|db| shared::cached_role(db, chat.owner(), id))?;
        let remote: Uuid = serde_json::from_value(row["role_id"].clone())?;
        let path = format!("roles/{remote}/relationship-policy");
        let mut result: Value = if operation == "enable_relationship_intimacy" {
            if input["allow_intimate_relationship"] != true {
                return Err(T2Error::LocalRoleConflict);
            }
            let revision:i64=chat.read(|db| {
                use rusqlite::OptionalExtension;
                Ok(db.query_row("SELECT revision FROM shared_content_cache WHERE owner_user_id=?1 AND role_id=?2 AND resource=?3",
                    rusqlite::params![chat.owner(),id,path],|row|row.get(0)).optional()?)
            })?.ok_or(T2Error::LocalRoleConflict)?;
            request(chat,Method::PUT,&format!("{path}/intimacy"),Some(&json!({
                "expected_lineage_id":input["expected_lineage_id"],"expected_boundary_version":input["expected_boundary_version"],
                "expected_profile_revision":revision,
            }))).await?
        } else {
            request(chat, Method::GET, &path, None).await?
        };
        let revision = result["profile_revision"]
            .as_i64()
            .ok_or(T2Error::LocalRoleConflict)?;
        chat.write(|db| {
            db.execute("INSERT INTO shared_content_cache(owner_user_id,role_id,resource,revision,snapshot)
                VALUES(?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,role_id,resource) DO UPDATE
                SET revision=excluded.revision,snapshot=excluded.snapshot WHERE revision<=excluded.revision",
                rusqlite::params![chat.owner(),id,path,revision,result.to_string()])?;
            Ok(())
        })?;
        result["role_id"] = json!(id);
        if operation == "enable_relationship_intimacy" {
            if let Err(error) = sync(chat).await {
                if matches!(error, T2Error::LocalSessionChanged) {
                    return Err(error);
                }
            }
        }
        Ok(result)
    }
    run(&chat, operation, input)
        .await
        .map_err(super::wire_error)
}

pub(crate) async fn cognition(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    operation: &str,
    body: &Value,
) -> Result<Value, &'static str> {
    async fn run(chat: &ChatAccount, id: i64, operation: &str, body: &Value) -> DomainResult<Value> {
        let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), id))?;
        let role: Uuid = serde_json::from_value(snapshot["role_id"].clone())?;
        let path = format!("roles/{role}/cognition");
        let op = match operation {
            "correct_cognition" => Some("correct"),
            "forget_cognition" => Some("forget"),
            "confirm_cognition_hypothesis" => Some("confirm_hypothesis"),
            "undo_cognition_action" => Some("undo"),
            _ => None,
        };
        let mut result: Value = if let Some(op) = op {
            let mut command = body.clone();
            command["operation"] = json!(op);
            request(chat, Method::PUT, &path, Some(&command)).await?
        } else {
            request(chat, Method::GET, &path, None).await?
        };
        if operation == "relationship_cognition_history" {
            return Ok(json!({"role_id":id,"items":result["belief_history"]}));
        }
        result["role_id"] = json!(id);
        Ok(result)
    }
    let chat = ChatAccount::open(app, identity)?;
    let id = body["role_id"].as_i64().ok_or("找不到当前共享角色")?;
    run(&chat, id, operation, body).await.map_err(|error| match error {
        T2Error::LocalRoleConflict => "COGNITION_CHANGED",
        other => super::wire_error(other),
    })
}

pub(crate) async fn developer(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    body: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    let id = body["role_id"].as_i64().ok_or("找不到当前共享角色")?;
    let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), id)).map_err(super::wire_error)?;
    let role: Uuid = serde_json::from_value(snapshot["role_id"].clone()).map_err(|_| UNAVAILABLE)?;
    let section = body["section"].as_str().filter(|section| matches!(*section,"personality"|"relationship"))
        .ok_or("找不到开发设置")?;
    let path = format!("roles/{role}/developer/{section}");
    let update = body.get("update").filter(|data| !data.is_null());
    let mut result: Value = request(&chat, if update.is_some(){Method::PUT}else{Method::GET}, &path, update)
        .await.map_err(|error| match error {
            T2Error::LocalRoleConflict => "DEVELOPER_SETTINGS_CHANGED",
            other => super::wire_error(other),
        })?;
    result["role_id"] = json!(id);
    Ok(result)
}
