//! Apply authoritative role rows to the existing native role and chapter read models.
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{
    field_text, invalid,
    media::PreparedMedia,
    missing,
    roles::{ensure_config, insert_role, patch_text, profile_column, BASE_VALUES},
    workshop::normalize_draft,
    RoleAssets,
};
use crate::DomainResult;

#[derive(Deserialize)]
pub struct AccountSnapshot {
    pub position: i64,
    pub roles: Vec<Value>,
    #[serde(default)]
    pub deleted_roles: Vec<Uuid>,
}

#[derive(Deserialize)]
pub struct AccountChanges {
    pub position: i64,
    pub changes: Vec<AccountChange>,
    pub has_more: bool,
}

#[derive(Deserialize)]
pub struct AccountChange {
    pub position: i64,
    pub role_id: Uuid,
    pub kind: String,
    pub role: Option<Value>,
    pub message_cursor: Option<i64>,
    pub message: Option<Value>,
}

pub fn chapter(db: &Connection, owner: &str, role: i64) -> DomainResult<i64> {
    Ok(db.query_row(
        "SELECT id FROM chat_chapter WHERE user_id=?1 AND role_id=?2 AND active_marker='active'",
        params![owner, role],
        |row| row.get(0),
    )?)
}

fn write_history(
    db: &Connection,
    owner: &str,
    role: i64,
    chapter: i64,
    sender: &str,
    kind: &str,
    text: &str,
    timestamp: f64,
) -> DomainResult<i64> {
    db.execute(
        "INSERT INTO chat_history(user_id,role_id,chapter_id,role,message,message_type,channel,timestamp,
             vector_status,memory_eligible,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,'chat',?7,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner,role,chapter,sender,text,kind,timestamp],
    )?;
    Ok(db.last_insert_rowid())
}

