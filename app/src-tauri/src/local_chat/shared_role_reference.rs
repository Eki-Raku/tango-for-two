use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Method;
use serde_json::{json, Value};
use t2_core::{
    role_assets::{shared, RoleAssets},
    DomainResult, T2Error,
};
use tauri::AppHandle;
use uuid::Uuid;

use super::{decode_role_file, shared_game::request, wire_error, ChatAccount, RoleIdentity};

const PREFIX: &str = "t2-shared-reference:";
const MAX_ENCODED: usize = 768 * 1024;

fn canonical_bytes(bytes: &[u8]) -> DomainResult<String> {
    let encoded = STANDARD.encode(bytes);
    if encoded.len() > MAX_ENCODED {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    Ok(encoded)
}

pub(super) async fn for_registration(
    chat: &ChatAccount,
    payload: &Value,
) -> DomainResult<Vec<String>> {
    let references = payload["appearance_references"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if references.is_empty() {
        return Ok(Vec::new());
    }
    if references.len() > 3 {
        return Err(T2Error::Validation("最多上传 3 张参考图".into()));
    }
    chat.blocking(move |chat| {
        let assets = RoleAssets::new(&chat.database, &chat.gate, &chat.stamp);
        references
            .iter()
            .map(|reference| {
                let url = reference["url"]
                    .as_str()
                    .filter(|url| url.starts_with("t2-local-media:"))
                    .ok_or_else(|| T2Error::Validation("参考图不可用".into()))?;
                let (_, bytes) = assets.read_chat_prompt_image(url)?;
                canonical_bytes(&bytes)
            })
            .collect()
    })
    .await
}

fn remote(chat: &ChatAccount, role: i64) -> DomainResult<Uuid> {
    let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), role))?;
    Ok(serde_json::from_value(snapshot["role_id"].clone())?)
}

fn project(role: i64, digests: Vec<String>) -> Value {
    let urls: Vec<_> = digests
        .into_iter()
        .map(|digest| format!("{PREFIX}{role}:{digest}"))
        .collect();
    let evidence: Vec<_> = urls
        .iter()
        .map(|url| json!({"url":url,"source":"manual_upload"}))
        .collect();
    json!({"visual_reference_urls":urls,"visual_reference_evidence":evidence})
}

fn parse(reference: &str, role: Option<i64>) -> Result<(i64, &str), &'static str> {
    let error = "参考图不可用";
    let (id, digest) = reference
        .strip_prefix(PREFIX)
        .and_then(|key| key.split_once(':'))
        .ok_or(error)?;
    let id = id
        .parse::<i64>()
        .ok()
        .filter(|id| *id > 0 && role.is_none_or(|r| r == *id))
        .ok_or(error)?;
    if digest.len() != 64
        || !digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(error);
    }
    Ok((id, digest))
}

pub(super) async fn list(chat: &ChatAccount, role: i64) -> DomainResult<Value> {
    let remote = remote(chat, role)?;
    let digests = request(
        chat,
        Method::GET,
        &format!("roles/{remote}/references"),
        None,
    )
    .await?;
    Ok(project(role, digests))
}

pub(crate) async fn edit(
    app: AppHandle,
    identity: RoleIdentity,
    operation: &str,
    body: &Value,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(&app, identity)?;
    let role = body["role_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or("参考图角色不可用")?;
    let remote = remote(&chat, role).map_err(wire_error)?;
    let path = format!("roles/{remote}/references");
    let ids = if operation == "add_role_reference" {
        let (_, bytes) = decode_role_file(body, 5 * 1024 * 1024).map_err(wire_error)?;
        let encoded = chat
            .blocking(move |_| canonical_bytes(&RoleAssets::prepare_prompt_image(&bytes)?))
            .await
            .map_err(wire_error)?;
        request(&chat, Method::POST, &path, Some(&json!({"jpeg":encoded}))).await
    } else {
        let (_, digest) = parse(body["url"].as_str().unwrap_or_default(), Some(role))?;
        request(&chat, Method::DELETE, &format!("{path}/{digest}"), None).await
    }
    .map_err(|error| match error {
        T2Error::LocalRoleConflict if operation == "add_role_reference" => "最多上传 3 张参考图",
        _ => wire_error(error),
    })?;
    Ok(project(role, ids))
}

pub(crate) async fn read(
    app: AppHandle,
    identity: RoleIdentity,
    reference: &str,
) -> Result<Value, &'static str> {
    let chat = ChatAccount::open(&app, identity)?;
    let (role, digest) = parse(reference, None)?;
    let remote = remote(&chat, role).map_err(wire_error)?;
    request(
        &chat,
        Method::GET,
        &format!("roles/{remote}/references/{digest}"),
        None,
    )
    .await
    .map_err(wire_error)
}
