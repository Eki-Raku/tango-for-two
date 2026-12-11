use jiff::civil::Time;
use serde_json::{json, Value};

pub const SCHEDULE_ACTIVITY_TYPES: &[&str] = &[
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

// The wire format is ASCII HH:MM; midnight at the end of a day is 24:00.
pub(crate) fn minute(value: &str) -> Option<u32> {
    let [a, b, b':', c, d] = *value.as_bytes() else {
        return None;
    };
    if ![a, b, c, d].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let hour = (a - b'0') * 10 + (b - b'0');
    let minute = (c - b'0') * 10 + (d - b'0');
    (minute < 60 && (hour < 24 || (hour == 24 && minute == 0)))
        .then_some(u32::from(hour) * 60 + u32::from(minute))
}

/// Keep generated blocks ordered and fill uncovered time with unknown status.
#[derive(Debug)]
pub struct InvalidSchedule;

pub fn normalize_schedule_blocks(input: &Value) -> Result<Vec<Value>, InvalidSchedule> {
    normalize(input, false)
}

/// Retained local plans may contain older labels. New shared plans must use
/// published labels so the server can decide whether to run the activity.
pub fn normalize_shared_schedule(input: &Value) -> Result<Vec<Value>, InvalidSchedule> {
    normalize(input, true)
}

fn normalize(input: &Value, require_known_labels: bool) -> Result<Vec<Value>, InvalidSchedule> {
    let rows = input
        .as_array()
        .filter(|rows| (1..=96).contains(&rows.len()))
        .ok_or(InvalidSchedule)?;
    let mut intervals = Vec::with_capacity(rows.len());
    for row in rows {
        let start = row["start"]
            .as_str()
            .and_then(minute)
            .ok_or(InvalidSchedule)?;
        let end = row["end"]
            .as_str()
            .and_then(minute)
            .filter(|end| *end > start)
            .ok_or(InvalidSchedule)?;
        let activity = row["activity"]
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or(InvalidSchedule)?;
        let kind = row["activity_type"]
            .as_str()
            .filter(|kind| SCHEDULE_ACTIVITY_TYPES.contains(kind));
        let interruptibility = row["interruptibility"]
            .as_str()
            .filter(|value| matches!(*value, "free" | "delayed" | "blocked"));
        if require_known_labels && (kind.is_none() || interruptibility.is_none()) {
            return Err(InvalidSchedule);
        }
        intervals.push((
            start,
            end,
            json!({"activity":activity.chars().take(120).collect::<String>(),
            "activity_type":kind.unwrap_or("unknown"),"interruptibility":interruptibility.unwrap_or("unknown"),
            "note":row["note"].as_str().unwrap_or("").chars().take(300).collect::<String>(),
            "commitment_ref":row["commitment_ref"].as_str().filter(|value|value.len()<=128)}),
        ));
    }
    intervals.sort_by_key(|(start, end, _)| (*start, *end));
    let mut result = Vec::new();
    let mut cursor = 0;
    let mut push = |start: u32, end: u32, mut block: Value| {
        let format = |minute| format!("{:02}:{:02}", minute / 60, minute % 60);
        block["start"] = json!(format(start));
        block["end"] = json!(format(end));
        result.push(block);
    };
    let unknown = || {
        json!({"activity":"状态未知","activity_type":"unknown",
        "interruptibility":"unknown","note":"","commitment_ref":null})
    };
    for (start, end, block) in intervals {
        if end <= cursor {
            continue;
        }
        if start > cursor {
            push(cursor, start, unknown());
        }
        push(start.max(cursor), end, block);
        cursor = end;
    }
    if cursor < 1440 {
        push(cursor, 1440, unknown());
    }
    Ok(result)
}

/// Published blocks cover a half-open interval in the role's local wall clock.
pub fn contains_clock(block: &Value, clock: &str) -> bool {
    block["start"].as_str().is_some_and(|start| start <= clock)
        && block["end"].as_str().is_some_and(|end| clock < end)
}

pub fn current_slot(blocks: &[Value], time: Time) -> Option<usize> {
    let clock = time.strftime("%H:%M").to_string();
    blocks
        .iter()
        .position(|block| contains_clock(block, &clock))
}