pub fn apply_message(
    db: &Connection,
    owner: &str,
    role: Uuid,
    message: &Value,
) -> DomainResult<()> {
    let Some(id) = local_role(db, owner, role)? else {
        return Ok(());
    };
    let cursor = message["cursor"]
        .as_i64()
        .filter(|cursor| *cursor > 0)
        .ok_or_else(|| invalid("invalid shared message cursor"))?;
    let request: Uuid = serde_json::from_value(message["request_id"].clone())?;
    let sender = match message["speaker"].as_str() {
        Some("player") => "user",
        Some("role") => "assistant",
        _ => return Err(invalid("invalid shared message speaker")),
    };
    let timestamp: jiff::Timestamp = serde_json::from_value(message["created_at"].clone())?;
    let timestamp = timestamp.as_millisecond() as f64 / 1000.0;
    let chapter_id = chapter(db, owner, id)?;
    let parts = message["segments"]
        .as_array()
        .ok_or_else(|| invalid("invalid shared message parts"))?;
    let main_part = if parts.len() == 2 && parts[0]["type"] == "action" {
        1
    } else {
        0
    };
    for (part, item) in parts.iter().enumerate() {
        let part = part as i64;
        let previous = history_id(db, owner, id, cursor, part)?;
        let mut sticker = None;
        let mut alias = None;
        let (kind, text) = match item["type"].as_str() {
            Some("text") => ("text", item["text"].as_str().unwrap_or_default()),
            Some("action") => ("action", item["text"].as_str().unwrap_or_default()),
            Some("photo" | "image") => {
                let assets = if item["type"] == "image" {
                    vec![item["attachment_id"].clone()]
                } else {
                    item["attachment_ids"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default()
                };
                let mut photos = Vec::new();
                for asset in assets {
                    let path = format!(
                        "roles/{role}/attachments/{}/download?cursor={cursor}",
                        serde_json::from_value::<Uuid>(asset)?
                    );
                    let url = register_private_media(db, owner, Some(id), &path, None)?;
                    photos.push(json!({"asset_url":url,"mime_type":""}));
                }
                if let Some(first) = photos.first() {
                    sticker = Some((
                        "role_sticker",
                        json!({"media_kind":"photo","photos":photos,
                        "asset_url":first["asset_url"],"mime_type":first["mime_type"]}),
                    ));
                }
                if item["type"] == "image" && part == 1 && parts[0]["type"] == "text" {
                    alias = history_id(db, owner, id, cursor, 0)?;
                }
                ("text", item["caption"].as_str().unwrap_or_default())
            }
            Some("sticker") => {
                let asset: Uuid = serde_json::from_value(item["asset_id"].clone())?;
                let prefix = item["asset_role_id"].as_str().map_or_else(
                    || "stickers".to_owned(),
                    |role| format!("roles/{role}/stickers"),
                );
                let path = format!(
                    "{prefix}/assets/{asset}/download?message_role_id={role}&cursor={cursor}"
                );
                let url = register_private_media(db, owner, Some(id), &path, None)?;
                let scope = if item["asset_role_id"].is_null() {
                    "user_sticker"
                } else {
                    "role_sticker"
                };
                sticker = Some((
                    scope,
                    json!({"asset_url":url,"mime_type":item["mime_type"],"label":item["label"]}),
                ));
                ("text", "")
            }
            _ => continue,
        };
        let history = match previous.or(alias) {
            Some(history) => history,
            None => write_history(db, owner, id, chapter_id, sender, kind, text, timestamp)?,
        };
        if let Some((sticker_type, metadata)) = sticker {
            db.execute(
                "UPDATE chat_history SET sticker_type=?2,sticker_metadata=?3 WHERE id=?1",
                params![history, sticker_type, serde_json::to_string(&metadata)?],
            )?;
        }
        if message["reply_on_part"].as_i64() == Some(part) {
            let mut reply = message["reply_to"].clone();
            if let (Some(target), Some(target_part)) =
                (reply["cursor"].as_i64(), reply["part"].as_i64())
            {
                reply["id"] = json!(history_id(db, owner, id, target, target_part)?);
                reply["role"] = json!(if reply["role"] == "player" {
                    "user"
                } else {
                    "assistant"
                });
                if !matches!(reply["message_type"].as_str(), Some("text" | "action")) {
                    reply["message_type"] = json!("text");
                }
                db.execute(
                    "UPDATE chat_history SET reply_to=?2 WHERE id=?1",
                    params![history, serde_json::to_string(&reply)?],
                )?;
            }
        }
        if sender == "user" && part == main_part {
            db.execute(
                "UPDATE shared_chat_outbox SET history_id=?4,status='accepted',error_code=NULL,
                    job_id=job_id WHERE owner_user_id=?1 AND role_id=?2 AND request_id=?3",
                params![owner, id, request.to_string(), history],
            )?;
        }
        if previous.is_none() {
            db.execute(
                "INSERT INTO shared_message_cache(owner_user_id,role_id,message_cursor,request_id,part,history_id)
                 VALUES(?1,?2,?3,?4,?5,?6)",
                params![owner,id,cursor,request.to_string(),part,history],
            )?;
        }
        db.execute(
            "UPDATE chat_history SET reply_to=json_set(reply_to,'$.id',?5)
             WHERE user_id=?1 AND role_id=?2 AND reply_to IS NOT NULL AND json_extract(reply_to,'$.id') IS NULL
               AND json_extract(reply_to,'$.cursor')=?3 AND json_extract(reply_to,'$.part')=?4",
            params![owner,id,cursor,part,history],
        )?;
    }
    if sender == "user" && !message["attempt"].is_null() {
        apply_chat_retry(db, owner, id, cursor, request, &message["attempt"])?;
    }
    Ok(())
}

pub fn history_id(
    db: &Connection,
    owner: &str,
    role: i64,
    cursor: i64,
    part: i64,
) -> DomainResult<Option<i64>> {
    Ok(db
        .query_row(
            "SELECT history_id FROM shared_message_cache
        WHERE owner_user_id=?1 AND role_id=?2 AND message_cursor=?3 AND part=?4",
            params![owner, role, cursor, part],
            |row| row.get(0),
        )
        .optional()?)
}

pub fn register_private_media(
    db: &Connection,
    owner: &str,
    role: Option<i64>,
    path: &str,
    storage: Option<&str>,
) -> DomainResult<String> {
    let key = format!("{:x}", Sha256::digest(path));
    db.execute(
        "INSERT INTO shared_private_media(owner_user_id,media_key,role_id,locator,storage_key)
                 VALUES(?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,media_key) DO NOTHING",
        params![owner, key, role, path, storage],
    )?;
    Ok(format!("{}{}", super::MEDIA_URL_PREFIX, key))
}

fn apply_chat_retry(
    db: &Connection,
    owner: &str,
    role: i64,
    cursor: i64,
    turn: Uuid,
    attempt: &Value,
) -> DomainResult<()> {
    if attempt["turn_request_id"] != json!(turn) {
        return Err(invalid("invalid shared reply turn"));
    }
    let job: Uuid = serde_json::from_value(attempt["job_id"].clone())?;
    let history_id: i64 = db.query_row(
        "SELECT history_id FROM shared_message_cache
         WHERE owner_user_id=?1 AND role_id=?2 AND message_cursor=?3
         ORDER BY part DESC LIMIT 1",
        params![owner, role, cursor],
        |row| row.get(0),
    )?;
    let retry = attempt["state"] == "failed" && attempt["can_regenerate"] == true;
    if !retry {
        db.execute(
            "DELETE FROM shared_chat_retry WHERE history_id=?1",
            [history_id],
        )?;
    } else {
        let job = job.to_string();
        db.execute(
            "DELETE FROM shared_chat_retry WHERE history_id=?1 AND job_id<>?2",
            params![history_id, job],
        )?;
        db.execute(
            "INSERT OR IGNORE INTO shared_chat_retry(history_id,job_id) VALUES(?1,?2)",
            params![history_id, job],
        )?;
    }
    Ok(())
}

pub struct SharedReplyRetry {
    pub role: i64,
    pub chapter: i64,
    pub message: i64,
    pub turn: Uuid,
    pub job: Uuid,
    pub request: Uuid,
}

pub fn reply_retry(
    db: &Connection,
    owner: &str,
    payload: &Value,
) -> DomainResult<SharedReplyRetry> {
    let role = super::positive(&payload["role_id"])?;
    let message = super::positive(&payload["retry_message_id"])?;
    let local_job = super::positive(&payload["retry_job_id"])?;
    let role_snapshot = cached_role(db, owner, role)?;
    let chapter = chapter(db, owner, role)?;
    if role_snapshot["archived_at"].is_string()
        || payload["chapter_id"]
            .as_i64()
            .is_some_and(|id| id != chapter)
    {
        return Err(crate::T2Error::LocalRoleConflict);
    }
    let (turn, job): (String, String) = db.query_row(
        "SELECT cached.request_id,retry.job_id FROM shared_chat_retry retry
         JOIN shared_message_cache cached USING(history_id)
         JOIN chat_history history ON history.id=cached.history_id
         WHERE cached.owner_user_id=?1 AND cached.role_id=?2 AND cached.history_id=?3 AND retry.id=?4
           AND history.chapter_id=?5 AND history.role='user'",
        params![owner, role, message, local_job, chapter],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?.ok_or(crate::T2Error::LocalRoleConflict)?;
    let request = operation_uuid("t2-shared-chat-retry", owner, &job)?;
    let parse =
        |value| Uuid::parse_str(value).map_err(|_| invalid("invalid shared reply identity"));
    Ok(SharedReplyRetry {
        role,
        chapter,
        message,
        turn: parse(&turn)?,
        job: parse(&job)?,
        request,
    })
}

pub fn enqueue_text(
    db: &Connection,
    owner: &str,
    payload: &Value,
) -> DomainResult<(i64, i64, Uuid, bool)> {
    let role_id = super::positive(&payload["role_id"])?;
    let role = cached_role(db, owner, role_id)?;
    let chapter_id = chapter(db, owner, role_id)?;
    if payload["chapter_id"]
        .as_i64()
        .is_some_and(|id| id != chapter_id)
        || !payload["retry_job_id"].is_null()
        || role["archived_at"].is_string()
    {
        return Err(crate::T2Error::LocalRoleConflict);
    }
    let operation = field_text(&payload["client_operation_id"], 128, true)?;
    let request = operation_uuid("t2-shared-chat", owner, &operation)?;
    let mut parts: Vec<Value>;
    if let Some(input) = payload["parts"].as_array() {
        parts = input.clone();
    } else if let Some(urls) = payload["photo_urls"].as_array() {
        let mut assets = Vec::new();
        for url in urls {
            let key = url
                .as_str()
                .and_then(|url| url.strip_prefix(super::MEDIA_URL_PREFIX))
                .ok_or_else(|| invalid("invalid uploaded photo"))?;
            let path: String=db.query_row(
                "SELECT locator FROM shared_private_media WHERE owner_user_id=?1 AND role_id=?2 AND media_key=?3 AND locator LIKE 'upload:%'",
                params![owner,role_id,key],|row|row.get(0),
            ).optional()?.ok_or_else(||invalid("invalid uploaded photo"))?;
            assets.push(
                Uuid::parse_str(path.trim_start_matches("upload:"))
                    .map_err(|_| invalid("invalid uploaded photo"))?,
            );
        }
        parts = vec![
            json!({"type":"photo","attachment_ids":assets,"caption":payload["user_input"].as_str().unwrap_or_default()}),
        ];
    } else if let Some((scope, sticker)) = payload["user_sticker_id"]
        .as_i64()
        .map(|id| ("account", id))
        .or_else(|| payload["sticker_id"].as_i64().map(|id| ("role", id)))
    {
        let scope = if scope == "role" {
            role["role_id"].as_str().ok_or_else(missing)?
        } else {
            scope
        };
        let id = remote_sticker(db, owner, scope, sticker)?;
        parts = vec![json!({"type":"sticker","sticker_id":id})];
    } else {
        parts = vec![
            json!({"type":payload["message_type"].as_str().unwrap_or("text"),"text":payload["user_input"]}),
        ];
    }
    match parts.as_slice() {
        [one]
            if matches!(
                one["type"].as_str(),
                Some("text" | "action" | "sticker" | "photo")
            ) => {}
        [one, two] if one["type"] == "action" && two["type"] == "text" => {}
        _ => return Err(invalid("invalid shared message parts")),
    }
    for part in &mut parts {
        match part["type"].as_str() {
            Some("text" | "action") => {
                if part["type"] == "action" && role["profile"]["interaction_mode"] != "scene" {
                    return Err(invalid("invalid scene action"));
                }
                let text = field_text(&part["text"], t2_rules::chat_input::PART_TEXT_LIMIT, true)?;
                *part = json!({"type":part["type"],"text":text});
            }
            Some("photo") => {
                let caption = field_text(&part["caption"], t2_rules::chat_input::PART_TEXT_LIMIT, false)?;
                let ids = part["attachment_ids"]
                    .as_array()
                    .ok_or_else(|| invalid("invalid gallery"))?;
                if !t2_rules::chat_input::valid_gallery(ids) {
                    return Err(invalid("invalid gallery"));
                }
                part["caption"] = json!(caption);
            }
            _ => {}
        }
    }
    let mut frozen = json!({"request_id":request,"parts":parts});
    if let Some(history) = payload["reply_to_id"].as_i64() {
        let (cursor,part):(i64,i64)=db.query_row(
            "SELECT message_cursor,part FROM shared_message_cache WHERE owner_user_id=?1 AND role_id=?2
             AND history_id=?3 ORDER BY part DESC LIMIT 1",
            params![owner,role_id,history],|row|Ok((row.get(0)?,row.get(1)?)),
        ).optional()?.ok_or(crate::T2Error::LocalStorage("CHAT-3010"))?;
        frozen["reply_to"] = json!({"cursor":cursor,"part":part});
        frozen["reply_on_part"] = json!(parts.len() - 1);
    }
    let body = parts
        .iter()
        .filter_map(|part| part["text"].as_str().or_else(|| part["caption"].as_str()))
        .collect::<Vec<_>>()
        .join("\n");
    let added=db.execute("INSERT INTO shared_chat_outbox(owner_user_id,request_id,client_operation_id,role_id,body,payload_json)
         VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(owner_user_id,request_id) DO NOTHING",
        params![owner,request.to_string(),operation,role_id,body,serde_json::to_string(&frozen)?])?;
    let (id,saved_role,saved_text,saved):(i64,i64,String,Option<String>)=db.query_row(
        "SELECT id,role_id,body,payload_json FROM shared_chat_outbox WHERE owner_user_id=?1 AND request_id=?2",
        params![owner,request.to_string()],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))?;
    let same = if let Some(saved) = saved {
        let mut saved: Value = serde_json::from_str(&saved)?;
        if let Some(fields) = saved.as_object_mut() {
            fields.remove("device_model");
        }
        saved == frozen
    } else {
        frozen["reply_to"].is_null()
            && parts.len() == 1
            && parts[0]["type"] == "text"
            && saved_text == body
    };
    if saved_role != role_id || !same {
        return Err(crate::T2Error::LocalRoleConflict);
    }
    Ok((id, role_id, request, added == 1))
}

pub const SHARED_STICKER_ID_BASE: i64 = 1_i64 << 40;

pub fn remote_sticker(db: &Connection, owner: &str, scope: &str, local: i64) -> DomainResult<Uuid> {
    let key: String=if local>SHARED_STICKER_ID_BASE {
        db.query_row(
            "SELECT remote_sticker_id FROM shared_sticker_id WHERE owner_user_id=?1 AND scope=?2 AND id=?3",
            params![owner,scope,local-SHARED_STICKER_ID_BASE],|row|row.get(0),
        ).optional()?
    } else {
        db.query_row(
            "SELECT remote_sticker_id FROM shared_sticker_adoption WHERE owner_user_id=?1 AND scope=?2 AND local_sticker_id=?3",
            params![owner,scope,local],|row|row.get(0),
        ).optional()?
    }.ok_or_else(missing)?;
    Uuid::parse_str(&key).map_err(|_| invalid("invalid shared sticker ID"))
}

pub fn pending_text(
    db: &Connection,
    owner: &str,
    auth_session: Option<&str>,
) -> DomainResult<Vec<(i64, Uuid, Uuid, String, Option<String>, Option<Value>)>> {
    let mut sql = db.prepare(
        "SELECT o.id, c.card_id, o.request_id, o.body, (
            SELECT p.auth_session FROM shared_personal_reply p WHERE p.owner_user_id=o.owner_user_id AND p.operation=o.request_id), o.payload_json
         FROM shared_chat_outbox o
         JOIN role_character c ON c.owner_user_id=o.owner_user_id AND c.role_id=o.role_id
         WHERE o.owner_user_id=?1 AND o.job_id IS NULL AND o.status IN ('pending','reconcile','accepted')
           AND c.archived_at IS NULL AND (?2 IS NULL OR NOT EXISTS(SELECT 1 FROM shared_personal_reply p
             WHERE p.owner_user_id=o.owner_user_id AND p.operation=o.request_id AND p.auth_session<>?2))
         ORDER BY o.id LIMIT 32",
    )?;
    let rows = sql.query_map(params![owner,auth_session], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
        ))
    })?;
    rows.map(|row| {
        let (id, role, request, text, personal, payload) = row?;
        let parse =
            |value: &str| Uuid::parse_str(value).map_err(|_| invalid("invalid shared outbox UUID"));
        Ok((
            id,
            parse(&role)?,
            parse(&request)?,
            text,
            personal,
            payload.as_deref().map(serde_json::from_str).transpose()?,
        ))
    })
    .collect()
}

