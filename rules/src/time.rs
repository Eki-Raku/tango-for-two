use std::ops::Range;

use jiff::{
    civil::{Date, DateTime, Time},
    tz::{AmbiguousOffset, AmbiguousZoned, TimeZone},
    Timestamp, Zoned,
};

pub struct LocalDateBoundary {
    pub first: Timestamp,
    /// A rollback can briefly return to the previous date after the first midnight.
    pub previous_date: Option<Range<Timestamp>>,
}

/// The threshold for dates on or after `day`. A skipped date shares the next date's threshold.
pub fn local_date_boundary(zone: &TimeZone, day: Date) -> Option<LocalDateBoundary> {
    let local = zone.to_ambiguous_timestamp(day.to_datetime(Time::MIN));
    match local.offset() {
        AmbiguousOffset::Gap { .. } => Some(LocalDateBoundary {
            first: after_gap(zone, local.earlier().ok()?, local.later().ok()?)?,
            previous_date: None,
        }),
        AmbiguousOffset::Fold { .. } => {
            let first = local.earlier().ok()?;
            let repeated = local.later().ok()?;
            let rollback = zone.following(first).next()?.timestamp();
            Some(LocalDateBoundary {
                first,
                previous_date: (rollback < repeated).then_some(rollback..repeated),
            })
        }
        AmbiguousOffset::Unambiguous { .. } => Some(LocalDateBoundary {
            first: local.earlier().ok()?,
            previous_date: None,
        }),
    }
}

pub fn local_day_start(zone: &TimeZone, day: Date) -> Option<Zoned> {
    let first = local_date_boundary(zone, day)?.first;
    (zone.to_datetime(first).date() == day).then(|| first.to_zoned(zone.clone()))
}

pub fn next_local_day_start(zone: &TimeZone, day: Date) -> Option<Timestamp> {
    Some(local_date_boundary(zone, day.tomorrow().ok()?)?.first)
}

/// 跳过不存在的本地时间，重复的墙上时刻采用先发生的一次。
pub fn first_local_instant(zone: &TimeZone, local: DateTime) -> Option<Zoned> {
    existing_local(zone, local)?.earlier().ok()
}

pub fn first_available_local_instant(zone: &TimeZone, local: DateTime) -> Option<Timestamp> {
    let instant = zone.to_ambiguous_timestamp(local);
    match instant.offset() {
        AmbiguousOffset::Gap { .. } => {
            after_gap(zone, instant.earlier().ok()?, instant.later().ok()?)
        }
        _ => instant.earlier().ok(),
    }
}

fn after_gap(zone: &TimeZone, earlier: Timestamp, later: Timestamp) -> Option<Timestamp> {
    let transition = zone.following(earlier).next()?.timestamp();
    (transition <= later).then_some(transition)
}

fn existing_local(zone: &TimeZone, local: DateTime) -> Option<AmbiguousZoned> {
    let instant = zone.to_ambiguous_zoned(local);
    if matches!(instant.offset(), AmbiguousOffset::Gap { .. }) {
        return None;
    }
    Some(instant)
}
