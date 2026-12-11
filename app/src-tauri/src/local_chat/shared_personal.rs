use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Method;
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::{json, Value};
use t2_core::{
    domain::billing::{BillingSource, OfficialRequestState, RequestId},
    storage::{model_gateway, model_gateway::GatewayDispatchError},
    DomainResult, T2Error,
};
use uuid::Uuid;

use super::{shared_game, ChatAccount};

pub(super) const MISSING_KEY: &str = "请在本机的个人模型设置中填写聊天连接的 API Key。";
pub(super) const VISION_REQUIRED: &str = "SHARED_VISION_REQUIRED";
pub(super) const WRONG_DEVICE: &str = "请在发起这轮个人模型聊天的设备上重试。";
pub(super) const KEY_IN_MESSAGE: &str = "这条消息包含本机个人模型的 API Key，请删去后再发送。";

fn request_id(operation: Uuid) -> RequestId {
    operation
        .simple()
        .to_string()
        .parse()
        .expect("UUID without hyphens")
}

pub(super) fn register(
    chat: &ChatAccount,
    db: &Transaction<'_>,
    role: i64,
    operation: Uuid,
    retry: Option<Uuid>,
) -> DomainResult<bool> {
    let inserted: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM shared_personal_reply WHERE owner_user_id=?1 AND operation=?2)",
        params![chat.owner(),operation.to_string()], |row| row.get(0),
    )?;
    if inserted {
        return Ok(true);
    }

    let photo: bool =
        if let Some(previous) = retry {
            let operation:Option<String>=db.query_row(
            "SELECT operation FROM shared_personal_reply WHERE owner_user_id=?1 AND job_id=?2",
            params![chat.owner(),previous.to_string()],|row|row.get(0),
        ).optional()?;
            let operation = operation.ok_or(T2Error::LocalStorage(WRONG_DEVICE))?;
            let op =
                Uuid::parse_str(&operation).map_err(|_| T2Error::LocalStorage(WRONG_DEVICE))?;
            model_gateway::load_gateway_request(db, &request_id(op))?
                .is_some_and(|request| request.route.purpose == "vision")
        } else {
            db.query_row(
                "SELECT coalesce(json_extract(payload_json,'$.parts[0].type')='photo',0)
            FROM shared_chat_outbox WHERE owner_user_id=?1 AND request_id=?2",
                params![chat.owner(), operation.to_string()],
                |row| row.get(0),
            )?
        };
    let route = if photo {
        let vision = model_gateway::resolve_model_route(db, "vision")
            .map_err(|_| T2Error::LocalStorage(VISION_REQUIRED))?;
        let explicit:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM local_model_route WHERE purpose='vision' AND source='custom')",
            [],|row|row.get(0))?;
        let personal_chat:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM local_model_route WHERE purpose='chat' AND source='custom')",
            [],|row|row.get(0))?;
        if (!explicit || vision.source != BillingSource::Custom)
            && (personal_chat || retry.is_some())
        {
            return Err(T2Error::LocalStorage(VISION_REQUIRED));
        }
        vision
    } else {
        model_gateway::resolve_model_route(db, "chat")?
    };
    if route.source != BillingSource::Custom {
        if retry.is_some() {
            return Err(T2Error::Validation(
                "请先在本机为聊天选择个人模型连接。".into(),
            ));
        }
        return Ok(false);
    }
    let key = personal_key(chat, db, &route)?;
    if retry.is_none() {
        let (text,payload):(String,Option<String>) = db.query_row(
            "SELECT body,payload_json FROM shared_chat_outbox WHERE owner_user_id=?1 AND request_id=?2",
            params![chat.owner(), operation.to_string()],
            |row| Ok((row.get(0)?,row.get(1)?)),
        )?;
        let encoded = serde_json::to_string(&key)?;
        if text.contains(&key)
            || payload.is_some_and(|payload| payload.contains(&encoded[1..encoded.len() - 1]))
        {
            return Err(T2Error::LocalStorage(KEY_IN_MESSAGE));
        }
    }
    model_gateway::register_gateway_request(db, &request_id(operation), &route)?;
    db.execute(
        "INSERT INTO shared_personal_reply(owner_user_id,role_id,operation,auth_session,retry_of)
         VALUES (?1,?2,?3,?4,?5)",
        params![
            chat.owner(),
            role,
            operation.to_string(),
            chat.identity.scope.session_id,
            retry.map(|id| id.to_string())
        ],
    )?;
    Ok(true)
}

