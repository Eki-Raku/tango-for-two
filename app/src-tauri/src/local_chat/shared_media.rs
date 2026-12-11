use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Method;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use t2_core::{
    role_assets::{self, shared, RoleAssets},
    DomainResult, T2Error,
};
use uuid::Uuid;

use super::{
    shared_game::{client, download_link, request, UNAVAILABLE},
    ChatAccount, RoleIdentity,
};

const INVALID: T2Error = T2Error::LocalStorage("共享媒体参数无效");
const PHOTO_MIME: &str = "image/jpeg";

fn assets(chat: &ChatAccount) -> RoleAssets<'_> {
    RoleAssets::new(&chat.database, &chat.gate, &chat.stamp)
}

async fn put_signed(chat: &ChatAccount, ticket: &Value, bytes: Vec<u8>) -> DomainResult<()> {
    let url: reqwest::Url = serde_json::from_value(ticket["upload_url"].clone())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err(INVALID);
    }
    let headers = ticket["headers"].as_object().ok_or(INVALID)?;
    let mut put = client()?.put(url);
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("authorization") || name.eq_ignore_ascii_case("cookie") {
            return Err(INVALID);
        }
        put = put.header(name, value.as_str().ok_or(INVALID)?);
    }
    chat.current()?;
    put.header(reqwest::header::CONTENT_LENGTH, bytes.len())
        .body(bytes)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| T2Error::LocalStorage(UNAVAILABLE))?;
    chat.current()?;
    Ok(())
}

fn role(chat: &ChatAccount, input: &Value) -> DomainResult<Option<(i64, Uuid)>> {
    if input["role_id"].is_null() {
        return Ok(None);
    }
    let id = input["role_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or(INVALID)?;
    let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), id))?;
    if !snapshot["archived_at"].is_null() {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(Some((
        id,
        serde_json::from_value(snapshot["role_id"].clone())?,
    )))
}

pub(super) async fn upload_photo(chat: &ChatAccount, input: &Value) -> DomainResult<Value> {
    let (local, remote) = role(chat, input)?.ok_or(INVALID)?;
    let (_, file) = crate::local_game::decode_role_file(input, 5 * 1024 * 1024)?;
    let (bytes, width, height) =
        tauri::async_runtime::spawn_blocking(move || role_assets::prepare_shared_photo(&file))
            .await
            .map_err(|_| INVALID)??;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    let size = bytes.len();
    let asset = Uuid::new_v4();
    let path = format!("roles/{remote}/attachments/{asset}");
    let meta = json!({"media_type":PHOTO_MIME,"width":width,"height":height,"size":size});
    let ticket: Value = request(chat, Method::POST, &path, Some(&meta)).await?;
    if ticket["ready"] != true {
        put_signed(chat, &ticket, bytes.clone()).await?;
        let done: Value = request(chat, Method::PUT, &path, None).await?;
        if done["ready"] != true {
            return Err(T2Error::LocalStorage(UNAVAILABLE));
        }
    }
    let locator = format!("upload:{asset}");
    let url = chat.write(|db| {
        shared::register_private_media(db, chat.owner(), Some(local), &locator, None)
    })?;
    let key = url.trim_start_matches(role_assets::MEDIA_URL_PREFIX);
    assets(chat).cache_private_media(
        key,
        &locator,
        &bytes,
        &format!("{:x}", Sha256::digest(&bytes)),
        PHOTO_MIME,
    )?;
    Ok(
        json!({"id":0,"asset_url":url,"mime_type":PHOTO_MIME,"library_scope":"photo","size_bytes":size,"label":"照片"}),
    )
}

