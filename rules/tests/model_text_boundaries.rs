use serde_json::json;
use t2_rules::chat_reply::reply_parts;

#[test]
fn punctuation_and_paragraphs_survive_plain_dialogue() {
    for (open, close) in [("[", "]"), ("{", "}"), ("【", "】"), ("（", "）")] {
        for aside in ["叹气", "试着微笑 🌙", "先等等"] {
            for count in 1..=8 {
                let mut lines = vec![format!("{open}{aside}{close} 我到了。")];
                lines.extend((1..count).map(|i| format!("第 {i} 段。")));
                let text = lines.join("\n\n");
                let response =
                    json!({"choices":[{"finish_reason":"stop","message":{"content":text}}]});
                let parsed = reply_parts(&response);
                let restored: Vec<_> = parsed
                    .iter()
                    .flat_map(|part| part.text.split("\n\n"))
                    .collect();
                assert_eq!(restored, lines, "{open} {aside} {count}");
                assert_eq!(parsed.len(), count.min(5));
                assert!(parsed.iter().all(|part| part.message_type == "text"));
            }
        }
    }
}
