use serde_json::Value;

pub fn parse_chat_json(response: &Value) -> Option<Value> {
    response["choices"][0]["message"]["content"]
        .as_str()
        .and_then(parse_model_json)
}

/// Parse JSON from model output, stripping optional Markdown code fences and surrounding prose.
pub fn parse_model_json(raw: &str) -> Option<serde_json::Value> {
    fn parse(text: &str) -> Result<serde_json::Value, serde_json::Error> {
        serde_json::from_str(text).or_else(|error| {
            // 上游偶尔在 JSON 字符串中插入未转义的换行。保留合法的 \n 转义。
            let mut quoted = false;
            let mut escaped = false;
            let mut repaired = String::with_capacity(text.len());
            for character in text.chars() {
                if quoted && !escaped && matches!(character, '\r' | '\n') {
                    continue;
                }
                repaired.push(character);
                match character {
                    '"' if !escaped => quoted = !quoted,
                    '\\' if quoted && !escaped => {
                        escaped = true;
                        continue;
                    }
                    _ => {}
                }
                escaped = false;
            }
            if repaired.len() == text.len() {
                Err(error)
            } else {
                serde_json::from_str(&repaired)
            }
        })
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = parse(trimmed) {
        return Some(value);
    }

    let unfenced = if let Some(start) = trimmed.find("```") {
        let after_open = &trimmed[start + 3..];
        let body = after_open
            .find('\n')
            .map(|idx| &after_open[idx + 1..])
            .unwrap_or(after_open);
        let body = body
            .rfind("```")
            .map(|end| &body[..end])
            .unwrap_or(body)
            .trim();
        if let Ok(value) = parse(body) {
            return Some(value);
        }
        body
    } else {
        trimmed
    };

    let mut spans: Vec<(usize, usize)> = [('{', '}'), ('[', ']')]
        .iter()
        .filter_map(|&(open, close)| {
            let start = unfenced.find(open)?;
            let end = unfenced.rfind(close)?;
            (end > start).then_some((start, end))
        })
        .collect();
    spans.sort_by_key(|&(start, _)| start);
    for (start, end) in spans {
        if let Ok(value) = parse(&unfenced[start..=end]) {
            return Some(value);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::parse_chat_json;
    use serde_json::json;

    #[test]
    fn reads_structured_chat_content_and_rejects_missing_or_invalid_content() {
        assert_eq!(
            parse_chat_json(&json!({
                "choices": [{"message": {"content": "正文如下\n```json\n{\"message\": \"你好\"}\n```"}}]
            })),
            Some(json!({"message": "你好"})),
        );
        assert!(parse_chat_json(&json!({"choices": []})).is_none());
        assert!(parse_chat_json(&json!({
            "choices": [{"message": {"content": "正文不是 JSON"}}]
        }))
        .is_none());
    }
}