fn project_sticker(
    db: &rusqlite::Connection,
    owner: &str,
    scope: &str,
    role: Option<i64>,
    prefix: &str,
    item: &Value,
) -> DomainResult<Value> {
    let sticker: Uuid = serde_json::from_value(item["sticker_id"].clone())?;
    let asset: Uuid = serde_json::from_value(item["asset_id"].clone())?;
    let url = shared::register_private_media(
        db,
        owner,
        role,
        &format!("{prefix}/assets/{asset}/download"),
        None,
    )?;
    let key = url.trim_start_matches(role_assets::MEDIA_URL_PREFIX);
    let id:i64=db.query_row(
        "INSERT INTO shared_sticker_id(owner_user_id,scope,remote_sticker_id,media_key) VALUES(?1,?2,?3,?4)
         ON CONFLICT(owner_user_id,scope,remote_sticker_id) DO UPDATE SET active=1,media_key=excluded.media_key RETURNING id",
        params![owner,scope,sticker.to_string(),key],|row|row.get(0),
    )?;
    let mut projected = item.clone();
    projected["id"] = json!(shared::SHARED_STICKER_ID_BASE + id);
    projected["asset_url"] = json!(url);
    projected["library_scope"] = json!(if role.is_some() { "role" } else { "account" });
    Ok(projected)
}

async fn upload_sticker(
    chat: &ChatAccount,
    prefix: &str,
    revision: i64,
    label: &str,
    bytes: Vec<u8>,
    metadata: Option<&Value>,
) -> DomainResult<Value> {
    let mime = role_assets::shared_sticker_mime(&bytes)?;
    let sha = format!("{:x}", Sha256::digest(&bytes));
    let fingerprint = Sha256::digest(format!("{}:{prefix}:{sha}", chat.owner()));
    let mut id = [0; 16];
    id.copy_from_slice(&fingerprint[..16]);
    let id = uuid::Builder::from_custom_bytes(id).into_uuid();
    let path = format!("{prefix}/uploads/{id}");
    let mut body = json!({"label":label,"media_type":mime,"size":bytes.len(),"sha256":sha,"expected_revision":revision});
    if let Some(metadata) = metadata {
        for key in [
            "source_type",
            "emotion_key",
            "intent_key",
            "intensity",
            "usage_notes",
        ] {
            if let Some(value) = metadata.get(key) {
                body[key] = value.clone();
            }
        }
    }
    let mut ticket: Value = request(chat, Method::POST, &path, Some(&body)).await?;
    if ticket["ready"] != true {
        put_signed(chat, &ticket, bytes).await?;
        ticket = request(chat, Method::PUT, &path, Some(&body)).await?;
    }
    if ticket["ready"] != true || !ticket["item"].is_object() {
        return Err(T2Error::LocalStorage(UNAVAILABLE));
    }
    Ok(ticket)
}

pub(super) async fn derive_stickers(
    chat: &ChatAccount,
    target: Uuid,
    ids: &[Value],
) -> DomainResult<()> {
    if ids.is_empty() {
        return Ok(());
    }
    if ids.len() > 12
        || ids
            .iter()
            .enumerate()
            .any(|(index, id)| ids[..index].contains(id))
    {
        return Err(INVALID);
    }
    let account: Value = request(chat, Method::GET, "stickers", None).await?;
    let library = format!("roles/{target}/stickers");
    let inventory: Value = request(chat, Method::GET, &library, None).await?;
    let mut revision = inventory["revision"].as_i64().ok_or(INVALID)?;
    for id in ids {
        let remote = chat.read(|db| {
            shared::remote_sticker(db, chat.owner(), "account", id.as_i64().ok_or(INVALID)?)
        })?;
        let item = account["items"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|item| item["sticker_id"] == json!(remote))
            .ok_or(T2Error::NotFound("shared sticker".into()))?;
        let asset: Uuid = serde_json::from_value(item["asset_id"].clone())?;
        let downloaded = download_link(
            chat,
            &format!("stickers/assets/{asset}/download"),
            5 * 1024 * 1024,
        )
        .await?;
        let saved = upload_sticker(
            chat,
            &library,
            revision,
            item["label"].as_str().ok_or(INVALID)?,
            downloaded.bytes,
            Some(&json!({"source_type":"user_selected_workshop"})),
        )
        .await?;
        revision = saved["revision"].as_i64().ok_or(INVALID)?;
    }
    Ok(())
}

struct LocalSticker {
    id: i64,
    key: String,
    label: String,
    digest: String,
    mime: String,
    size: i64,
    metadata: Option<String>,
}

