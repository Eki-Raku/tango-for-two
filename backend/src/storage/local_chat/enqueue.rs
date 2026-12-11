use super::generation::reply_failure_code;
use super::*;

fn stop_expression(text: &str) -> bool {
    matches!(
        text.trim()
            .trim_matches(|c: char| "。！？!?~～.,，、 ".contains(c)),
        "停" | "停下"
            | "停下来"
            | "停一下"
            | "停止"
            | "别说了"
            | "不要说了"
            | "别回"
            | "别回了"
            | "不用回了"
            | "先别回"
            | "先别说了"
            | "闭嘴"
            | "安静"
            | "安静点"
    )
}

pub(super) fn valid_photo(value: &str) -> bool {
    value
        .strip_prefix(crate::role_assets::MEDIA_URL_PREFIX)
        .is_some_and(t2_rules::content::is_sha256_digest)
}

fn attachment(
    tx: &Transaction<'_>,
    owner: &str,
    scope: &Scope,
    input: &Value,
) -> DomainResult<Option<Value>> {
    let acct = optional_id(input, "user_sticker_id")?;
    let role = optional_id(input, "sticker_id")?;
    let photos = input.get("photo_urls").filter(|v| !v.is_null());
    if [acct.is_some(), role.is_some(), photos.is_some()]
        .into_iter()
        .filter(|x| *x)
        .count()
        > 1
    {
        return Err(invalid());
    }
    if let Some(photos) = photos {
        let list = photos
            .as_array()
            .filter(|items| t2_rules::chat_input::valid_gallery_size(items.len()))
            .ok_or_else(invalid)?;
        let mut validated = Vec::new();
        for value in list {
            let reference = value
                .as_str()
                .filter(|value| valid_photo(value))
                .ok_or_else(invalid)?;
            let digest = reference.strip_prefix("t2-local-media:").unwrap();
            let mime: String = tx
                .query_row(
                    "SELECT a.media_type FROM upload_asset a JOIN local_chat_photo p
                   ON p.owner_user_id=a.owner_user_id AND p.storage_key=a.storage_key
                 WHERE p.owner_user_id=?1 AND p.storage_key=?2 AND p.role_id=?3
                   AND a.media_type IN ('image/png','image/jpeg','image/webp')",
                    params![owner, digest, scope.role],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(invalid)?;
            validated.push(json!({"asset_url":reference,"mime_type":mime}));
        }
        Ok(Some(
            json!({"sticker_id":0,"media_kind":"photo","asset_url":validated[0]["asset_url"],
                       "label":"","mime_type":validated[0]["mime_type"],"photos":validated}),
        ))
    } else if let Some(sticker) = acct.or(role) {
        let (sql, bindings) = if acct.is_some() {
            ("SELECT asset_url,label,mime_type FROM user_sticker WHERE owner_user_id=?1 AND id=?2",
             vec![rusqlite::types::Value::Text(owner.into()),sticker.into()])
        } else {
            ("SELECT asset_url,label,mime_type FROM role_sticker WHERE owner_user_id=?1 AND id=?2 AND role_id=?3",
             vec![rusqlite::types::Value::Text(owner.into()),sticker.into(),scope.role.into()])
        };
        let row: (String, String, String) = tx
            .query_row(sql, rusqlite::params_from_iter(bindings), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?
            .ok_or_else(invalid)?;
        if !valid_photo(&row.0) {
            return Err(invalid());
        }
        let mut value =
            json!({"sticker_id":sticker,"asset_url":row.0,"label":row.1,"mime_type":row.2});
        if acct.is_some() {
            value["library_scope"] = json!("account");
        }
        Ok(Some(value))
    } else {
        Ok(None)
    }
}

fn quote(tx: &Transaction<'_>, owner: &str, scope: &Scope, id: i64) -> DomainResult<Value> {
    let sql=format!("{ROUTE_SQL}SELECT h.role,h.message,h.message_type,h.sticker_type IS NOT NULL
                    FROM chat_history h WHERE h.user_id=?1 AND h.role_id=?2 AND h.id=?4 AND {VISIBLE_SQL}");
    tx.query_row(&sql, params![owner, scope.role, scope.chapter, id], |row| {
        Ok(json!({
            "id":id,"role":row.get::<_,String>(0)?,"message":row.get::<_,String>(1)?,
            "message_type":row.get::<_,String>(2)?,"has_image":row.get::<_,bool>(3)?
        }))
    })
    .optional()?
    .ok_or(STALE)
}

pub(super) fn enqueue_due_delay(char_count: usize, has_media: bool) -> f64 {
    (2.5 + (char_count as f64) * 0.08 + if has_media { 1.2 } else { 0.0 }).clamp(2.5, 6.8)
}

pub fn enqueue(tx: &Transaction<'_>, owner: &str, input: &Value, now: f64) -> DomainResult<Value> {
    if input.get("retry_message_id").is_some_and(|v| !v.is_null())
        || input.get("retry_job_id").is_some_and(|v| !v.is_null())
    {
        return retry_reply(tx, owner, input, now);
    }
    let scope = current(tx, owner, input)?;
    let op = operation(input)?;
    let text = input
        .get("user_input")
        .filter(|value| !value.is_null())
        .map(|value| value.as_str().ok_or_else(invalid))
        .transpose()?
        .unwrap_or("");
    let message_type = input["message_type"].as_str().unwrap_or("text");
    let reply_to = optional_id(input, "reply_to_id")?;
    let logical_input = json!({
        "text": text,
        "message_type": message_type,
        "reply_to_id": reply_to,
        "sticker_id": optional_id(input, "sticker_id")?,
        "user_sticker_id": optional_id(input, "user_sticker_id")?,
        "photo_urls": input["photo_urls"],
    });
    let digest = format!("{:x}", Sha256::digest(serde_json::to_vec(&logical_input)?));
    if let Some(ack) = dedup(tx, owner, &scope, op, &digest)? {
        return Ok(ack);
    }
    let char_count = text.chars().count();
    let interaction_mode = mode(tx, owner, scope.role)?;
    let media = attachment(tx, owner, &scope, input)?;
    let quoted = reply_to
        .map(|id| quote(tx, owner, &scope, id))
        .transpose()?;
    if !matches!(message_type, "text" | "action")
        || (message_type == "action" && (interaction_mode != "scene" || media.is_some()))
        || (media.is_none() && text.trim().is_empty())
        || char_count > 4000
        || (media.as_ref().is_some_and(|m| m["media_kind"] != "photo") && !text.trim().is_empty())
    {
        return Err(invalid());
    }
    let metadata = media.as_ref().map(serde_json::to_string).transpose()?;
    let quote_json = quoted.as_ref().map(serde_json::to_string).transpose()?;
    tx.execute("INSERT INTO chat_history(user_id,role_id,chapter_id,message,message_type,interaction_mode,role,channel,timestamp,
                 vector_status,memory_eligible,sticker_type,sticker_metadata,reply_to,created_at,updated_at)
                VALUES (?1,?2,?3,?4,?5,?6,'user','chat',?7,0,0,?8,?9,?10,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner,scope.role,scope.chapter,text,message_type,interaction_mode,now,metadata.as_ref().map(|_|"role_sticker"),metadata,quote_json])?;
    let message = tx.last_insert_rowid();
    tx.execute("UPDATE event_pool_event SET status='skipped',claimed_at=NULL,receipt_pending=0,updated_at=CURRENT_TIMESTAMP
        WHERE user_id=?1 AND role_id=?2 AND timeline_id=?3 AND lineage_id IS ?4 AND status IN ('pending','claimed')
          AND invalidated_at IS NULL AND (not_before_ts<=?5 OR status='claimed')",
        params![owner,scope.role,scope.chapter,scope.lineage,now])?;
    let is_stop =
        message_type == "text" && media.is_none() && quoted.is_none() && stop_expression(text);
    let delay = enqueue_due_delay(char_count, media.is_some());
    let pending: Option<i64> = if is_stop {
        None
    } else {
        tx.query_row("SELECT id FROM local_chat_job WHERE owner_user_id=?1 AND role_id=?2 AND chapter_id=?3
            AND lineage_id IS ?4 AND boundary_version=?5 AND chapter_version IS ?6 AND role_task_epoch=?7 AND status='queued'
            AND started_at IS NULL ORDER BY id DESC LIMIT 1",
            params![owner,scope.role,scope.chapter,scope.lineage,scope.boundary,scope.chapter_version,scope.role_task_epoch],|row|row.get(0)).optional()?
    };
    let job = if let Some(job) = pending {
        tx.execute("INSERT INTO local_chat_input(owner_user_id,operation_id,input_digest,job_id,history_id)
             VALUES (?1,?2,?3,?4,?5)",params![owner,op,digest,job,message])?;
        tx.execute(
            "UPDATE local_chat_job SET due_at = ?2 WHERE id=?1",
            params![job, now + delay],
        )?;
        job
    } else {
        insert_job(
            tx,
            owner,
            &scope,
            message,
            op,
            &digest,
            now,
            delay,
            if is_stop { "stopped" } else { "queued" },
        )?
    };
    if is_stop {
        let stopped = stop(
            tx,
            owner,
            &json!({"role_id":scope.role,"chapter_id":scope.chapter}),
            now,
        )?;
        let mut result = ack(tx, owner, job, message)?;
        result["job_id"] = stopped["job_id"].clone();
        result["stopped_parts"] = stopped["stopped_parts"].clone();
        result["cancelled"] = stopped["cancelled"].clone();
        return Ok(result);
    }
    ack(tx, owner, job, message)
}

fn insert_job(
    tx: &Transaction<'_>,
    owner: &str,
    scope: &Scope,
    message: i64,
    op: &str,
    digest: &str,
    now: f64,
    delay: f64,
    status: &str,
) -> DomainResult<i64> {
    let due_at = if status == "queued" { now + delay } else { now };
    tx.execute("INSERT INTO local_chat_job(owner_user_id,role_id,chapter_id,lineage_id,boundary_version,chapter_version,
                   user_message_id,operation_id,input_digest,request_id,status,due_at,created_at,finished_at,role_task_epoch)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?14,?12,CASE WHEN ?11='stopped' THEN ?12 END,?13)",
        params![owner,scope.role,scope.chapter,scope.lineage,scope.boundary,scope.chapter_version,message,op,digest,RequestId::new().as_str(),status,now,scope.role_task_epoch,due_at])?;
    let job = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO local_chat_input(owner_user_id,operation_id,input_digest,job_id,history_id)
         VALUES (?1,?2,?3,?4,?5)",
        params![owner, op, digest, job, message],
    )?;
    Ok(job)
}

