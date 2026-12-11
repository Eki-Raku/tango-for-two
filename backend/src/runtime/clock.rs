use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::SignedDuration;
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension};

use crate::{DomainResult, T2Error};

pub(super) const CLOCK_KEY: &str = "development_clock.account.v1";

#[derive(Clone, Copy, Debug)]
pub struct ClockSample {
    pub business: Timestamp,
    pub real: Timestamp,
}

impl ClockSample {
    pub fn at(real: Timestamp) -> Self {
        Self {
            business: real,
            real,
        }
    }
}

/// Account business time is stored as UTC and interpreted in the account's IANA zone.
#[derive(Clone, Debug)]
pub struct BusinessClock {
    zone: TimeZone,
    offset: SignedDuration,
}

impl BusinessClock {
    /// Read through the caller's account-scoped connection. A development
    /// offset applies only when the runtime explicitly enables simulation.
    pub fn for_account(db: &Connection, owner: &str, simulate: bool) -> DomainResult<Self> {
        let zone: Option<String> = db
            .query_row(
                "SELECT timezone_name FROM user WHERE user_id=?1",
                [owner],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let zone = zone
            .and_then(|name| TimeZone::get(&name).ok())
            .unwrap_or(jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区"));
        let mut offset = SignedDuration::ZERO;
        if simulate {
            let raw: Option<String> = db.query_row(
                "SELECT value FROM system_settings WHERE owner_user_id=?1 AND key=?2 AND is_encrypted=0",
                [owner, CLOCK_KEY],
                |row| row.get(0),
            ).optional()?.flatten();
            if let Some(raw) = raw {
                let state: serde_json::Value = serde_json::from_str(&raw)?;
                let millis = state["offset_seconds"].as_f64().unwrap_or(0.0) * 1000.0;
                if !millis.is_finite() || millis.abs() >= i64::MAX as f64 {
                    return Err(T2Error::Validation("invalid business clock offset".into()));
                }
                offset = SignedDuration::from_millis(millis.round() as i64);
            }
        }
        Ok(Self::new(zone, offset))
    }

    pub fn new(zone: TimeZone, offset: SignedDuration) -> Self {
        Self { zone, offset }
    }

    pub fn business_utc(&self, observed_utc: Timestamp) -> Option<Timestamp> {
        observed_utc.checked_add(self.offset).ok()
    }

    pub fn local_date(&self, business_utc: Timestamp) -> Date {
        business_utc.to_zoned(self.zone.clone()).date()
    }

    pub fn now_utc_for_account(db: &Connection, owner: &str) -> Timestamp {
        Self::sample_for_account(db, owner).business
    }

    pub fn sample_for_account(db: &Connection, owner: &str) -> ClockSample {
        let real = Timestamp::now();
        let business = Self::for_account(db, owner, cfg!(debug_assertions))
            .ok()
            .and_then(|clock| clock.business_utc(real))
            .unwrap_or(real);
        ClockSample { business, real }
    }
}

/// Time without an active runtime. Consumers skip scheduled history through `resumed_at`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OfflineGap {
    pub last_observed_at: Timestamp,
    pub resumed_at: Timestamp,
}

impl OfflineGap {
    pub fn between(last_observed_at: Timestamp, resumed_at: Timestamp) -> Option<Self> {
        (resumed_at > last_observed_at).then_some(Self {
            last_observed_at,
            resumed_at,
        })
    }

    pub fn missed(&self, due_at: Timestamp) -> bool {
        self.last_observed_at < due_at && due_at < self.resumed_at
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_clock_uses_its_zone_and_only_opt_in_offset() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE user(user_id,timezone_name);
             CREATE TABLE system_settings(owner_user_id,key,value,is_encrypted);
             INSERT INTO user VALUES ('a','America/New_York'),('b','Asia/Tokyo');",
        )
        .unwrap();
        db.execute(
            "INSERT INTO system_settings VALUES ('a',?1,?2,0)",
            [CLOCK_KEY, r#"{"offset_seconds":3600.25}"#],
        )
        .unwrap();
        let now = jiff::civil::DateTime::new(2025, 3, 10, 3, 30, 0, 0)
            .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
            .unwrap();
        let regular = BusinessClock::for_account(&db, "a", false).unwrap();
        let simulated = BusinessClock::for_account(&db, "a", true).unwrap();
        let other = BusinessClock::for_account(&db, "b", true).unwrap();
        assert_eq!(regular.business_utc(now), Some(now));
        assert_eq!(regular.local_date(now).day() - 1, 8);
        let shifted = simulated.business_utc(now).unwrap();
        assert_eq!(
            shifted.duration_since(now),
            SignedDuration::from_millis(3_600_250)
        );
        assert_eq!(simulated.local_date(shifted).day() - 1, 9);
        assert_eq!(other.business_utc(now), Some(now));
        assert_eq!(other.local_date(now).day() - 1, 9);
    }

    #[test]
    fn local_day_boundary_follows_spring_and_autumn_offsets() {
        let clock = BusinessClock::new(
            jiff::tz::TimeZone::get("America/New_York").expect("内置 IANA 时区"),
            SignedDuration::ZERO,
        );
        for (month, day, midnight_utc_hour) in [(3, 9, 5), (3, 10, 4), (11, 2, 4), (11, 3, 5)] {
            let midnight = jiff::civil::DateTime::new(2025, month, day, midnight_utc_hour, 0, 0, 0)
                .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
                .unwrap();
            assert_eq!(
                clock.local_date(midnight),
                Date::new(2025, month, day).unwrap()
            );
            assert_eq!(
                clock.local_date(midnight - SignedDuration::from_secs(1)),
                clock.local_date(midnight).yesterday().unwrap()
            );
        }
    }

    #[test]
    fn offline_gap_excludes_resume_tick_and_backwards_clock() {
        let before = Timestamp::new(100, 0).unwrap();
        let after = Timestamp::new(200, 0).unwrap();
        let gap = OfflineGap::between(before, after).unwrap();
        assert!(gap.missed(before + SignedDuration::from_secs(1)));
        assert!(!gap.missed(before));
        assert!(!gap.missed(after));
        assert!(OfflineGap::between(after, before).is_none());
    }
}
