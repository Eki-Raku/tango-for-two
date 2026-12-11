use serde_json::{json, Value};
use t2_rules::chat_reply::reply_parts;

fn response(content: &str, reason: &str) -> Value {
    json!({"choices": [{"message": {"content": content}, "finish_reason": reason}]})
}

#[test]
fn no_valid_text_or_action_is_lost_when_more_than_five_bubbles_are_returned() {
    for count in 1..=12 {
        for mask in 0..(1 << count.min(6)) {
            let mut texts = Vec::new();
            let mut entries = Vec::new();
            for i in 0..count {
                let kind = if (mask >> (i % 6)) & 1 == 0 { "text" } else { "action" };
                let text = format!("第 {i} 段·🌙");
                entries.push(json!({"type": kind, "content": text}));
                texts.push(text);
            }
            let content = json!({"messages": entries}).to_string();
            let parts = reply_parts(&response(&content, "stop"));
            assert_eq!(parts.len(), count.min(5));
            let read: Vec<_> = parts.iter().flat_map(|part| part.text.split("\n\n")).collect();
            assert_eq!(read, texts);
            if count > 5 {
                let all_actions = entries[4..].iter().all(|entry| entry["type"] == "action");
                assert_eq!(parts[4].message_type, if all_actions { "action" } else { "text" });
            }
        }
    }
}

#[test]
fn truncated_envelopes_only_publish_whole_completed_parts() {
    for suffix in ["话", "带有 } 方括号 ]", "引号 \" 和反斜杠 \\", "第一行\n第二行", "🌸"] {
        let original: Vec<_> = (0..4).map(|i| format!("{i}{suffix}")).collect();
        let mut content = String::from("{\"messages\":[");
        let mut ends = Vec::new();
        for text in &original {
            if !ends.is_empty() { content.push(','); }
            content.push_str(&json!({"type":"text", "content":text}).to_string());
            ends.push(content.len());
        }
        content.push_str("]}");
        for (cut, _) in content.char_indices().skip("{\"messages\":[".len()) {
            let parts = reply_parts(&response(&content[..cut], "length"));
            let complete = ends.iter().take_while(|&&end| end <= cut).count();
            let texts: Vec<_> = parts.iter().map(|part| part.text.as_str()).collect();
            assert_eq!(texts, original[..complete], "cut={cut}, suffix={suffix:?}");
        }
    }
}

#[test]
fn compact_fields_and_bare_newlines_preserve_the_intended_reply() {
    for (kind, text) in [("text", "你好呀"), ("action", "慢慢走过来")] {
        for (offset, _) in text.char_indices().chain(std::iter::once((text.len(), ' '))) {
            for separator in ["\n", "\r", "\r\n"] {
                for colon in [":", ",\"content\":"] {
                    let body = format!("{{\"mes{separator}sages\":[{{\"type\":\"{kind}\"{colon}\"{}{separator}{}\\n第二行\"}}]}}",
                        &text[..offset], &text[offset..]);
                    let output = reply_parts(&response(&body, "stop"));
                    assert_eq!(output.len(), 1);
                    assert_eq!(output[0].text, format!("{text}\n第二行"));
                    assert_eq!(output[0].message_type, kind);
                }
            }
        }
    }
}