pub(super) fn source_ids(conn: &Connection, job: i64) -> rusqlite::Result<Vec<i64>> {
    let mut read = conn
        .prepare("SELECT history_id FROM local_chat_input WHERE job_id=?1 ORDER BY history_id")?;
    let values = read
        .query_map([job], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(values)
}

pub(super) fn ack(conn: &Connection, owner: &str, job: i64, message: i64) -> DomainResult<Value> {
    Ok(conn.query_row("SELECT j.status,j.role_id,j.chapter_id,j.due_at,h.message_type,
                   h.interaction_mode,h.sticker_type,h.sticker_metadata,j.operation_id
          FROM local_chat_job j JOIN chat_history h ON h.id=?3 WHERE j.owner_user_id=?1 AND j.id=?2",
        params![owner,job,message],|r|{
            let state:String=r.get(0)?;
            let source=source_ids(conn,job)?;
            let meta=r.get::<_,Option<String>>(7)?.and_then(|s|serde_json::from_str::<Value>(&s).ok());
            let pending = matches!(state.as_str(), "queued" | "generating" | "persisted" | "delivering");
            Ok(json!({"phase":if state=="stopped" {"stopped"}else{"queued"},"job_id":if state=="stopped"{Value::Null}else{json!(job)},
            "role_id":r.get::<_,i64>(1)?,"chapter_id":r.get::<_,i64>(2)?,"user_message_id":message,
            "source_message_ids":source,"selected_message_ids":source,"skipped_message_ids":[],
            "generation_due_at":r.get::<_,f64>(3)?,"message_type":r.get::<_,String>(4)?,
            "interaction_mode":r.get::<_,Option<String>>(5)?,"sticker_type":r.get::<_,Option<String>>(6)?,
            "sticker_metadata":meta,"burst_key":r.get::<_,String>(8)?,"stopped_parts":0,"cancelled":false,
            "reply_pending":pending,"reply_error_code":reply_failure_code(&state)}))
        })?)
}

pub fn retry_reply(
    tx: &Transaction<'_>,
    owner: &str,
    input: &Value,
    now: f64,
) -> DomainResult<Value> {
    let scope = current(tx, owner, input)?;
    let op = operation(input)?;
    let job = id(input, "retry_job_id")?;
    let message = id(input, "retry_message_id")?;
    let digest = format!("retry:{job}:{message}");
    if let Some(ack) = dedup(tx, owner, &scope, op, &digest)? {
        return Ok(ack);
    }
    let may_retry:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM local_chat_job WHERE owner_user_id=?1 AND role_id=?2 AND chapter_id=?3
                                 AND id=?4 AND EXISTS(SELECT 1 FROM local_chat_input WHERE job_id=?4 AND history_id=?5) AND status IN ('failed','uncertain')
                                 AND lineage_id IS ?6 AND boundary_version=?7 AND chapter_version IS ?8 AND role_task_epoch=?9
                                 AND id=(SELECT max(j.id) FROM local_chat_job j JOIN local_chat_input i ON i.job_id=j.id WHERE j.owner_user_id=?1 AND i.history_id=?5)
                                 AND NOT EXISTS(SELECT 1 FROM local_chat_part WHERE job_id=?4 AND history_id IS NOT NULL))",
                                 params![owner,scope.role,scope.chapter,job,message,scope.lineage,scope.boundary,scope.chapter_version,scope.role_task_epoch],|r|r.get(0))?;
    if !may_retry {
        return Err(STALE);
    }
    let new = insert_job(tx, owner, &scope, message, op, &digest, now, 2.5, "queued")?;
    tx.execute(
        "INSERT INTO local_chat_input(owner_user_id,operation_id,input_digest,job_id,history_id)
           SELECT owner_user_id,?3 || ':' || CAST(history_id AS TEXT),input_digest,?2,history_id
           FROM local_chat_input WHERE job_id=?1 AND history_id<>?4",
        params![job, new, op, message],
    )?;
    ack(tx, owner, new, message)
}

