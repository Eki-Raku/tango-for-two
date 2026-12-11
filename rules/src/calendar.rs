use jiff::civil::{Date, Time};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(serde::Deserialize, serde::Serialize)]
pub struct Entry {
    pub entry_key: String,
    pub entry_kind: String,
    pub title: String,
    pub start_date: Date,
    pub end_date: Date,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    pub activity_type: String,
    pub constraint_level: String,
    pub status: String,
    #[serde(default)]
    pub details: Details,
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Details {
    #[serde(default)]
    pub blocked_activity_types: Vec<String>,
    #[serde(default)]
    pub allowed_activity_types: Vec<String>,
    #[serde(default)]
    pub note: String,
}

fn activity_type(value: &str) -> bool {
    value == "unknown" || crate::schedule::SCHEDULE_ACTIVITY_TYPES.contains(&value)
}

pub fn validated_entries(value: &Value, input: &Value) -> Option<Vec<Entry>> {
    calendar_entries(value, input, false)
}

pub fn valid_local_entries(value: &Value, input: &Value) -> Option<Vec<Entry>> {
    calendar_entries(value, input, true)
}

fn calendar_minute(clock: &mut String) -> Option<u32> {
    if let Some(minute) = crate::schedule::minute(clock) {
        return (minute < 1440).then_some(minute);
    }
    // Older model output can pad a one-digit hour with a space.
    if clock.len() != 5 {
        return None;
    }
    let time = Time::strptime("%H:%M", &*clock).ok()?;
    *clock = format!("{:02}:{:02}", time.hour(), time.minute());
    Some(u32::from(time.hour() as u8) * 60 + u32::from(time.minute() as u8))
}

fn calendar_entries(value: &Value, input: &Value, drop_invalid: bool) -> Option<Vec<Entry>> {
    let entries = value["entries"].as_array()?;
    if entries.len() > 64 {
        return None;
    }
    let date = |key: &str| Date::strptime("%Y-%m-%d", input[key].as_str()?).ok();
    let (start, end) = (date("window_start")?, date("window_end")?);
    if start > end {
        return None;
    }
    let mut keys = std::collections::HashSet::new();
    let mut items = Vec::with_capacity(entries.len());
    for value in entries {
        let mut item: Entry = match Entry::deserialize(value) {
            Ok(item) => item,
            Err(_) if drop_invalid => continue,
            Err(_) => return None,
        };
        item.entry_key = item.entry_key.trim().to_owned();
        item.title = item.title.trim().to_owned();
        item.weekdays.sort_unstable();
        item.weekdays.dedup();
        let times_valid = match (&mut item.start_time, &mut item.end_time) {
            (None, None) => true,
            (Some(a), Some(b)) => calendar_minute(a)
                .zip(calendar_minute(b))
                .is_some_and(|(a, b)| a < b),
            _ => false,
        };
        if item.entry_key.is_empty()
            || item.entry_key.chars().count() > 96
            || item.title.is_empty()
            || item.title.chars().count() > 120
            || item.start_date < start
            || item.start_date > end
            || item.end_date < item.start_date
            || !times_valid
            || !matches!(
                item.entry_kind.as_str(),
                "life_phase" | "recurring_routine" | "calendar_event"
            )
            || (item.entry_kind == "recurring_routine" && item.weekdays.is_empty())
            || item.weekdays.iter().any(|day| !(1..=7).contains(day))
            || !activity_type(&item.activity_type)
            || !matches!(item.constraint_level.as_str(), "soft" | "hard")
            || !matches!(item.status.as_str(), "tentative" | "confirmed")
            || item.details.note.chars().count() > 240
            || item
                .details
                .blocked_activity_types
                .iter()
                .chain(&item.details.allowed_activity_types)
                .any(|kind| !activity_type(kind))
            || !keys.insert(item.entry_key.clone())
        {
            if drop_invalid {
                continue;
            }
            return None;
        }
        items.push(item);
    }
    (entries.is_empty() || !items.is_empty()).then_some(items)
}

/// Validate one cloud planning window with the same entry rules as local calendars.
pub fn normalize_month_calendar(value: &Value, input: &Value) -> Option<Value> {
    let mut entries = validated_entries(value, input)?;
    let end = Date::strptime("%Y-%m-%d", input["window_end"].as_str()?).ok()?;
    if entries.iter().any(|entry| entry.end_date > end) {
        return None;
    }
    entries.sort_by(|a, b| {
        a.start_date
            .cmp(&b.start_date)
            .then_with(|| a.entry_key.cmp(&b.entry_key))
    });
    serde_json::to_value(entries).ok()
}

/// SQLite stores normalized date strings and only applies weekday limits to
/// routines. The shared calendar may specify weekdays on any entry.
#[derive(Clone, Copy)]
pub enum CalendarSource {
    Local,
    Shared,
}

impl CalendarSource {
    pub fn entries_on(self, entries: &[Value], day: Date) -> impl Iterator<Item = &Value> {
        let date = day.to_string();
        let weekday = day.weekday().to_monday_one_offset() as u64;
        entries.iter().filter(move |entry| {
            let start = entry["start_date"].as_str();
            let end = entry["end_date"].as_str();
            let weekdays = entry["weekdays"].as_array();
            let matches_weekday =
                |days: &Vec<Value>| days.iter().any(|d| d.as_u64() == Some(weekday));
            match self {
                Self::Local => {
                    start.is_some_and(|start| start <= date.as_str())
                        && end.is_some_and(|end| date.as_str() <= end)
                        && (entry["entry_kind"] != "recurring_routine"
                            || weekdays.is_some_and(matches_weekday))
                }
                Self::Shared => {
                    let parse = |text: &str| text.parse::<Date>().ok();
                    start.and_then(parse).is_some_and(|start| start <= day)
                        && end.and_then(parse).is_some_and(|end| day <= end)
                        && weekdays.is_none_or(|days| days.is_empty() || matches_weekday(days))
                }
            }
        })
    }

    pub fn month_days(self, entries: &[Value], first: Date) -> Vec<Value> {
        std::iter::successors(Some(first), |date| date.tomorrow().ok())
            .take_while(|date| date.month() == first.month())
            .map(|date| json!({"date": date, "entries": self.entries_on(entries, date).collect::<Vec<_>>()}))
            .collect()
    }
}
