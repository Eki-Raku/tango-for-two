//! Compare the SQL date-threshold representation with the local calendar date
//! produced directly by the bundled time-zone database around every transition.
//! Run with the same Jiff features as the game and server:
//! cargo test -p t2-rules --features jiff/tzdb-bundle-always,jiff/tz-fat --test time_boundary_properties -- --ignored
use jiff::{tz, Timestamp};
use t2_rules::time::local_date_boundary;

#[test]
#[ignore = "scans 200 years of transitions in the installed time-zone database"]
fn thresholds_match_local_dates_on_both_sides_of_transitions() {
    let start: Timestamp = "1850-01-01T00:00:00Z".parse().unwrap();
    let end: Timestamp = "2050-01-01T00:00:00Z".parse().unwrap();
    let mut transitions = 0;
    let mut comparisons = 0;
    let mut zones = 0;
    for name in tz::db().available() {
        let zone = tz::TimeZone::get(name.as_str()).unwrap();
        zones += 1;
        for transition in zone.following(start).take_while(|t| t.timestamp() < end) {
            let at = transition.timestamp();
            transitions += 1;
            let day = zone.to_datetime(at).date();
            for target in [day.yesterday().unwrap(), day, day.tomorrow().unwrap()] {
                let boundary = local_date_boundary(&zone, target).unwrap();
                let check = |sample: Timestamp| {
                    let selected = sample >= boundary.first
                        && !boundary
                            .previous_date
                            .as_ref()
                            .is_some_and(|r| r.contains(&sample));
                    assert_eq!(
                        selected,
                        zone.to_datetime(sample).date() >= target,
                        "zone={name}, transition={at}, target={target}, sample={sample}"
                    );
                };
                for instant in [
                    Some(at),
                    Some(boundary.first),
                    boundary.previous_date.as_ref().map(|r| r.start),
                    boundary.previous_date.as_ref().map(|r| r.end),
                ]
                .into_iter()
                .flatten()
                {
                    for offset in [-1, 0, 1] {
                        check(Timestamp::from_second(instant.as_second() + offset).unwrap());
                        comparisons += 1;
                    }
                }
            }
        }
    }
    assert!(zones > 0 && transitions > 0 && comparisons > 0);
    println!("{zones} zones, {transitions} transitions, {comparisons} comparisons");
}

/// On a constant-offset interval, "local date >= day" means
/// "UTC second >= nominal midnight - offset". Its value can therefore only
/// switch at that threshold or at an offset transition. Compare every switch
/// of the independent interval construction with the production boundaries.
#[test]
#[ignore = "exhaustive scan of every calendar day with release time-zone data"]
fn every_civil_date_has_exactly_the_expected_utc_intervals() {
    use jiff::civil::Date;
    const DAY: i64 = 86400;
    const MARGIN: i64 = 2 * DAY;
    let first: Timestamp = "1850-01-01T00:00:00Z".parse().unwrap();
    let last: Timestamp = "2050-01-01T00:00:00Z".parse().unwrap();
    let prehistory = Timestamp::from_second(first.as_second() - MARGIN).unwrap();
    let mut checked = 0_u64;
    let mut split = 0;
    let mut zones = 0;
    for name in tz::db().available() {
        let zone = tz::TimeZone::get(name.as_str()).unwrap();
        let mut changes = vec![(prehistory.as_second(), zone.to_offset(prehistory).seconds())];
        for t in zone
            .following(prehistory)
            .take_while(|t| t.timestamp().as_second() <= last.as_second() + MARGIN)
        {
            changes.push((t.timestamp().as_second(), t.offset().seconds()));
        }
        assert!(changes
            .iter()
            .all(|(_, off)| i64::from(*off).abs() < MARGIN));
        let mut day = Date::constant(1850, 1, 1);
        let mut offset_index = 0;
        let mut expected = Vec::with_capacity(4);
        zones += 1;
        for midnight in (first.as_second()..last.as_second()).step_by(DAY as usize) {
            let lower = midnight - MARGIN;
            let upper = midnight + MARGIN;
            while changes
                .get(offset_index + 1)
                .is_some_and(|(start, _)| *start <= lower)
            {
                offset_index += 1;
            }
            expected.clear();
            let mut active = false;
            let mut segment_start = lower;
            let mut segment = offset_index;
            while segment_start < upper {
                let segment_end = changes
                    .get(segment + 1)
                    .map_or(upper, |(at, _)| upper.min(*at));
                let threshold = midnight - i64::from(changes[segment].1);
                let active_here = segment_start >= threshold;
                if active != active_here {
                    expected.push(segment_start);
                }
                active = active_here;
                if segment_start < threshold && threshold < segment_end {
                    expected.push(threshold);
                    active = true;
                }
                segment_start = segment_end;
                segment += 1;
            }
            assert!(active);
            let actual = local_date_boundary(&zone, day).unwrap();
            let base = std::iter::once(actual.first);
            let extra = actual.previous_date.map(|r| [r.start, r.end]);
            if extra.is_some() {
                split += 1;
            }
            assert!(
                base.chain(extra.into_iter().flatten())
                    .eq(expected.iter().map(|&s| Timestamp::from_second(s).unwrap())),
                "zone={name} day={day} expected UTC switches={expected:?}"
            );
            checked += 1;
            day = day.tomorrow().unwrap();
        }
    }
    assert!(zones > 0 && split > 0);
    println!("{zones} zones, {checked} date thresholds, {split} thresholds with a rollback across midnight");
}