async fn adopt_stickers(
    chat: &ChatAccount,
    scope: &str,
    prefix: &str,
    role: Option<i64>,
    library: &mut Value,
) -> DomainResult<Vec<Value>> {
    let local=chat.read(|db| {
        let sql=if role.is_some() {
            "SELECT id,asset_url,label,content_sha256,mime_type,size_bytes,
                    json_object('source_type',source_type,'emotion_key',emotion_key,'intent_key',intent_key,
                        'intensity',intensity,'usage_notes',usage_notes) FROM role_sticker WHERE owner_user_id=?1 AND role_id=?2
             AND NOT EXISTS(SELECT 1 FROM shared_sticker_adoption a WHERE a.owner_user_id=?1
                  AND a.scope=?3 AND a.local_sticker_id=role_sticker.id AND a.sha256=role_sticker.content_sha256)
             ORDER BY display_order,id"
        } else {
            "SELECT id,asset_url,label,content_sha256,mime_type,size_bytes,NULL FROM user_sticker WHERE owner_user_id=?1 AND ?2 IS NULL
             AND NOT EXISTS(SELECT 1 FROM shared_sticker_adoption a WHERE a.owner_user_id=?1
                  AND a.scope=?3 AND a.local_sticker_id=user_sticker.id AND a.sha256=user_sticker.content_sha256)
             ORDER BY id"
        };
        let mut stmt=db.prepare(sql)?;
        let rows=stmt.query_map(params![chat.owner(),role,scope],|row|Ok(LocalSticker {
            id:row.get(0)?,key:row.get(1)?,label:row.get(2)?,digest:row.get(3)?,mime:row.get(4)?,size:row.get(5)?,metadata:row.get(6)?,
        }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })?;
    let mut pending = Vec::new();
    let mut uploads = 0;
    let mut revision = library["revision"].as_i64().ok_or(INVALID)?;
    let items = library["items"].as_array_mut().ok_or(INVALID)?;
    for legacy in local {
        let mut item = items
            .iter()
            .find(|item| item["sha256"] == legacy.digest)
            .cloned();
        if item.is_none() && uploads < 2 && items.len() < 48 {
            if let Ok((_, bytes)) = assets(chat).read_media(&legacy.key) {
                uploads += 1;
                let metadata = legacy
                    .metadata
                    .as_deref()
                    .map(serde_json::from_str::<Value>)
                    .transpose()?;
                match upload_sticker(
                    chat,
                    prefix,
                    revision,
                    &legacy.label,
                    bytes,
                    metadata.as_ref(),
                )
                .await
                {
                    Ok(saved) => {
                        revision = saved["revision"].as_i64().ok_or(INVALID)?;
                        items.push(saved["item"].clone());
                        item = Some(saved["item"].clone());
                    }
                    Err(T2Error::LocalSessionChanged) => return Err(T2Error::LocalSessionChanged),
                    Err(_) => {}
                }
            }
        }
        if let Some(item) = item {
            let remote = item["sticker_id"].as_str().ok_or(INVALID)?;
            chat.write(|db| {
                db.execute("INSERT INTO shared_sticker_adoption(owner_user_id,scope,local_sticker_id,sha256,remote_sticker_id)
                    VALUES(?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,scope,local_sticker_id)
                    DO UPDATE SET sha256=excluded.sha256,remote_sticker_id=excluded.remote_sticker_id",
                    params![chat.owner(),scope,legacy.id,legacy.digest,remote])?;
                Ok(())
            })?;
        } else {
            pending.push(json!({"id":legacy.id,"asset_url":legacy.key,"label":legacy.label,"mime_type":legacy.mime,
                "size_bytes":legacy.size,"library_scope":if role.is_some() { "role" } else { "account" },
                "sync_status":"pending"}));
        }
    }
    library["revision"] = json!(revision);
    Ok(pending)
}

fn reconcile_stickers(
    chat: &ChatAccount,
    scope: &str,
    prefix: &str,
    local: Option<i64>,
    library: &Value,
) -> DomainResult<Vec<Value>> {
    let revision = library["revision"].as_i64().ok_or(INVALID)?;
    let items = library["items"].as_array().ok_or(INVALID)?;
    let projected=chat.write(|db| {
        let updated=db.execute(
            "INSERT INTO shared_sticker_inventory(owner_user_id,scope,role_id,revision,checked_at)
             VALUES(?1,?2,?3,?4,unixepoch()) ON CONFLICT(owner_user_id,scope) DO UPDATE SET
             revision=excluded.revision,checked_at=excluded.checked_at WHERE revision<=excluded.revision",
            params![chat.owner(),scope,local,revision])?;
        if updated==0 {
            return Err(T2Error::LocalRoleConflict);
        }
        db.execute("UPDATE shared_sticker_id SET active=0 WHERE owner_user_id=?1 AND scope=?2",
            params![chat.owner(),scope])?;
        let result=items.iter().map(|item|project_sticker(db,chat.owner(),scope,local,prefix,item))
            .collect::<DomainResult<Vec<_>>>()?;
        db.execute("INSERT OR IGNORE INTO shared_local_media_cleanup(storage_key)
            SELECT media.storage_key FROM shared_private_media media JOIN shared_sticker_id item
            ON item.owner_user_id=media.owner_user_id AND item.media_key=media.media_key
            WHERE item.owner_user_id=?1 AND item.scope=?2 AND NOT item.active AND media.storage_key IS NOT NULL",
            params![chat.owner(),scope])?;
        db.execute("DELETE FROM shared_private_media WHERE owner_user_id=?1 AND media_key IN (
            SELECT media_key FROM shared_sticker_id WHERE owner_user_id=?1 AND scope=?2 AND NOT active)",
            params![chat.owner(),scope])?;
        Ok(result)
    })?;
    let _ = assets(chat).prune_deleted_media();
    Ok(projected)
}

pub(super) async fn refresh_inventories(chat: &ChatAccount) -> DomainResult<()> {
    let due = chat.write(|db| {
        let mut query = db.prepare(
            "UPDATE shared_sticker_inventory SET checked_at=unixepoch()
             WHERE owner_user_id=?1 AND scope IN (
                SELECT scope FROM shared_sticker_inventory
                WHERE owner_user_id=?1 AND checked_at<=unixepoch()-60 ORDER BY checked_at LIMIT 4)
             RETURNING scope,role_id,revision",
        )?;
        let due = query
            .query_map([chat.owner()], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(due)
    })?;
    for (scope, local, revision) in due {
        let prefix = if scope == "account" {
            "stickers".to_owned()
        } else {
            format!("roles/{scope}/stickers")
        };
        match request::<Value>(chat, Method::GET, &prefix, None).await {
            Ok(library)
                if library["revision"]
                    .as_i64()
                    .is_some_and(|next| next > revision) =>
            {
                if let Err(T2Error::LocalSessionChanged) =
                    reconcile_stickers(chat, &scope, &prefix, local, &library)
                {
                    return Err(T2Error::LocalSessionChanged);
                }
            }
            Err(T2Error::LocalSessionChanged) => return Err(T2Error::LocalSessionChanged),
            _ => {}
        }
    }
    Ok(())
}

async fn run_stickers(chat: &ChatAccount, operation: &str, input: &Value) -> DomainResult<Value> {
    let target = role(chat, input)?;
    let local = target.map(|(local, _)| local);
    let (scope, prefix) = target.map_or_else(
        || ("account".to_owned(), "stickers".to_owned()),
        |(_, remote)| (remote.to_string(), format!("roles/{remote}/stickers")),
    );
    let mut library: Value = request(chat, Method::GET, &prefix, None).await?;
    let revision = library["revision"].as_i64().ok_or(INVALID)?;
    let remote_id = |id| chat.read(|db| shared::remote_sticker(db, chat.owner(), &scope, id));
    match operation {
        "list_stickers" => {
            let pending = adopt_stickers(chat, &scope, &prefix, local, &mut library).await?;
            let mut items = reconcile_stickers(chat, &scope, &prefix, local, &library)?;
            items.extend(pending);
            Ok(json!(items))
        }
        "upload_sticker" => {
            let (name, bytes) = crate::local_game::decode_role_file(input, 5 * 1024 * 1024)?;
            let label: String = name.trim().chars().take(120).collect();
            let ticket = upload_sticker(
                chat,
                &prefix,
                revision,
                if label.is_empty() { "表情" } else { &label },
                bytes,
                None,
            )
            .await?;
            chat.write(|db| {
                project_sticker(db, chat.owner(), &scope, local, &prefix, &ticket["item"])
            })
        }
        "reorder_role_stickers" => {
            let ids = input["sticker_ids"]
                .as_array()
                .ok_or(INVALID)?
                .iter()
                .map(|id| remote_id(id.as_i64().ok_or(INVALID)?))
                .collect::<DomainResult<Vec<_>>>()?;
            request(
                chat,
                Method::PUT,
                &format!("{prefix}/order"),
                Some(&json!({"expected_revision":revision,"sticker_ids":ids})),
            )
            .await
        }
        "rename_sticker" | "delete_sticker" => {
            let local_id = input["sticker_id"].as_i64().ok_or(INVALID)?;
            let remote = remote_id(local_id)?;
            let deleted = operation == "delete_sticker";
            let result: Value = request(
                chat,
                if deleted { Method::DELETE } else { Method::PUT },
                &format!("{prefix}/{remote}"),
                Some(&json!({"expected_revision":revision,"label":input["label"]})),
            )
            .await?;
            if deleted {
                chat.write(|db| {
                    db.execute("UPDATE shared_sticker_id SET active=0 WHERE owner_user_id=?1 AND scope=?2 AND remote_sticker_id=?3",
                        params![chat.owner(),scope,remote.to_string()])?;
                    Ok(())
                })?;
                return Ok(result);
            }
            let mut updated = library["items"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|item| item["sticker_id"] == json!(remote))
                .cloned()
                .ok_or(INVALID)?;
            updated["label"] = input["label"].clone();
            chat.write(|db| project_sticker(db, chat.owner(), &scope, local, &prefix, &updated))
        }
        _ => Err(INVALID),
    }
}

pub(crate) async fn stickers(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    operation: &str,
    input: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    run_stickers(&chat, operation, input)
        .await
        .map_err(super::wire_error)
}

pub(crate) async fn read_media(
    app: &tauri::AppHandle,
    identity: RoleIdentity,
    key: &str,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(app, identity)?;
    async fn read(chat: &ChatAccount, key: &str) -> DomainResult<Value> {
        let key = key
            .strip_prefix(role_assets::MEDIA_URL_PREFIX)
            .unwrap_or(key);
        let mapped:Option<(String,Option<String>)>=chat.read(|db|Ok(db.query_row(
            "SELECT locator,storage_key FROM shared_private_media WHERE owner_user_id=?1 AND media_key=?2",
            params![chat.owner(),key],|row|Ok((row.get(0)?,row.get(1)?)),
        ).optional()?))?;
        if let Some((path, cached)) = mapped {
            if let Some((mime, bytes)) =
                cached.and_then(|digest| assets(chat).read_media(&digest).ok())
            {
                if path.contains("/attachments/") {
                    // A correction can revoke an otherwise valid cached download.
                    let _: Value = request(chat, Method::GET, &path, None).await?;
                }
                return Ok(json!({"mime_type":mime,"content":STANDARD.encode(bytes)}));
            }
            if path.starts_with("upload:") {
                return Err(INVALID);
            }
            let media = download_link(chat, &path, 8 * 1024 * 1024).await?;
            assets(chat).cache_private_media(
                key,
                &path,
                &media.bytes,
                &media.sha256,
                &media.media_type,
            )?;
            chat.current()?;
            return Ok(
                json!({"mime_type":media.media_type,"content":STANDARD.encode(media.bytes)}),
            );
        }
        let (mime, bytes) = assets(chat).read_media(key)?;
        Ok(json!({"mime_type":mime,"content":STANDARD.encode(bytes)}))
    }
    read(&chat, key).await.map_err(super::wire_error)
}
