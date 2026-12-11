//! OpenAI 与 Anthropic 对话协议报文及响应格式互转。

fn extract_system_text(content: &serde_json::Value) -> String {
    match content {
        serde_json::Value::String(text) => text.trim().to_owned(),
        serde_json::Value::Array(parts) => parts
            .iter()
            .filter_map(|part| {
                if part.get("type").and_then(serde_json::Value::as_str) == Some("text")
                    || part.get("type").is_none()
                {
                    part.get("text").and_then(serde_json::Value::as_str)
                } else {
                    None
                }
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn openai_content_to_anthropic_blocks(content: &serde_json::Value) -> Vec<serde_json::Value> {
    match content {
        serde_json::Value::String(text) => {
            if text.is_empty() {
                Vec::new()
            } else {
                vec![serde_json::json!({ "type": "text", "text": text })]
            }
        }
        serde_json::Value::Array(parts) => {
            let mut blocks = Vec::new();
            for part in parts {
                match part.get("type").and_then(serde_json::Value::as_str) {
                    Some("text") => {
                        if let Some(text) = part.get("text").and_then(serde_json::Value::as_str) {
                            if !text.is_empty() {
                                blocks.push(serde_json::json!({ "type": "text", "text": text }));
                            }
                        }
                    }
                    Some("image_url") => {
                        if let Some(url) = part
                            .get("image_url")
                            .and_then(|img| img.get("url"))
                            .and_then(serde_json::Value::as_str)
                        {
                            if let Some(rest) = url.strip_prefix("data:") {
                                if let Some((media_type, data)) = rest.split_once(";base64,") {
                                    blocks.push(serde_json::json!({
                                        "type": "image",
                                        "source": {
                                            "type": "base64",
                                            "media_type": media_type,
                                            "data": data,
                                        }
                                    }));
                                }
                            } else if url.starts_with("https://") {
                                blocks.push(serde_json::json!({
                                    "type": "image",
                                    "source": {
                                        "type": "url",
                                        "url": url,
                                    }
                                }));
                            }
                        }
                    }
                    _ => {}
                }
            }
            blocks
        }
        _ => Vec::new(),
    }
}

/// Convert an OpenAI Chat Completions payload into an Anthropic Messages API request body.
pub fn openai_to_anthropic_body(model_name: &str, body: &serde_json::Value) -> serde_json::Value {
    let mut system_parts = Vec::new();
    let mut merged: Vec<(String, Vec<serde_json::Value>)> = Vec::new();

    if let Some(messages) = body.get("messages").and_then(serde_json::Value::as_array) {
        for message in messages {
            let role = message
                .get("role")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("user");
            if role == "system" {
                let text = extract_system_text(&message["content"]);
                if !text.is_empty() {
                    system_parts.push(text);
                }
                continue;
            }
            let mapped_role = if role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            let blocks = openai_content_to_anthropic_blocks(&message["content"]);
            if blocks.is_empty() {
                continue;
            }
            if let Some((last_role, last_blocks)) = merged.last_mut() {
                if last_role == mapped_role {
                    last_blocks.extend(blocks);
                    continue;
                }
            }
            merged.push((mapped_role.to_owned(), blocks));
        }
    }

    if merged.is_empty() {
        merged.push((
            "user".to_owned(),
            vec![serde_json::json!({ "type": "text", "text": "Hello" })],
        ));
    } else if merged.first().is_some_and(|(role, _)| role == "assistant") {
        merged.insert(
            0,
            (
                "user".to_owned(),
                vec![serde_json::json!({ "type": "text", "text": "继续" })],
            ),
        );
    }

    let anthropic_messages: Vec<serde_json::Value> = merged
        .into_iter()
        .map(|(role, blocks)| {
            if blocks.len() == 1
                && blocks[0].get("type").and_then(serde_json::Value::as_str) == Some("text")
            {
                serde_json::json!({ "role": role, "content": blocks[0]["text"] })
            } else {
                serde_json::json!({ "role": role, "content": blocks })
            }
        })
        .collect();

    let max_tokens = body
        .get("max_tokens")
        .and_then(serde_json::Value::as_u64)
        .filter(|n| *n > 0)
        .unwrap_or(1024);

    let mut out = serde_json::Map::new();
    out.insert(
        "model".into(),
        serde_json::Value::String(model_name.to_owned()),
    );
    out.insert("max_tokens".into(), serde_json::json!(max_tokens));
    out.insert(
        "messages".into(),
        serde_json::Value::Array(anthropic_messages),
    );
    if !system_parts.is_empty() {
        out.insert(
            "system".into(),
            serde_json::Value::String(system_parts.join("\n\n")),
        );
    }
    if let Some(temp) = body.get("temperature").filter(|v| v.is_number()) {
        out.insert("temperature".into(), temp.clone());
    }
    serde_json::Value::Object(out)
}

/// Normalize an Anthropic Messages API response into an OpenAI-compatible Chat Completions envelope.
pub fn anthropic_to_openai_response(response: &serde_json::Value) -> serde_json::Value {
    if response.get("choices").is_some() {
        return response.clone();
    }
    let text = response
        .get("content")
        .and_then(serde_json::Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter_map(|block| {
                    let kind = block.get("type").and_then(serde_json::Value::as_str);
                    if kind == Some("text") || kind.is_none() {
                        block.get("text").and_then(serde_json::Value::as_str)
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default();
    serde_json::json!({
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "content": text,
            }
        }],
        "usage": response.get("usage").cloned().unwrap_or(serde_json::Value::Null),
    })
}
