use jiff::civil::{Date, Time};
use serde_json::{json, Value};
use t2_rules::{
    planning::preparation_targets,
    policy::{contact_block, Availability, ContactBlock, ContactContext, QuietHours},
    schedule::normalize_schedule_blocks,
};

fn time(minute: i16) -> Time {
    Time::new((minute / 60) as i8, (minute % 60) as i8, 0, 0).unwrap()
}

#[test]
fn quiet_hours_equal_clockwise_distance_comparison() {
    // Minute resolution; every clock value is used as a start and an end.
    for start in 0..1440 {
        for width in [0, 1, 29, 60, 121, 720, 1439] {
            let end = (start + width) % 1440;
            let quiet = QuietHours {
                start: time(start),
                end: time(end),
            };
            for position in [0, 1, width / 2, width, width + 1, 1439] {
                let now = (start + position) % 1440;
                assert_eq!(
                    quiet.contains(time(now)),
                    (now - start).rem_euclid(1440) < width
                );
            }
        }
    }
}

#[test]
fn contact_is_permitted_exactly_when_no_live_veto_applies() {
    for flags in 0u16..256 {
        let bit = |n| flags & (1u16 << n) != 0u16;
        for (availability, blocks) in [
            (Availability::Blocked, true),
            (Availability::Unknown, false),
            (Availability::Delayed, false),
            (Availability::Free, false),
        ] {
            let context = ContactContext {
                archived: bit(0),
                enabled: !bit(1),
                account_local_time: time(30),
                quiet_hours: bit(2).then_some(QuietHours {
                    start: time(1439),
                    end: time(60),
                }),
                feedback_reduce_today: bit(3),
                availability,
                reply_in_progress: bit(4),
                contact_in_progress: bit(5),
                sent_by_role: u32::from(bit(6)),
                role_daily_limit: bit(7).then_some(1),
            };
            assert_eq!(
                contact_block(&context).is_none(),
                flags & 63 == 0 && !blocks && !(bit(6) && bit(7))
            );
            if context.archived {
                assert_eq!(contact_block(&context), Some(ContactBlock::Archived));
            }
        }
    }
}

#[test]
fn planning_selects_current_day_and_prepares_next_month_at_its_boundary() {
    let mut day = Date::constant(2000, 1, 1);
    let cutoff = time(21 * 60);
    // Includes a full Gregorian leap-year cycle with a non-leap century.
    for _ in 0..146097 {
        let tomorrow = day.tomorrow().unwrap();
        for (at, include_tomorrow) in [(time(1259), false), (cutoff, true)] {
            let (months, days) = preparation_targets(day.to_datetime(at), cutoff);
            assert_eq!(days[0], day);
            assert_eq!(days.get(1).copied(), include_tomorrow.then_some(tomorrow));
            assert_eq!(days.len(), 1 + usize::from(include_tomorrow));
            let next_month = tomorrow.month() != day.month();
            assert_eq!(months[0], day.first_of_month());
            assert_eq!(months.get(1).copied(), next_month.then_some(tomorrow));
            assert_eq!(months.len(), 1 + usize::from(next_month));
        }
        day = tomorrow;
    }
}

fn clock(minute: usize) -> String {
    format!("{:02}:{:02}", minute / 60, minute % 60)
}

#[test]
fn schedule_accepts_only_canonical_end_minutes_and_covers_the_entire_day() {
    for hour in 0..100 {
        for minute in 0..100 {
            let end = format!("{hour:02}:{minute:02}");
            let result =
                normalize_schedule_blocks(&json!([{"start":"00:00","end":end,"activity":"A"}]));
            assert_eq!(
                result.is_ok(),
                minute < 60
                    && (hour < 24 || (hour == 24 && minute == 0))
                    && (hour, minute) != (0, 0)
            );
            if let Ok(blocks) = result {
                assert_eq!(blocks[0]["end"], end);
                assert_eq!(blocks.last().unwrap()["end"], "24:00");
                assert!(blocks.windows(2).all(|w| w[0]["end"] == w[1]["start"]));
            }
        }
    }
    for invalid in [
        "１:２０",
        "1:20",
        "01:2",
        "01:02 ",
        " 1:02",
        "00:０0",
        "00/20",
        "00:+2",
    ] {
        assert!(normalize_schedule_blocks(
            &json!([{"start":"00:00","end":invalid,"activity":"A"}])
        )
        .is_err());
    }
}

#[test]
fn overlapping_blocks_leave_no_gaps_or_duplicates_and_keep_sorted_priority() {
    // A separate minute-by-minute reference chooses the earliest (start,end,index)
    // covering that minute. Check activity identity as well as continuous coverage.
    for seed in 0..64usize {
        let mut intervals = Vec::new();
        let mut rows = Vec::new();
        for i in 0..12usize {
            let start = (seed * 59 + i * 241) % 1440;
            let end = (start + 1 + ((seed + i) * 97) % 540).min(1440);
            let name = format!("activity-{i}");
            rows.push(json!({"start":clock(start),"end":clock(end),"activity":name}));
            intervals.push((start, end, i, name));
        }
        let blocks = normalize_schedule_blocks(&Value::Array(rows)).unwrap();
        let mut actual = Vec::new();
        for block in &blocks {
            let parse = |text: &str| {
                let (h, m) = text.split_once(':').unwrap();
                h.parse::<usize>().unwrap() * 60 + m.parse::<usize>().unwrap()
            };
            let start = parse(block["start"].as_str().unwrap());
            let end = parse(block["end"].as_str().unwrap());
            assert_eq!(start, actual.len());
            assert!(end > start);
            actual.resize(end, block["activity"].as_str().unwrap());
        }
        assert_eq!(actual.len(), 1440);
        for (min, item) in actual.into_iter().enumerate() {
            let expected = intervals
                .iter()
                .filter(|(s, e, _, _)| *s <= min && min < *e)
                .min()
                .map(|v| v.3.as_str())
                .unwrap_or("状态未知");
            assert_eq!(item, expected);
        }
    }
}