pub fn delete_failed(
    tx: &Transaction<'_>,
    owner: &str,
    input: &Value,
    _now: f64,
) -> DomainResult<Value> {
    let scope = current(tx, owner, input)?;
    let message = id(input, "message_id")?;
    let target: Option<(i64, String)> = tx
        .query_row(
            "SELECT j.id,j.status FROM local_chat_job j
      JOIN local_chat_input i ON i.job_id=j.id
      WHERE j.owner_user_id=?1 AND j.role_id=?2 AND j.chapter_id=?3 AND i.history_id=?4
      ORDER BY j.id DESC LIMIT 1",
            params![owner, scope.role, scope.chapter, message],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let mut deleted = false;
    if let Some((_job, status)) = target {
        if matches!(status.as_str(), "failed" | "uncertain") {
            let published:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM local_chat_input i
                JOIN local_chat_part p ON p.job_id=i.job_id WHERE i.owner_user_id=?1 AND i.history_id=?2
                  AND p.history_id IS NOT NULL)",params![owner,message],|r|r.get(0))?;
            if !published {
                tx.execute("UPDATE local_chat_job AS j SET user_message_id=(SELECT min(history_id)
                     FROM local_chat_input WHERE job_id=j.id AND history_id<>?2)
                     WHERE j.owner_user_id=?1 AND j.user_message_id=?2
                        AND EXISTS(SELECT 1 FROM local_chat_input WHERE job_id=j.id AND history_id<>?2)",
                     params![owner,message])?;
                deleted = tx.execute(
                    "DELETE FROM chat_history WHERE id=?4 AND user_id=?1 AND role_id=?2
                     AND chapter_id=?3 AND role='user'",
                    params![owner, scope.role, scope.chapter, message],
                )? != 0;
            }
        }
    }
    Ok(json!({"deleted":deleted,"message_id":message}))
}
