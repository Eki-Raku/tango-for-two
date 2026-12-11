use serde_json::{json, Value};
use t2_rules::calendar::{normalize_month_calendar, valid_local_entries};

fn window() -> Value {
    json!({"window_start":"2028-02-01","window_end":"2028-02-29"})
}

fn event(key: &str, day: &str) -> Value {
    json!({"entry_key":key,"entry_kind":"calendar_event","title":" 读书 ","start_date":day,
        "end_date":day,"weekdays":[7,1,1],"activity_type":"study",
        "constraint_level":"soft","status":"confirmed"})
}

#[test]
fn cloud_calendar_preserves_unique_entries_and_orders_independently_of_arrival() {
    let items = [
        event(" 乙", "2028-02-01"),
        event("甲", "2028-02-01"),
        event("丙", "2028-02-29"),
    ];
    let input = window();
    for a in 0..3 {
        for b in 0..3 {
            for c in 0..3 {
                let sequence = [a, b, c];
                let rows = sequence.map(|i| &items[i]);
                let document = json!({"entries":rows});
                let mut seen = Vec::new();
                for i in sequence {
                    if !seen.contains(&i) {
                        seen.push(i);
                    }
                }
                let local = valid_local_entries(&document, &input).unwrap();
                assert_eq!(
                    local
                        .iter()
                        .map(|e| e.entry_key.as_str())
                        .collect::<Vec<_>>(),
                    seen.iter()
                        .map(|i| items[*i]["entry_key"].as_str().unwrap().trim())
                        .collect::<Vec<_>>()
                );
                let cloud = normalize_month_calendar(&document, &input);
                assert_eq!(cloud.is_some(), seen.len() == rows.len());
                if let Some(entries) = cloud {
                    let keys = entries
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|e| e["entry_key"].as_str().unwrap())
                        .collect::<Vec<_>>();
                    assert_eq!(keys, ["乙", "甲", "丙"]);
                    for item in entries.as_array().unwrap() {
                        assert_eq!(item["weekdays"], json!([1, 7]));
                        assert_eq!(item["title"], "读书");
                    }
                    assert_eq!(
                        normalize_month_calendar(&json!({"entries":entries}), &input),
                        Some(entries)
                    );
                }
            }
        }
    }
}

#[test]
fn cloud_calendar_rejects_backwards_windows_even_without_events() {
    let mut input = window();
    input["window_start"] = json!("2028-03-01");
    assert!(normalize_month_calendar(&json!({"entries":[]}), &input).is_none());
}

#[test]
fn calendar_respects_the_end_of_its_window_and_the_entry_count_limit() {
    for count in [0, 1, 63, 64, 65] {
        let rows: Vec<_> = (0..count)
            .map(|i| event(&format!("e-{i}"), "2028-02-29"))
            .collect();
        assert_eq!(
            normalize_month_calendar(&json!({"entries":rows}), &window()).is_some(),
            count <= 64
        );
    }
    for (day, expected) in [
        ("2028-02-27", false),
        ("2028-02-28", true),
        ("2028-02-29", true),
        ("2028-03-01", false),
    ] {
        let mut row = event("e", "2028-02-28");
        row["end_date"] = json!(day);
        assert_eq!(
            normalize_month_calendar(&json!({"entries":[row]}), &window()).is_some(),
            expected
        );
    }
}

#[test]
fn calendar_time_ends_later_on_the_same_day() {
    let mut row = event("e", "2028-02-29");
    row["end_time"] = json!("23:59");
    for time in [
        "00:00", "09:30", "23:58", "23:59", "24:00", "09:60", "０9:30",
    ] {
        row["start_time"] = json!(time);
        assert_eq!(
            normalize_month_calendar(&json!({"entries":[row]}), &window()).is_some(),
            ["00:00", "09:30", "23:58"].contains(&time),
            "{time:?}"
        );
    }
}

#[test]
fn padded_model_clocks_are_canonicalized_before_comparison_and_storage() {
    for (start, end, expected) in [
        (" 9:30", "09:31", Some(("09:30", "09:31"))),
        ("08:30", " 9:30", Some(("08:30", "09:30"))),
        (" 9:30", "09:30", None),
        (" 9:30", "08:30", None),
    ] {
        let mut row = event("e", "2028-02-29");
        row["start_time"] = json!(start);
        row["end_time"] = json!(end);
        let result = normalize_month_calendar(&json!({"entries":[row]}), &window());
        assert_eq!(
            result.as_ref().map(|entries| (
                entries[0]["start_time"].as_str().unwrap(),
                entries[0]["end_time"].as_str().unwrap()
            )),
            expected
        );
    }
}