fn personal_key(
    chat: &ChatAccount,
    db: &rusqlite::Connection,
    route: &model_gateway::ModelRouteSnapshot,
) -> DomainResult<String> {
    let connection = route
        .connection_id
        .ok_or(T2Error::LocalStorage(MISSING_KEY))?;
    let reference: String = db.query_row(
        "SELECT key_ref FROM local_model_connection WHERE id=?1 AND revision=?2 AND enabled=1 AND key_ref IS NOT NULL",
        params![connection,route.connection_revision], |row| row.get(0),
    ).optional()?.ok_or(T2Error::LocalStorage(MISSING_KEY))?;
    let scope = crate::local_game::scope(&chat.identity).map_err(T2Error::LocalStorage)?;
    crate::local_personal_settings::AccountSecrets::new(&chat.app, &scope)
        .read_model_key(connection, &reference)?
        .filter(|key| !key.trim().is_empty())
        .ok_or(T2Error::LocalStorage(MISSING_KEY))
}

pub(super) fn attach_job(
    db: &Transaction<'_>,
    owner: &str,
    operation: Uuid,
    job: Uuid,
) -> DomainResult<()> {
    db.execute(
        "UPDATE shared_personal_reply SET job_id=?3
         WHERE owner_user_id=?1 AND operation=?2 AND job_id IS NULL",
        params![owner, operation.to_string(), job.to_string()],
    )?;
    Ok(())
}

pub(super) fn is_personal(chat: &ChatAccount, job: Uuid) -> DomainResult<bool> {
    chat.read(|db| {
        Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM shared_personal_reply WHERE owner_user_id=?1 AND job_id=?2)",
        params![chat.owner(),job.to_string()], |row| row.get(0),
    )?)
    })
}

pub(super) async fn retry(
    chat: &ChatAccount,
    attempt: &t2_core::role_assets::shared::SharedReplyRetry,
) -> DomainResult<()> {
    chat.write(|db| register(chat, db, attempt.role, attempt.request, Some(attempt.job)))?;
    match submit_retry(chat, attempt.request, attempt.job).await {
        Ok(()) | Err(T2Error::LocalStorage(shared_game::UNAVAILABLE)) => Ok(()),
        Err(error) => Err(error),
    }
}

async fn submit_retry(chat: &ChatAccount, operation: Uuid, previous: Uuid) -> DomainResult<()> {
    let data: Value = shared_game::request(
        chat,
        Method::POST,
        &format!("jobs/{previous}/regenerate"),
        Some(&json!({"request_id":operation})),
    )
    .await?;
    let job: Uuid = serde_json::from_value(data["job_id"].clone())?;
    chat.write(|db| attach_job(db, chat.owner(), operation, job))
}

fn save_result(
    db: &Transaction<'_>,
    owner: &str,
    operation: Uuid,
    body: &Value,
) -> DomainResult<()> {
    db.execute(
        "UPDATE shared_personal_reply SET result=?3
         WHERE owner_user_id=?1 AND operation=?2 AND result IS NULL AND closed=0",
        params![owner, operation.to_string(), serde_json::to_string(body)?],
    )?;
    Ok(())
}

