use super::normalize_day;
use serde_json::{json, Value};

#[test]
fn day_accepts_only_supported_activity_and_interruption_pairs() {
    // 这是玩法允许发布的分类。补出的未知空档只占时间，不应成为模型可提交的分类。
    let activities = [
        "sleep",
        "school",
        "work",
        "commute",
        "meal",
        "personal",
        "social",
        "leisure",
        "appointment",
        "travel",
        "health",
        "study",
        "household",
    ];
    let interruptions = ["free", "delayed", "blocked"];
    let options = |names: &[&str]| {
        let mut values: Vec<_> = names.iter().map(|name| Some(json!(name))).collect();
        values.extend([
            Some(json!("unknown")),
            Some(json!("new-kind")),
            Some(Value::Null),
            None,
        ]);
        values
    };
    for kind in options(&activities) {
        for can_interrupt in options(&interruptions) {
            let mut row = json!({"activity":"读书", "start":"10:00", "end":"11:00"});
            if let Some(value) = &kind {
                row["activity_type"] = value.clone();
            }
            if let Some(value) = &can_interrupt {
                row["interruptibility"] = value.clone();
            }
            let expected = kind
                .as_ref()
                .and_then(Value::as_str)
                .is_some_and(|k| activities.contains(&k))
                && can_interrupt
                    .as_ref()
                    .and_then(Value::as_str)
                    .is_some_and(|s| interruptions.contains(&s));
            let other = json!({"activity":"用餐","activity_type":"meal","interruptibility":"free",
                               "start":"12:00","end":"13:00"});
            for input in [json!([row, other]), json!([other, row])] {
                let result = normalize_day(&input);
                assert_eq!(result.is_some(), expected, "generated input: {input}");
                if let Some(blocks) = result {
                    assert_eq!(blocks.len(), 5);
                    assert_eq!(blocks[1]["activity_type"], row["activity_type"]);
                    assert_eq!(blocks[1]["interruptibility"], row["interruptibility"]);
                    assert_eq!(blocks[3]["activity_type"], "meal");
                    for i in [0, 2, 4] {
                        assert_eq!(blocks[i]["activity_type"], "unknown");
                        assert_eq!(blocks[i]["interruptibility"], "unknown");
                    }
                }
            }
        }
    }
}
