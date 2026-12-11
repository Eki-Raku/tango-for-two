use super::{
    open_verified_context, wire_error, PersonalSettingsIdentity, VerifiedContext, WireError,
    REPLACED, UNAVAILABLE,
};
use crate::native_auth::native_session;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, time::Instant};
use t2_core::{
    personal_settings::{self, CatalogModel, PrivateCatalog},
    providers::{
        gateway::{ByokClient, ProviderError},
        search,
    },
    storage::model_gateway::{anthropic_to_openai_response, openai_to_anthropic_body},
};
use tauri::AppHandle;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ConnectionTestInput {
    model_name: String,
    #[serde(default)]
    purpose: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SearchTestInput {
    #[serde(default)]
    #[allow(dead_code)]
    model: String,
    #[serde(default)]
    web_search_adapter: String,
    search_api_provider: String,
    #[serde(default)]
    search_api_key: String,
    #[serde(default)]
    clear_search_api_key: bool,
}

async fn load_connection_secret(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
    id: i64,
) -> Result<(VerifiedContext, personal_settings::ModelConnection, String), WireError> {
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = open_verified_context(&app, &identity)?;
        let read_target = || {
            ctx.db
                .read(&ctx.gate, &ctx.stamp, |db| {
                    personal_settings::connection_target(db, id)
                })
                .map_err(wire_error)
        };
        let (target, reference) = read_target()?;
        if !target.enabled {
            return Err("模型连接已停用".into());
        }
        let unavailable = || "该连接未保存密钥".to_owned();
        let reference = reference.ok_or_else(unavailable)?;
        let key = ctx
            .store
            .read_model_key(id, &reference)
            .map_err(wire_error)?
            .ok_or_else(unavailable)?;
        let (latest, latest_reference) = read_target()?;
        if latest != target || latest_reference.as_deref() != Some(&reference) {
            return Err("模型连接已更新，请重新测试".into());
        }
        native_session(&app)
            .verified_status_for(&ctx.current)
            .map_err(|_| REPLACED.to_string())?;
        Ok((ctx, target, key))
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

fn parse_catalog_models(payload: &Value, default_provider: &str) -> Result<Vec<CatalogModel>, ()> {
    let rows = payload.get("data").and_then(Value::as_array).ok_or(())?;
    if rows.len() > 10_000 {
        return Err(());
    }
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for row in rows {
        let Some(id) = row.get("id").and_then(Value::as_str).map(str::trim) else {
            return Err(());
        };
        if id.is_empty() || id.len() > 160 || id.chars().any(char::is_control) {
            return Err(());
        }
        if !seen.insert(id.to_owned()) {
            continue;
        }
        let provider = row
            .get("owned_by")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty() && v.len() <= 96 && !v.chars().any(char::is_control))
            .unwrap_or(default_provider);
        models.push(CatalogModel {
            id: id.to_owned(),
            provider: provider.to_owned(),
        });
    }
    models.sort_by(|a, b| a.provider.cmp(&b.provider).then(a.id.cmp(&b.id)));
    Ok(models)
}

pub(super) async fn run_sync_catalog(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
    id: i64,
) -> Result<Value, WireError> {
    let (ctx, target, api_key) = load_connection_secret(app.clone(), identity, id).await?;

    let default_provider = if target.protocol == "anthropic" {
        "anthropic"
    } else {
        "unknown"
    };
    let fetched = match ByokClient::new(&target.base_url) {
        Ok(client) => client.list_models(&api_key, &target.protocol).await,
        Err(err) => Err(err),
    };
    let (models, synced_at, error_code): (
        Option<Vec<CatalogModel>>,
        Option<String>,
        Option<String>,
    ) = match fetched
        .ok()
        .and_then(|value| parse_catalog_models(&value, default_provider).ok())
    {
        Some(list) => (
            Some(list),
            Some(Timestamp::now().strftime("%FT%T%.f+00:00").to_string()),
            None,
        ),
        None => (None, None, Some("CATALOG_SYNC_FAILED".into())),
    };

    native_session(&app)
        .verified_status_for(&ctx.current)
        .map_err(|_| REPLACED.to_string())?;

    let app_write = app.clone();
    let catalog: PrivateCatalog = tauri::async_runtime::spawn_blocking(move || {
        native_session(&app_write)
            .while_current(&ctx.current, || {
                ctx.db
                    .write(&ctx.gate, &ctx.stamp, |db| {
                        personal_settings::write_connection_catalog(
                            db,
                            id,
                            target.revision,
                            models,
                            synced_at,
                            error_code,
                        )
                    })
                    .map_err(wire_error)
            })
            .map_err(|_| REPLACED.to_string())?
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())??;

    Ok(json!(catalog))
}

fn valid_probe_body(capability: &str, protocol: &str, body: &Value) -> bool {
    match capability {
        "embedding" => body
            .get("data")
            .and_then(Value::as_array)
            .and_then(|rows| rows.first())
            .and_then(|row| row.get("embedding"))
            .and_then(Value::as_array)
            .is_some_and(|vec| !vec.is_empty() && vec.iter().all(Value::is_number)),
        "rerank" => body
            .get("results")
            .and_then(Value::as_array)
            .and_then(|rows| rows.first())
            .and_then(|row| row.get("relevance_score"))
            .is_some_and(Value::is_number),
        "image" => body
            .get("data")
            .and_then(Value::as_array)
            .and_then(|rows| rows.first())
            .is_some_and(|row| {
                row.get("url")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
                    || row
                        .get("b64_json")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
            }),
        _ => {
            let normalized = if protocol == "anthropic" {
                anthropic_to_openai_response(body)
            } else {
                body.clone()
            };
            let content = normalized
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|c| c.first())
                .and_then(|c| c.get("message"))
                .and_then(|m| m.get("content"));
            match content {
                Some(Value::String(text)) => !text.trim().is_empty(),
                Some(Value::Array(parts)) => parts.iter().any(|p| {
                    p.get("text")
                        .and_then(Value::as_str)
                        .is_some_and(|t| !t.trim().is_empty())
                }),
                _ => false,
            }
        }
    }
}

pub(super) async fn run_test_connection(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
    id: i64,
    input: ConnectionTestInput,
) -> Result<Value, WireError> {
    let model_name = input.model_name.trim().to_owned();
    if model_name.is_empty() || model_name.len() > 160 || model_name.chars().any(char::is_control) {
        return Err("模型名称无效".into());
    }
    let capability = match input.purpose.as_deref().unwrap_or("chat") {
        "embedding" => "embedding",
        "rerank" => "rerank",
        "image" => "image",
        _ => "chat",
    };

    let (ctx, target, api_key) = load_connection_secret(app.clone(), identity, id).await?;

    if target.protocol == "anthropic" && capability != "chat" {
        return Ok(json!({
            "status": "unsupported",
            "elapsed_ms": null,
            "error_code": "CAPABILITY_UNSUPPORTED",
            "message": "Anthropic 协议仅支持对话类请求"
        }));
    }

    let (operation, probe_body) = match capability {
        "embedding" => (
            "embeddings",
            json!({ "model": model_name, "input": ["Test."] }),
        ),
        "rerank" => (
            "rerank",
            json!({ "model": model_name, "query": "Test", "documents": ["Test."], "top_n": 1 }),
        ),
        "image" => (
            "images/generations",
            json!({ "model": model_name, "prompt": "A plain blue circle on a white background.", "n": 1 }),
        ),
        _ if target.protocol == "anthropic" => (
            "messages",
            openai_to_anthropic_body(
                &model_name,
                &json!({
                    "model": model_name,
                    "messages": [{ "role": "user", "content": "Reply briefly." }],
                    "max_tokens": 128,
                    "temperature": 0
                }),
            ),
        ),
        _ => (
            "chat/completions",
            json!({
                "model": model_name,
                "messages": [{ "role": "user", "content": "Reply briefly." }],
                "max_tokens": 128,
                "stream": false
            }),
        ),
    };

    let started = Instant::now();
    let probe_res = match ByokClient::new(&target.base_url) {
        Ok(client) => {
            client
                .probe(&api_key, &target.protocol, operation, &probe_body)
                .await
        }
        Err(err) => Err(err),
    };
    let elapsed_ms = started.elapsed().as_millis() as u64;

    native_session(&app)
        .verified_status_for(&ctx.current)
        .map_err(|_| REPLACED.to_string())?;

    let result = match probe_res {
        Ok(outcome) if (200..300).contains(&outcome.status) => {
            if outcome
                .body
                .as_ref()
                .is_some_and(|b| valid_probe_body(capability, &target.protocol, b))
            {
                let label = match capability {
                    "embedding" => "向量",
                    "rerank" => "重排",
                    "image" => "图像生成",
                    _ => "Chat",
                };
                json!({
                    "status": "success",
                    "elapsed_ms": elapsed_ms,
                    "error_code": null,
                    "message": format!("{label}请求成功，已收到有效结果")
                })
            } else {
                json!({
                    "status": "unknown",
                    "elapsed_ms": elapsed_ms,
                    "error_code": "RESPONSE_SCHEMA_INVALID",
                    "message": "上游已响应，但未返回符合预期的结果"
                })
            }
        }
        Ok(outcome) => {
            let err_msg = outcome
                .body
                .as_ref()
                .and_then(|b| b.get("error"))
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let unsupported = matches!(outcome.status, 405 | 501)
                || err_msg.contains("does not support")
                || err_msg.contains("not support")
                || err_msg.contains("unsupported");
            if unsupported {
                json!({
                    "status": "unsupported",
                    "elapsed_ms": elapsed_ms,
                    "error_code": "CAPABILITY_UNSUPPORTED",
                    "message": "上游明确不支持本次能力请求"
                })
            } else {
                let message = match outcome.status {
                    401 | 403 => "鉴权失败，请检查密钥".to_owned(),
                    404 => "未找到对应接口或模型，请检查地址与模型名称".to_owned(),
                    429 => "上游请求频率受限，请稍后重试".to_owned(),
                    status if status >= 500 => format!("上游服务返回 HTTP {status}"),
                    status => format!("上游拒绝请求 (HTTP {status})"),
                };
                json!({
                    "status": "failed",
                    "elapsed_ms": elapsed_ms,
                    "error_code": format!("HTTP_{}", outcome.status),
                    "message": message
                })
            }
        }
        Err(err) => {
            let ms = if err.definitely_not_sent() {
                Value::Null
            } else {
                json!(elapsed_ms)
            };
            let message = match err {
                ProviderError::UnsafeAddress | ProviderError::InvalidEndpoint => {
                    "连接地址不安全或格式无效"
                }
                ProviderError::DeliveryUnknown => "请求超时或网络异常，请检查连接地址与网络",
                ProviderError::Redirect => "拒绝上游重定向响应",
                _ => "上游请求失败，请检查地址、协议和密钥",
            };
            json!({
                "status": "failed",
                "elapsed_ms": ms,
                "error_code": "UPSTREAM_REQUEST_FAILED",
                "message": message
            })
        }
    };
    Ok(result)
}

pub(super) async fn run_test_search(
    app: AppHandle,
    identity: PersonalSettingsIdentity,
    input: SearchTestInput,
) -> Result<Value, WireError> {
    if !matches!(input.search_api_provider.as_str(), "baidu" | "brave")
        || (!input.web_search_adapter.is_empty() && input.web_search_adapter != "search_api")
    {
        return Err("请选择支持的搜索服务".into());
    }
    if input.clear_search_api_key
        || (!input.search_api_key.is_empty()
            && !t2_core::providers::api_key_is_valid(&input.search_api_key))
    {
        return Ok(json!({
            "status": "failed",
            "message": "请先填写有效的搜索 API 密钥"
        }));
    }

    let provider = input.search_api_provider.clone();
    let supplied = input.search_api_key;
    let app_read = app.clone();
    let (ctx, key) = tauri::async_runtime::spawn_blocking(move || {
        let ctx = open_verified_context(&app_read, &identity)?;
        let key = if supplied.is_empty() {
            let read_target = || {
                ctx.db
                    .read(&ctx.gate, &ctx.stamp, personal_settings::stored_search)
                    .map_err(wire_error)
            };
            let (saved_provider, reference) = read_target()?;
            if let Some(reference) = reference.filter(|_| saved_provider == provider) {
                let key = ctx
                    .store
                    .read_search_key(&provider, &reference)
                    .map_err(wire_error)?;
                let (latest_provider, latest_reference) = read_target()?;
                if latest_provider != provider || latest_reference.as_deref() != Some(&reference) {
                    return Err("搜索设置已更新，请重新测试".into());
                }
                key
            } else {
                None
            }
        } else {
            Some(supplied)
        };
        native_session(&app_read)
            .verified_status_for(&ctx.current)
            .map_err(|_| REPLACED.to_string())?;
        Ok::<_, WireError>((ctx, key))
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())??;

    let Some(key) = key.filter(|k| !k.is_empty()) else {
        return Ok(json!({
            "status": "failed",
            "message": "请先填写该搜索 API 的密钥"
        }));
    };

    let outcome = search::web_search(&input.search_api_provider, &key, "Tango for Two").await;

    native_session(&app)
        .verified_status_for(&ctx.current)
        .map_err(|_| REPLACED.to_string())?;

    Ok(match outcome {
        Ok(rows) => json!({
            "status": "passed",
            "message": format!("已取得 {} 条搜索来源", rows.len())
        }),
        Err(ProviderError::Http(code)) => json!({
            "status": "failed",
            "message": format!("搜索 API 返回 HTTP {code}")
        }),
        Err(_) => json!({
            "status": "failed",
            "message": "搜索服务请求失败，请检查服务商与密钥"
        }),
    })
}