fn close(chat: &ChatAccount, operation: Uuid) -> DomainResult<()> {
    chat.write(|db| {
        db.execute(
            "UPDATE shared_personal_reply SET closed=1,result=NULL WHERE owner_user_id=?1 AND operation=?2",
            params![chat.owner(),operation.to_string()],
        )?;
        Ok(())
    })
}

pub(super) async fn poll(chat: &ChatAccount) -> DomainResult<()> {
    let scope = chat.current()?.scope;
    let rows = chat.read(|db| {
        let mut stmt = db.prepare(
            "SELECT operation,job_id,retry_of,result FROM shared_personal_reply p
             JOIN shared_role_cache role USING(owner_user_id,role_id)
             WHERE owner_user_id=?1 AND auth_session=?2 AND closed=0
                 AND (job_id IS NOT NULL OR retry_of IS NOT NULL)
                 AND json_extract(role.snapshot,'$.archived_at') IS NULL
             ORDER BY p.rowid LIMIT 24",
        )?;
        let rows = stmt.query_map(params![chat.owner(), scope.session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })?;
    for (operation, job, previous, result) in rows {
        let parse = |value: &str| {
            Uuid::parse_str(value)
                .map_err(|_| T2Error::LocalStorage("invalid device chat identity"))
        };
        let operation = parse(&operation)?;
        let outcome = match (job, previous, result) {
            (Some(job), _, Some(result)) => {
                let path = format!("jobs/{}/device-result", parse(&job)?);
                let data: Value = serde_json::from_str(&result)?;
                let published: DomainResult<Value> =
                    shared_game::request(chat, Method::PUT, &path, Some(&data)).await;
                match published {
                    Ok(_) => close(chat, operation),
                    Err(error) => Err(error),
                }
            }
            (Some(job), _, None) => generate(chat, operation, parse(&job)?).await,
            (_, Some(previous), _) => submit_retry(chat, operation, parse(&previous)?).await,
            _ => continue,
        };
        match outcome {
            Ok(()) => {}
            Err(T2Error::LocalRoleConflict | T2Error::NotFound(_)) => close(chat, operation)?,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

async fn generate(chat: &ChatAccount, operation: Uuid, job: Uuid) -> DomainResult<()> {
    let request = request_id(operation);
    let known = chat
        .read(|db| model_gateway::load_gateway_request(db, &request))?
        .ok_or(T2Error::LocalStorage("missing device chat request"))?;
    if known.state != OfficialRequestState::Ready {
        return chat.write(|db| {
            save_result(
                db,
                chat.owner(),
                operation,
                &json!({"state":"uncertain","request_id":operation}),
            )
        });
    }
    let input: Value = shared_game::request(
        chat,
        Method::POST,
        &format!("jobs/{job}/device-input"),
        Some(&json!({"request_id":operation})),
    )
    .await?;
    match input["state"].as_str() {
        Some("waiting") => return Ok(()),
        Some("ready") => {}
        Some("succeeded" | "failed" | "uncertain") => return close(chat, operation),
        _ => return Err(T2Error::LocalStorage("invalid device chat response")),
    }
    let key = match chat.read(|db| personal_key(chat, db, &known.route)) {
        Ok(key) => key,
        Err(T2Error::LocalStorage(MISSING_KEY)) => {
            return chat.write(|db| {
                save_result(
                    db,
                    chat.owner(),
                    operation,
                    &json!({"state":"failed","request_id":operation}),
                )
            })
        }
        Err(error) => return Err(error),
    };
    let mut model_payload = input["payload"].clone();
    let mut photo_count = 0;
    if let Some(parts) = model_payload["messages"]
        .as_array_mut()
        .and_then(|messages| messages.last_mut())
        .and_then(|last| last["content"].as_array_mut())
    {
        let role: Uuid = serde_json::from_value(input["role_id"].clone())?;
        let cursor = input["cursor"]
            .as_i64()
            .ok_or(T2Error::LocalStorage(VISION_REQUIRED))?;
        for part in parts.iter_mut().filter(|part| part["type"] == "image_ref") {
            if known.route.purpose != "vision" {
                return Err(T2Error::LocalStorage(VISION_REQUIRED));
            }
            let asset: Uuid = serde_json::from_value(part["asset_id"].clone())?;
            let path = format!("roles/{role}/attachments/{asset}/download?cursor={cursor}");
            let image = match shared_game::download_link(chat, &path, 8 * 1024 * 1024).await {
                Ok(image) => image,
                Err(
                    T2Error::NotFound(_)
                    | T2Error::LocalAccountRestricted
                    | T2Error::LocalPayloadTooLarge,
                ) => {
                    return chat.write(|db| {
                        save_result(
                            db,
                            chat.owner(),
                            operation,
                            &json!({"state":"failed","request_id":operation}),
                        )
                    });
                }
                Err(error) => return Err(error),
            };
            *part = json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",image.media_type,STANDARD.encode(image.bytes))}});
            photo_count += 1;
        }
    }
    let ids: Vec<_> = input["stickers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["sticker_id"].as_str())
        .collect();
    let expected = chat.current()?;
    let result = crate::local_personal_settings::dispatch_custom_chat_with_result(
        &chat.app,&expected,&chat.database,&chat.gate,&chat.stamp,&request,&model_payload,
        |db| {
            chat.current()?;
            let active: bool=db.query_row(
                "SELECT EXISTS(SELECT 1 FROM shared_personal_reply p JOIN shared_role_cache r USING(owner_user_id,role_id)
                 WHERE p.owner_user_id=?1 AND p.operation=?2 AND p.closed=0
                   AND json_extract(r.snapshot,'$.archived_at') IS NULL)",
                params![chat.owner(),operation.to_string()],|row| row.get(0),
            )?;
            if !active { return Err(T2Error::LocalRoleConflict); }
            Ok(())
        },
        |db,response| {
            let parts:Vec<_>=t2_core::rules::chat_reply::restricted_reply_parts(response,&ids).into_iter().map(|part| {
                if part.message_type=="sticker" {
                    json!({"type":"sticker","sticker_id":part.text,"delay_seconds":part.delay_seconds})
                } else {
                    json!({"type":part.message_type,"text":part.text.replace(&key,"[已隐藏凭据]"),"delay_seconds":part.delay_seconds})
                }
            }).collect();
            let mut body=if parts.is_empty() {
                json!({"state":"failed","request_id":operation})
            } else {
                json!({"state":"succeeded","request_id":operation,"parts":parts})
            };
            if body["state"]=="succeeded" && photo_count>0 {
                if let Some(result)=t2_core::rules::model_json::parse_chat_json(response) {
                    if let Some(items)=result["image_descriptions"].as_array().filter(|items|items.len()==photo_count) {
                        let descriptions:Option<Vec<_>>=items.iter().map(|item| {
                            let text=item.as_str()?.trim().replace(&key,"[已隐藏凭据]");
                            (!text.is_empty()).then(||text.chars().take(400).collect::<String>())
                        }).collect();
                        if let Some(descriptions)=descriptions { body["image_descriptions"]=json!(descriptions); }
                    }
                }
            }
            save_result(db,chat.owner(),operation,&body)
        },
    ).await;
    if let Err(error) = result {
        if matches!(
            error,
            GatewayDispatchError::Storage(T2Error::LocalSessionChanged)
        ) {
            return Err(T2Error::LocalSessionChanged);
        }
        let state = chat
            .read(|db| model_gateway::load_gateway_request(db, &request))?
            .map(|stored| stored.state);
        let failure = match state {
            Some(OfficialRequestState::Ready | OfficialRequestState::Failed) => "failed",
            _ => "uncertain",
        };
        chat.write(|db| {
            save_result(
                db,
                chat.owner(),
                operation,
                &json!({"state":failure,"request_id":operation}),
            )
        })?;
    }
    Ok(())
}
