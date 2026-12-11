use serde_json::{json, Value};
use t2_rules::calendar::valid_local_entries;

#[test]
fn malformed_calendar_entries_do_not_hide_other_valid_entries() {
    let window = json!({"window_start":"2028-02-01","window_end":"2028-02-29"});
    let valid = |key| {
        json!({"entry_key":key,"entry_kind":"calendar_event","title":"读书",
        "start_date":"2028-02-02","end_date":"2028-02-02","weekdays":[1],
        "activity_type":"study","constraint_level":"soft","status":"confirmed"})
    };
    let mut expired = valid("a");
    expired["start_date"] = json!("2028-01-31");
    let mut missing = valid("b");
    missing.as_object_mut().unwrap().remove("title");
    let cases = [valid("a"), valid("b"), Value::Null, expired, missing];
    for a in 0..cases.len() {
        for b in 0..cases.len() {
            for c in 0..cases.len() {
                let indices = [a, b, c];
                let rows = indices.map(|i| &cases[i]);
                let mut expected = Vec::new();
                for i in indices {
                    if i < 2 && !expected.contains(&["a", "b"][i]) {
                        expected.push(["a", "b"][i]);
                    }
                }
                let accepted = valid_local_entries(&json!({"entries":rows}), &window);
                if expected.is_empty() {
                    assert!(accepted.is_none(), "{indices:?}");
                } else {
                    let keys: Vec<_> = accepted
                        .expect("合法条目仍应保留")
                        .into_iter()
                        .map(|row| row.entry_key)
                        .collect();
                    assert_eq!(keys, expected, "{indices:?}");
                }
            }
        }
    }
}
