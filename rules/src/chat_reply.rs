use serde_json::Value;

use crate::model_json::parse_model_json;

pub struct ReplyPart {
    pub text: String,
    pub message_type: String,
    pub delay_seconds: f64,
}

pub fn reply_parts(response: &Value) -> Vec<ReplyPart> {
    restricted_reply_parts(response, &[])
}

pub fn restricted_reply_parts(response: &Value, sticker_ids: &[&str]) -> Vec<ReplyPart> {
    let Some(content) = response["choices"][0]["message"]["content"].as_str() else {
        return Vec::new();
    };
    let trimmed = content.trim();
    let structured = if let Some(after_open) = trimmed.strip_prefix("```") {
        let body = after_open
            .find('\n')
            .map(|idx| &after_open[idx + 1..])
            .unwrap_or(after_open);
        body.rfind("```")
            .map(|end| &body[..end])
            .unwrap_or(body)
            .trim()
    } else {
        trimmed
    };
    let parsed_value = parse_model_json(structured)
        .or_else(|| {
            // 个别渠道把已约定的 content 字段压成第二个冒号，字段和值仍完整。
            let repaired = structured
                .replace("\"type\":\"text\":\"", "\"type\":\"text\",\"content\":\"")
                .replace(
                    "\"type\":\"action\":\"",
                    "\"type\":\"action\",\"content\":\"",
                );
            (repaired != structured)
                .then(|| parse_model_json(&repaired))
                .flatten()
        })
        .filter(|value| value["messages"].is_array())
        .or_else(|| {
            (response["choices"][0]["finish_reason"] == "length")
                .then(|| complete_message_prefix(structured))
                .flatten()
        });
    let structured_parts = parsed_value
        .as_ref()
        .and_then(|value| value["messages"].as_array());
    let mut messages: Vec<(String, String)> = if let Some(items) = structured_parts {
        items
            .iter()
            .filter_map(|item| {
                if item["type"] == "sticker" {
                    let id = item["sticker_id"]
                        .as_str()
                        .filter(|id| sticker_ids.contains(id))?;
                    return Some(("sticker".into(), id.to_owned()));
                }
                let kind = item["type"]
                    .as_str()
                    .filter(|kind| matches!(*kind, "text" | "action"))?;
                let text = item["content"]
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())?;
                Some((kind.to_owned(), text.to_owned()))
            })
            .collect()
    } else {
        let broken_envelope = structured
            .strip_prefix('{')
            .is_some_and(|body| body.trim_start().starts_with('"'))
            || structured
                .strip_prefix('[')
                .is_some_and(|body| body.trim_start().starts_with('{'));
        if broken_envelope {
            return Vec::new();
        }
        content
            .split("\n\n")
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .map(|text| ("text".into(), text.to_owned()))
            .collect()
    };
    if messages.len() > 5 && messages.iter().any(|(kind, _)| kind == "sticker") {
        messages.truncate(5);
    }
    if messages.len() > 5 {
        let remaining = messages.split_off(4);
        let kind = if remaining.iter().all(|(kind, _)| kind == "action") {
            "action"
        } else {
            "text"
        };
        let text = remaining
            .into_iter()
            .map(|(_, text)| text)
            .collect::<Vec<_>>()
            .join("\n\n");
        messages.push((kind.into(), text));
    }
    messages
        .into_iter()
        .enumerate()
        .map(|(index, (message_type, text))| ReplyPart {
            delay_seconds: if index == 0 {
                (0.4 + (text.chars().count() as f64) * 0.02).clamp(0.4, 1.2)
            } else {
                0.8
            },
            text,
            message_type,
        })
        .collect()
}

fn complete_message_prefix(content: &str) -> Option<Value> {
    let mut rest = content
        .strip_prefix('{')?
        .trim_start()
        .strip_prefix("\"messages\"")?
        .trim_start()
        .strip_prefix(':')?
        .trim_start()
        .strip_prefix('[')?
        .trim_start();
    let mut parts = Vec::new();
    while rest.starts_with('{') {
        let mut parser = serde_json::Deserializer::from_str(rest).into_iter::<Value>();
        let Some(Ok(part)) = parser.next() else { break };
        parts.push(part);
        let Some(next) = rest[parser.byte_offset()..].trim_start().strip_prefix(',') else {
            break;
        };
        rest = next.trim_start();
    }
    (!parts.is_empty()).then(|| serde_json::json!({"messages": parts}))
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_provided_stickers_survive_structured_reply_parsing() {
        let response = serde_json::json!({"choices":[{"message":{"content":
            r#"{"messages":[{"type":"sticker","sticker_id":"allowed"},{"type":"sticker","sticker_id":"unknown"},{"type":"text","content":"见到你了"}]}"#}}]});
        let parts = super::restricted_reply_parts(&response, &["allowed"]);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].message_type, "sticker");
        assert_eq!(parts[0].text, "allowed");
        assert_eq!(parts[1].text, "见到你了");
        assert_eq!(super::reply_parts(&response).len(), 1);
    }

    #[test]
    fn first_reply_delay_counts_unicode_characters_and_caps_long_text() {
        for (text, expected_delay) in [("你好".to_owned(), 0.44), ("你".repeat(60), 1.2)] {
            let reply = serde_json::json!({"choices":[{"message":{"content":
                format!("{text}\n\n稍后见。")
            }}]});
            let parts = super::reply_parts(&reply);
            assert_eq!(parts.len(), 2);
            assert!((parts[0].delay_seconds - expected_delay).abs() < 1e-9);
            assert_eq!(parts[1].delay_seconds, 0.8);
        }
    }

    #[test]
    fn accepts_the_observed_compacted_content_field() {
        let reply = serde_json::json!({"choices":[{"message":{"content":
            "{\"messages\n\":[{\"type\":\"text\":\"我用的是浅黄色\n便签纸。\"}]}"}}]});
        let parts = super::reply_parts(&reply);
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].text, "我用的是浅黄色便签纸。");
    }

    #[test]
    fn preserves_more_than_five_usable_structured_parts() {
        let messages: Vec<_> = (1..=7)
            .map(|number| {
                serde_json::json!({
                    "type":"text", "content":format!("第 {number} 段"),
                })
            })
            .collect();
        let reply = serde_json::json!({"choices":[{"message":{"content":
            serde_json::json!({"messages":messages}).to_string()
        }}]});
        let parts = super::reply_parts(&reply);
        assert_eq!(parts.len(), 5);
        assert_eq!(parts[3].text, "第 4 段");
        assert_eq!(parts[4].text, "第 5 段\n\n第 6 段\n\n第 7 段");
    }

    #[test]
    fn leading_brackets_can_be_plain_dialogue() {
        for text in ["[叹气] 今天很累。", "{一时不知怎么说} 让我想想。", "42"] {
            let reply = serde_json::json!({"choices":[{"message":{"content":text}}]});
            let parts = super::reply_parts(&reply);
            assert_eq!(parts.len(), 1);
            assert_eq!(parts[0].text, text);
        }
    }

    #[test]
    fn truncated_envelope_keeps_only_complete_reply_parts() {
        let mut reply = serde_json::json!({"choices":[{"message":{"content":
            r#"{"messages":[{"type":"text","content":"下班见。"},{"type":"text","content":"没有结束"#},
            "finish_reason":"length"}]});
        let parts = super::reply_parts(&reply);
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].text, "下班见。");
        reply["choices"][0]["finish_reason"] = serde_json::json!("stop");
        assert!(super::reply_parts(&reply).is_empty());
    }
}
