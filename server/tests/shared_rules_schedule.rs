use serde_json::json;
use t2_server::planning::normalize_day;

#[test]
fn shared_rules_schedule_labels() {
    let mut observations = Vec::new();
    for kind in [None, Some("personal"), Some("work"), Some("interest"), Some("unknown")] {
        for availability in [None, Some("free"), Some("delayed"), Some("blocked"), Some("unknown")] {
            for (start, end) in [("00:00", "24:00"), ("21:30", "22:00"), ("23:30", "01:00")] {
                let raw = json!([{"start":start,"end":end,"activity":"  读书  ",
                    "activity_type":kind,"interruptibility":availability}]);
                let after = normalize_day(&raw);
                let accepted = start < end
                    && matches!(kind, Some("personal" | "work"))
                    && matches!(availability, Some("free" | "delayed" | "blocked"));
                assert_eq!(after.is_some(), accepted);
                if let Some(blocks) = &after {
                    assert_eq!(blocks.first().unwrap()["start"], "00:00");
                    assert_eq!(blocks.last().unwrap()["end"], "24:00");
                    assert!(blocks.iter().any(|block| block["activity"] == "读书"
                        && block["activity_type"] == json!(kind)));
                }
                observations.push(after);
            }
        }
    }
    println!("SHARED_RULES server-schedule: {}", json!(observations));
}
