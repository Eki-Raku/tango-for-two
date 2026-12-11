use jiff::civil::{date, Time};
use serde_json::json;
use t2_rules::{
    calendar::CalendarSource::{Local, Shared},
    schedule::current_slot,
};

#[test]
fn current_slot_covers_every_minute_and_honors_the_first_covering_block() {
    let blocks = json!([
        {"start":"00:00","end":"06:30","activity_type":"sleep"},
        {"start":"06:30","end":"12:00","activity_type":"unknown"},
        {"start":"08:00","end":"08:30","activity_type":"work"},
        {"start":"18:00","end":"24:00","activity_type":"personal"},
    ]);
    for minute in 0..1440 {
        let expected = match minute {
            0..390 => Some(0),
            390..720 => Some(1),
            1080..1440 => Some(3),
            _ => None,
        };
        for second in [0, 59] {
            let time = Time::new((minute / 60) as i8, (minute % 60) as i8, second, 0).unwrap();
            assert_eq!(current_slot(blocks.as_array().unwrap(), time), expected);
        }
    }
}

#[test]
fn published_calendars_keep_cross_month_dates_and_their_weekday_contracts() {
    let source = json!([
        {"entry_key":"phase","entry_kind":"life_phase","start_date":"2024-02-28","end_date":"2024-03-02"},
        {"entry_key":"routine","entry_kind":"recurring_routine","start_date":"2024-02-22","end_date":"2024-03-02","weekdays":[4]},
        {"entry_key":"weekday_event","entry_kind":"calendar_event","start_date":"2024-02-28","end_date":"2024-03-02","weekdays":[5]},
    ]);
    let entries = source.as_array().unwrap();
    let keys = |source: t2_rules::calendar::CalendarSource, date| {
        source
            .entries_on(entries, date)
            .map(|entry| entry["entry_key"].as_str().unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        keys(Local, date(2024, 2, 29)),
        ["phase", "routine", "weekday_event"]
    );
    assert_eq!(keys(Shared, date(2024, 2, 29)), ["phase", "routine"]);
    assert_eq!(keys(Shared, date(2024, 3, 1)), ["phase", "weekday_event"]);
    assert!(keys(Shared, date(2024, 3, 3)).is_empty());
    for (year, month, count) in [(2024, 2, 29), (2026, 2, 28), (2026, 12, 31)] {
        for source in [Local, Shared] {
            let days = source.month_days(entries, date(year, month, 1));
            assert_eq!(days.len(), count as usize);
            assert_eq!(
                days.last().unwrap()["date"],
                json!(date(year, month, count))
            );
        }
    }
}