pub fn text_ack(db: &Connection, owner: &str, id: i64) -> DomainResult<Value> {
    let (role, history, operation, request,status,error): (i64, Option<i64>, String, String,String,Option<String>) = db.query_row(
        "SELECT role_id,history_id,client_operation_id,request_id,status,error_code FROM shared_chat_outbox WHERE owner_user_id=?1 AND id=?2",
        params![owner,id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?)),
    )?;
    if status == "rejected" {
        return Err(match error.as_deref() {
            Some("CHAT-3010") => crate::T2Error::LocalStorage("CHAT-3010"),
            Some("COMMON-9006") => crate::T2Error::LocalRoleConflict,
            _ => crate::T2Error::LocalStorage("SHARED_SEND_REJECTED"),
        });
    }
    let mut statement=db.prepare("SELECT history_id FROM shared_message_cache WHERE owner_user_id=?1 AND role_id=?2 AND request_id=?3
        GROUP BY history_id ORDER BY min(part)")?;
    let source: Vec<i64> = statement
        .query_map(params![owner, role, request], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let accepted = status == "accepted";
    Ok(json!({"phase":"queued","job_id":accepted.then_some(id),"role_id":role,"chapter_id":chapter(db,owner,role)?,
        "user_message_id":history,"sync_status":status,"source_message_ids":source,"selected_message_ids":source,
        "skipped_message_ids":[],"burst_key":operation,"generation_due_at":0,"reply_pending":accepted}))

}

pub fn annotate_history(db: &Connection, owner: &str, history: &mut Value) -> DomainResult<()> {
    let mut lookup = db.prepare(
        "SELECT cached.message_cursor,cached.part,outbox.client_operation_id,retry.id FROM shared_message_cache cached
         LEFT JOIN shared_chat_outbox outbox ON outbox.owner_user_id=cached.owner_user_id AND outbox.role_id=cached.role_id AND outbox.request_id=cached.request_id
         LEFT JOIN shared_chat_retry retry ON retry.history_id=cached.history_id
         WHERE cached.owner_user_id=?1 AND cached.history_id=?2 ORDER BY cached.part DESC LIMIT 1",
    )?;
    for row in history.as_array_mut().into_iter().flatten() {
        let metadata: Option<(i64, i64, Option<String>, Option<i64>)> = lookup
            .query_row(params![owner, row["id"].as_i64()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .optional()?;
        if let Some((cursor, part, operation, retry)) = metadata {
            row["message_cursor"] = json!(cursor);
            row["message_part"] = json!(part);
            if row["role"] == "user" {
                if let Some(operation) = operation {
                    row["client_operation_id"] = json!(operation);
                }
                if let Some(retry) = retry {
                    row["job_id"] = json!(retry);
                    row["delivery_state"] = json!("failed");
                    row["reply_error_code"] = json!("SHARED_REPLY_FAILED");
                }
            }
        }
    }
    Ok(())
}

fn operation_uuid(kind: &str, owner: &str, token: &str) -> DomainResult<Uuid> {
    let digest = Sha256::digest(serde_json::to_vec(&json!([kind, owner, token]))?);
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    Ok(uuid::Builder::from_custom_bytes(bytes).into_uuid())
}

pub fn workshop_registration(owner: &str, payload: &Value) -> DomainResult<Value> {
    let token = field_text(&payload["creation_token"], 128, true)?;
    let role_id = operation_uuid("t2-shared-role", owner, &token)?;
    let card = normalize_draft(payload)?;
    let mut initial_memories = std::collections::BTreeMap::new();
    for (candidate, seed) in payload["selected_memories"]
        .as_array()
        .into_iter()
        .flatten()
        .zip(card.value["initial_memories"].as_array().into_iter().flatten())
    {
        let id = field_text(&candidate["id"], 128, true)?;
        let memory = json!({"source_id":id,"title":seed["title"],"content":seed["content"],"tags":seed["tags"]});
        if initial_memories.insert(id, memory).is_some() {
            return Err(invalid("duplicate workshop memory"));
        }
    }
    let initial_memories: Vec<_> = initial_memories.into_values().collect();
    Ok(json!({"role_id":role_id,"name":card.value["name"],"native_shared":true,
              "profile":card.shared_profile(),"initial_memories":initial_memories}))
}

pub fn position(db: &Connection) -> DomainResult<Option<i64>> {
    Ok(db
        .query_row(
            "SELECT position FROM shared_game_state WHERE slot=1",
            [],
            |row| row.get(0),
        )
        .optional()?)
}

pub fn advance(db: &Connection, previous: Option<i64>, next: i64) -> DomainResult<bool> {
    if position(db)? != previous {
        return Ok(false);
    }
    if next < previous.unwrap_or_default() {
        return Err(invalid("shared cursor moved backwards"));
    }
    db.execute(
        "INSERT INTO shared_game_state (slot, position) VALUES (1,?1)
         ON CONFLICT(slot) DO UPDATE SET position=excluded.position",
        [next],
    )?;
    Ok(true)
}

pub fn local_role(db: &Connection, owner: &str, role: Uuid) -> DomainResult<Option<i64>> {
    Ok(db.query_row(
        "SELECT c.role_id FROM role_character c JOIN shared_role_cache s USING(owner_user_id,role_id)
         WHERE c.owner_user_id=?1 AND c.card_id=?2 AND c.archived_at IS NULL",
        params![owner,role.to_string()], |row| row.get(0),
    ).optional()?)
}

pub fn cached_role(db: &Connection, owner: &str, role_id: i64) -> DomainResult<Value> {
    let row: Option<String> = db.query_row(
        "SELECT s.snapshot FROM shared_role_cache s JOIN role_character c USING(owner_user_id,role_id)
         WHERE s.owner_user_id=?1 AND s.role_id=?2 AND c.archived_at IS NULL",
        params![owner,role_id], |row| row.get(0),
    ).optional()?;
    Ok(serde_json::from_str(&row.ok_or_else(super::missing)?)?)
}

#[derive(Default)]
pub struct AvatarPreviews {
    pub portrait: Option<String>,
    pub thumbnail: Option<String>,
}

fn update_avatar_previews(
    db: &Connection,
    owner: &str,
    role: i64,
    portrait: Option<&str>,
    thumbnail: Option<&str>,
) -> DomainResult<()> {
    // The snapshot supplies the upstream revision. Downloading or evicting previews does not change it.
    db.execute(
        "UPDATE role_config SET portrait_url=?3, avatar_url=?4, updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND role_id=?2",
        params![owner, role, portrait, thumbnail],
    )?;
    Ok(())
}

impl RoleAssets<'_> {
    pub fn apply_shared_deletion(&self, tx: &Connection, remote: Uuid) -> DomainResult<bool> {
        let role = remote.to_string();
        let added = tx.execute("INSERT OR IGNORE INTO shared_deleted_role(role_id) VALUES(?1)", [&role])?;
        let local: Option<i64> = tx.query_row(
            "SELECT c.role_id FROM role_character c JOIN shared_role_cache s USING(owner_user_id,role_id)
             WHERE c.owner_user_id=?1 AND c.card_id=?2",
            params![self.owner(),role],
            |row| row.get(0),
        ).optional()?;
        if let Some(id) = local {
            tx.execute(
                "DELETE FROM shared_sticker_id WHERE owner_user_id=?1 AND scope=?2",
                params![self.owner(), role],
            )?;
            tx.execute(
                "DELETE FROM shared_sticker_adoption WHERE owner_user_id=?1 AND scope=?2",
                params![self.owner(), role],
            )?;
            tx.execute("INSERT OR IGNORE INTO shared_local_media_cleanup(storage_key)
                 SELECT storage_key FROM shared_private_media WHERE owner_user_id=?1 AND role_id=?2 AND storage_key IS NOT NULL",
                params![self.owner(),id])?;
            for key in self.purge_role(tx, id)? {
                tx.execute(
                    "INSERT OR IGNORE INTO shared_local_media_cleanup(storage_key) VALUES(?1)",
                    [key],
                )?;
            }
        }
        Ok(added == 1 || local.is_some())
    }

    pub fn prune_deleted_media(&self) -> DomainResult<()> {
        let keys: Vec<String> = self.db.read(self.gate, self.stamp, |db| {
            let mut query = db.prepare("SELECT storage_key FROM shared_local_media_cleanup LIMIT 64")?;
            let keys = query.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(keys)
        })?;
        if !keys.is_empty() {
            self.try_prune_media(&keys)?;
            self.db.write(self.gate, self.stamp, |tx| {
                for key in keys {
                    tx.execute("DELETE FROM shared_local_media_cleanup WHERE storage_key=?1", [key])?;
                }
                Ok(())
            })?;
        }
        Ok(())
    }
    pub fn cache_private_media(
        &self,
        key: &str,
        path: &str,
        bytes: &[u8],
        checksum: &str,
        mime: &str,
    ) -> DomainResult<()> {
        let media =
            PreparedMedia::image(bytes, true).or_else(|_| PreparedMedia::image(bytes, false))?;
        if media.digest != checksum || media.mime != mime {
            return Err(invalid("shared media checksum mismatch"));
        }
        self.db.write(self.gate,self.stamp,|db| {
            let updated=db.execute("UPDATE shared_private_media SET storage_key=?4 WHERE owner_user_id=?1 AND media_key=?2 AND locator=?3",
                params![self.owner(),key,path,media.digest])?;
            if updated!=1 { return Err(crate::T2Error::LocalRoleConflict); }
            self.persist_media(db,&media)
        })
    }

    pub fn shared_avatar_previews(&self, role: i64, asset: Uuid) -> DomainResult<AvatarPreviews> {
        self.db.read(self.gate, self.stamp, |db| {
            let owner = self.owner();
            if cached_role(db, owner, role)?["avatar_asset_id"] != json!(asset) {
                return Ok(AvatarPreviews::default());
            }
            Ok(db.query_row(
                "SELECT portrait_url, avatar_url FROM role_config WHERE owner_user_id=?1 AND role_id=?2",
                params![owner, role],
                |row| Ok(AvatarPreviews { portrait: row.get(0)?, thumbnail: row.get(1)? }),
            ).optional()?.unwrap_or_default())
        })
    }

    pub fn shared_avatar_original(&self, role: i64, asset: Uuid) -> DomainResult<Option<String>> {
        self.db.read(self.gate, self.stamp, |db| {
            let owner = self.owner();
            if cached_role(db, owner, role)?["avatar_asset_id"] != json!(asset) {
                return Ok(None);
            }
            Ok(db.query_row(
                "SELECT 't2-local-media:' || storage_key FROM role_media_original
                 WHERE owner_user_id=?1 AND role_id=?2",
                params![owner, role],
                |row| row.get::<_, Option<String>>(0),
            ).optional()?.flatten())
        })
    }

    pub fn cache_shared_media_pair(
        &self,
        role: i64,
        asset: Uuid,
        pair: [(&[u8], &str, &str); 2],
    ) -> DomainResult<()> {
        let [(portrait_bytes, portrait_hash, portrait_mime), (avatar_bytes, avatar_hash, avatar_mime)] = pair;
        let portrait = PreparedMedia::image(portrait_bytes, false)?;
        let thumbnail = PreparedMedia::image(avatar_bytes, false)?;
        if portrait.digest != portrait_hash || portrait.mime != portrait_mime
            || thumbnail.digest != avatar_hash || thumbnail.mime != avatar_mime {
            return Err(invalid("shared media checksum mismatch"));
        }
        self.db.write(self.gate, self.stamp, |tx| {
            let owner = self.owner();
            if cached_role(tx, owner, role)?["avatar_asset_id"] != json!(asset) {
                return Err(crate::T2Error::LocalRoleConflict);
            }
            self.persist_media(tx, &portrait)?;
            self.persist_media(tx, &thumbnail)?;
            update_avatar_previews(tx, owner, role, Some(&portrait.url()), Some(&thumbnail.url()))
        })
    }

    pub fn cache_shared_avatar_original(
        &self,
        role: i64,
        asset: Uuid,
        bytes: &[u8],
        checksum: &str,
        mime: &str,
    ) -> DomainResult<String> {
        let media = PreparedMedia::image(bytes, false)?;
        if media.digest != checksum || media.mime != mime {
            return Err(invalid("shared media checksum mismatch"));
        }
        let url = media.url();
        self.db.write(self.gate, self.stamp, |tx| {
            let owner = self.owner();
            if cached_role(tx, owner, role)?["avatar_asset_id"] != json!(asset) {
                return Err(crate::T2Error::LocalRoleConflict);
            }
            self.persist_media(tx, &media)?;
            super::media::link_role_original(tx, owner, role, &media.digest)
        })?;
        Ok(url)
    }
}

pub fn apply_role(db: &Connection, owner: &str, role: &Value) -> DomainResult<()> {
    apply_role_snapshot(db, owner, role, false)
}

pub fn apply_archived_role(db: &Connection, owner: &str, role: &Value) -> DomainResult<()> {
    if !role["archived_at"].is_string() {
        return Err(invalid("invalid archived shared role"));
    }
    apply_role_snapshot(db, owner, role, true)
}

fn apply_role_snapshot(
    db: &Connection,
    owner: &str,
    role: &Value,
    allow_archived: bool,
) -> DomainResult<()> {
    let uuid: Uuid = serde_json::from_value(role["role_id"].clone())?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM shared_deleted_role WHERE role_id=?1)",
        [uuid.to_string()],
        |row| row.get::<_,bool>(0),
    )? {
        return Ok(());
    }
    let name = role["name"]
        .as_str()
        .ok_or_else(|| invalid("invalid shared role name"))?;
    let revision = role["profile_revision"]
        .as_i64()
        .filter(|revision| *revision > 0)
        .ok_or_else(|| invalid("invalid shared role revision"))?;
    let media_revision = role["media_revision"]
        .as_i64()
        .filter(|revision| *revision >= 0)
        .ok_or_else(|| invalid("invalid shared media revision"))?;
    let archived = role["archived_at"].as_str();
    let previous: Option<i64> = db
        .query_row(
            "SELECT role_id FROM role_character WHERE owner_user_id=?1 AND card_id=?2",
            params![owner, uuid.to_string()],
            |row| row.get(0),
        )
        .optional()?;
    let profile = &role["profile"];
    let id = match (previous, archived) {
        (Some(id), _) => id,
        (None, Some(_)) if !allow_archived => return Ok(()),
        (None, _) => {
            let mut base = BASE_VALUES;
            for (index, key) in super::roles::DIMENSIONS.iter().enumerate() {
                if let Some(value) = profile["base_values"][*key].as_f64() {
                    base[index] = value;
                }
            }
            insert_role(db, owner, &uuid, name, base)?.0
        }
    };
    ensure_config(db, owner, id)?;
    let old_asset = cached_role(db, owner, id)
        .ok()
        .and_then(|old| old.get("avatar_asset_id").cloned());
    if old_asset.as_ref() != role.get("avatar_asset_id") {
        update_avatar_previews(db, owner, id, None, None)?;
        db.execute(
            "DELETE FROM role_media_original WHERE owner_user_id=?1 AND role_id=?2",
            params![owner, id],
        )?;
    }
    let tags = profile["tags"].as_array().cloned().unwrap_or_default();
    db.execute(
        "UPDATE role_character SET role_name=?3,profile_revision=?4,archived_at=?5,tags=?6,
                origin_type='workshop',updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND role_id=?2",
        params![owner,id,name,revision,archived,serde_json::to_string(&tags)?],
    )?;
    let base = &profile["base_values"];
    if base.is_object() {
        db.execute(
            "UPDATE role_character SET base_valence=coalesce(?3,base_valence),base_arousal=coalesce(?4,base_arousal),
                 base_control=coalesce(?5,base_control),base_trust=coalesce(?6,base_trust),
                 base_distance=coalesce(?7,base_distance),base_boundary=coalesce(?8,base_boundary)
             WHERE owner_user_id=?1 AND role_id=?2",
            params![owner,id,base["valence"].as_f64(),base["arousal"].as_f64(),base["control"].as_f64(),
                base["trust"].as_f64(),base["distance"].as_f64(),base["boundary"].as_f64()],
        )?;
    }
    for (key, _) in t2_rules::role_profile::PROFILE_TEXT {
        let column = profile_column(key);
        let text = profile[key].as_str().unwrap_or_default();
        patch_text(db, owner, id, column, Some(text))?;
        let summary = profile["summaries"][key]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| text.chars().take(200).collect());
        patch_text(db, owner, id, &format!("{key}_summary"), Some(&summary))?;
    }
    for column in [
        "source_work",
        "role_name_en",
        "companion_name",
        "interaction_mode",
    ] {
        patch_text(db, owner, id, column, profile[column].as_str())?;
    }
    patch_text(
        db,
        owner,
        id,
        "role_timezone_name",
        role.get("role_timezone")
            .unwrap_or(&role["timezone"])
            .as_str(),
    )?;
    db.execute(
        "UPDATE role_config SET media_revision=?3 WHERE owner_user_id=?1 AND role_id=?2",
        params![owner, id, media_revision],
    )?;
    db.execute(
        "INSERT INTO shared_role_cache(owner_user_id,role_id,snapshot) VALUES(?1,?2,?3)
         ON CONFLICT(owner_user_id,role_id) DO UPDATE SET snapshot=excluded.snapshot",
        params![owner, id, serde_json::to_string(role)?],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_history_recovers_both_parts_after_a_numeric_gap_and_replay() {
        let db = crate::storage::test_db();
        let owner = "player";
        let remote = Uuid::new_v4();
        let other = Uuid::new_v4();
        for role in [remote, other] {
            apply_role(&db, owner, &json!({"role_id":role,"name":"角色","timezone":"UTC",
                "profile_revision":1,"media_revision":0,"profile":{}})).unwrap();
        }
        let role = local_role(&db, owner, remote).unwrap().unwrap();
        let message = |cursor, speaker, segments| json!({
            "cursor":cursor,"speaker":speaker,"segments":segments,"request_id":Uuid::new_v4(),
            "created_at":"2026-12-01T03:02:14.805Z"
        });
        let player = message(61, "player", json!([{"type":"text","text":"问候"}]));
        let mut reply = message(62, "role", json!([
            {"type":"text","text":"第一段"}, {"type":"text","text":"第二段"}
        ]));
        reply["request_id"] = player["request_id"].clone();
        let io = |options: Value| {
            let mut input = options;
            input["role_id"] = json!(role);
            crate::storage::local_chat::history(&db, owner, &input).unwrap()
        };
        apply_message(&db, owner, other, &player).unwrap();
        apply_message(&db, owner, remote, &player).unwrap();
        apply_message(&db, owner, remote, &reply).unwrap();
        apply_message(&db, owner, remote, &reply).unwrap();
        let player_id = history_id(&db, owner, role, 61, 0).unwrap().unwrap();
        let first = history_id(&db, owner, role, 62, 0).unwrap().unwrap();
        let second = history_id(&db, owner, role, 62, 1).unwrap().unwrap();
        let full = io(json!({}));
        assert_eq!(full.as_array().unwrap().len(), 3);
        assert_eq!(full[1]["id"], first);
        assert_eq!(full[2]["id"], second);
        assert_eq!(full[1]["timestamp"], full[2]["timestamp"]);
        assert_eq!(io(json!({"after_id":player_id-1})), full);
        assert_eq!(io(json!({"after_id":0})), full);
        assert_eq!(io(json!({"after_id":first,"limit":1})), json!([full[2]]));
        let summary = crate::storage::local_chat::unread_summary(&db, owner).unwrap();
        let unread = summary.as_array().unwrap().iter().find(|item| item["role_id"] == role).unwrap();
        assert_eq!(unread["unread_count"], 2);
        assert_eq!(unread["latest_visible_history_id"], second);

        // A later local insert can be earlier in the remote transcript.
        let older = message(60, "role", json!([{"type":"text","text":"补录"}]));
        apply_message(&db, owner, remote, &older).unwrap();
        let backfilled = history_id(&db, owner, role, 60, 0).unwrap().unwrap();
        assert_eq!(io(json!({"after_id":second,"limit":1}))[0]["id"], backfilled);
        assert_eq!(io(json!({"before_id":player_id}))[0]["id"], backfilled);
        let mut full = io(json!({"around_id":first}));
        annotate_history(&db, owner, &mut full).unwrap();
        assert_eq!(full[2]["id"], first);
        assert_eq!(full[2]["message_cursor"], 62);
        assert_eq!(full[2]["message_part"], 0);
        assert_eq!(full[3]["id"], second);
        assert_eq!(full[3]["message_cursor"], 62);
        assert_eq!(full[3]["message_part"], 1);
    }

    #[test]
    fn legacy_image_backfill_keeps_history_id_and_resolves_late_quote() {
        let db = crate::storage::test_db();
        let owner = "player";
        let remote = Uuid::new_v4();
        apply_role(
            &db,
            owner,
            &json!({"role_id":remote,"name":"同伴","timezone":"UTC",
            "profile_revision":1,"media_revision":0,"profile":{"interaction_mode":"scene"}}),
        )
        .unwrap();
        let role = local_role(&db, owner, remote).unwrap().unwrap();
        let later = json!({"cursor":15,"request_id":Uuid::new_v4(),"speaker":"role","created_at":"2026-11-26T00:00:00Z",
            "segments":[{"type":"text","text":"记得那张照片"}],"reply_on_part":0,
            "reply_to":{"cursor":10,"part":1,"role":"player","message":"照片","has_image":true}});
        let mut older = json!({"cursor":10,"request_id":Uuid::new_v4(),"speaker":"player","created_at":"2026-11-25T00:00:00Z",
            "segments":[{"type":"text","text":"我的照片"}]});
        apply_message(&db, owner, remote, &later).unwrap();
        apply_message(&db, owner, remote, &older).unwrap();
        let history = history_id(&db, owner, role, 10, 0).unwrap().unwrap();
        older["segments"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"image","attachment_id":Uuid::new_v4()}));
        apply_message(&db, owner, remote, &older).unwrap();
        apply_message(&db, owner, remote, &older).unwrap();
        assert_eq!(history_id(&db, owner, role, 10, 1).unwrap(), Some(history));
        let rows =
            crate::storage::local_chat::history(&db, owner, &json!({"role_id":role,"limit":10}))
                .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["id"], history);
        assert_eq!(
            rows[0]["sticker_metadata"]["photos"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(rows[1]["reply_to"]["id"], history);
        assert_eq!(rows[1]["reply_to"]["role"], "user");
    }

    #[test]
    fn reopening_the_same_cloud_role_preserves_identity_and_replays_one_message() {
        let db = crate::storage::test_db();
        let owner = "first";
        let uuid = Uuid::new_v4();
        let mut role = json!({"role_id":uuid,"name":"同一个角色","timezone":"Asia/Taipei",
            "profile_revision":1,"media_revision":0,"archived_at":null,"avatar_asset_id":null,
            "profile":{"background":"记录海风"}});
        apply_role(&db, owner, &role).unwrap();
        let id = local_role(&db, owner, uuid).unwrap().unwrap();
        assert!(local_role(&db, "second", uuid).unwrap().is_none());
        role["profile_revision"] = json!(2);
        role["name"] = json!("资料已更新");
        apply_role(&db, owner, &role).unwrap();
        assert_eq!(local_role(&db, owner, uuid).unwrap(), Some(id));
        let queued = enqueue_text(
            &db,
            owner,
            &json!({
                "role_id":id,"client_operation_id":"device-operation", "user_input":"茶杯写着 738"
            }),
        )
        .unwrap();
        let request = pending_text(&db, owner, None).unwrap()[0].2;
        let message = json!({"cursor":3,"speaker":"player","request_id":request,
            "created_at":"2026-11-23T06:01:03Z","segments":[{"text":"茶杯写着 738","type":"text"}]});
        apply_message(&db, owner, uuid, &message).unwrap();
        apply_message(&db, owner, uuid, &message).unwrap();
        assert!(text_ack(&db, owner, queued.0).unwrap()["user_message_id"].is_i64());
        assert_eq!(
            db.query_row("SELECT count(*) FROM chat_history", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(advance(&db, None, 3).unwrap());
        assert!(!advance(&db, None, 4).unwrap());
        assert_eq!(position(&db).unwrap(), Some(3));
        role["archived_at"] = json!("2026-11-23 06:02:00+00");
        apply_role(&db, owner, &role).unwrap();
        assert!(local_role(&db, owner, uuid).unwrap().is_none());
    }

    #[test]
    fn stores_role_timezone_intent_separately_from_effective_zone() {
        let db = crate::storage::test_db();
        let role = Uuid::new_v4();
        let mut snapshot = json!({"role_id":role,"name":"时区验收","timezone":"Asia/Taipei",
            "role_timezone":null,"profile_revision":1,"media_revision":0,"profile":{}});
        apply_role(&db, "owner", &snapshot).unwrap();
        let read = || {
            db.query_row(
                "SELECT role_timezone_name FROM role_config WHERE owner_user_id='owner'",
                [],
                |row| row.get::<_, Option<String>>(0),
            ).unwrap()
        };
        assert_eq!(read(), None);
        let local = local_role(&db, "owner", role).unwrap().unwrap();
        db.execute(
            "UPDATE role_config SET role_timezone_name='Asia/Taipei' WHERE owner_user_id='owner' AND role_id=?1",
            [local],
        ).unwrap();
        assert_eq!(read().as_deref(), Some("Asia/Taipei"));
        assert!(super::super::roles::fetch_role(&db, "owner", local).unwrap()["role_timezone"].is_null());
        snapshot["timezone"] = json!("Asia/Shanghai");
        apply_role(&db, "owner", &snapshot).unwrap();
        assert_eq!(read(), None);
        snapshot["role_timezone"] = json!("Asia/Shanghai");
        snapshot["profile_revision"] = json!(2);
        apply_role(&db, "owner", &snapshot).unwrap();
        assert_eq!(read().as_deref(), Some("Asia/Shanghai"));
    }

    #[test]
    fn mirror_only_retries_current_confirmed_failed_attempt_for_the_same_turn() {
        let db = crate::storage::test_db();
        let owner = "owner";
        let role = Uuid::new_v4();
        let turn = Uuid::new_v4();
        let job = Uuid::new_v4();
        apply_role(
            &db,
            owner,
            &json!({"role_id":role,"name":"角色","timezone":"Asia/Taipei",
            "profile_revision":1,"grant_revision":1,"media_revision":0,"profile":{}}),
        )
        .unwrap();
        let id = local_role(&db, owner, role).unwrap().unwrap();
        let mut message = json!({"cursor":1,"speaker":"player","request_id":turn,
            "created_at":"2026-11-23T06:01:03Z","segments":[{"text":"同一条消息","type":"text"}],
            "attempt":{"turn_request_id":turn,"job_id":job,"state":"failed","can_regenerate":true}});
        apply_message(&db, owner, role, &message).unwrap();
        apply_message(&db, owner, role, &message).unwrap();
        let player: i64 = db
            .query_row("SELECT history_id FROM shared_message_cache", [], |row| {
                row.get(0)
            })
            .unwrap();
        let mut history = json!([{"id":player,"role":"user"}]);
        annotate_history(&db, owner, &mut history).unwrap();
        assert_eq!(history[0]["delivery_state"], "failed");
        let mut retry =
            json!({"role_id":id,"retry_message_id":player,"retry_job_id":history[0]["job_id"]});
        let command = reply_retry(&db, owner, &retry).unwrap();
        assert_eq!((command.turn, command.job), (turn, job));
        assert_eq!(
            reply_retry(&db, owner, &retry).unwrap().request,
            command.request
        );
        assert!(reply_retry(&db, "other", &retry).is_err());
        retry["chapter_id"] = json!(command.chapter + 1);
        assert!(reply_retry(&db, owner, &retry).is_err());
        retry["chapter_id"] = json!(command.chapter);
        message["attempt"]["state"] = json!("uncertain");
        apply_message(&db, owner, role, &message).unwrap();
        assert!(reply_retry(&db, owner, &retry).is_err());
        let mut history = json!([{"id":player,"role":"user"}]);
        annotate_history(&db, owner, &mut history).unwrap();
        assert!(history[0]["job_id"].is_null());
    }
}
