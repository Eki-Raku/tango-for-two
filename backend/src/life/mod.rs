//! Local life state and scheduling rules. Callers use an account-scoped database.

mod schedule;

pub use schedule::*;
pub use t2_rules::{calendar::CalendarSource, schedule::current_slot};

mod activity;
pub use activity::*;

mod calendar;
pub use calendar::*;

mod planning_worker;
pub use planning_worker::{claim_planning_round, PlanningClaim};

mod event_plan;
pub use event_plan::*;

mod contact;
pub use contact::*;

mod deep_recall;
pub use deep_recall::*;

mod diary;
pub use diary::*;

fn read_preference(db: &rusqlite::Connection, owner: &str, key: &str) -> crate::DomainResult<serde_json::Value> {
    use rusqlite::OptionalExtension;

    let raw: Option<String> = db.query_row(
        "SELECT value FROM system_settings WHERE owner_user_id=?1 AND key=?2 AND is_encrypted=0",
        rusqlite::params![owner, key],
        |row| row.get(0),
    ).optional()?.flatten();
    // Old or damaged optional preferences fall back to the caller's defaults.
    Ok(raw.and_then(|value| serde_json::from_str(&value).ok()).unwrap_or_default())
}

fn write_preference(
    tx: &rusqlite::Transaction<'_>, owner: &str, key: &str, value: &serde_json::Value,
) -> crate::DomainResult<()> {
    tx.execute(
        "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
         VALUES (?1,?2,?3,0,CURRENT_TIMESTAMP)
         ON CONFLICT(owner_user_id,key) DO UPDATE SET
           value=excluded.value,is_encrypted=0,updated_at=CURRENT_TIMESTAMP",
        rusqlite::params![owner, key, value.to_string()],
    )?;
    Ok(())
}

pub(super) fn active_life_roles(
    db: &rusqlite::Connection,
    owner: &str,
) -> crate::DomainResult<Vec<i64>> {
    let mut query = db.prepare(
        "SELECT c.role_id FROM chat_chapter c
         JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
         WHERE c.user_id=?1 AND c.status='active' AND c.active_marker='active' AND r.archived_at IS NULL
         ORDER BY c.role_id",
    )?;
    let roles = query
        .query_map([owner], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(roles)
}

/// Expires only missed periodic opportunities at account startup. Calendar
/// requests are durable and are checked against their target month on claim.
pub fn resume_periodic_planning(
    tx: &rusqlite::Transaction<'_>,
    owner: &str,
    now: jiff::Timestamp,
) -> crate::DomainResult<()> {
    for lane in [SCHEDULE_LANE, EVENT_PLAN_LANE, LIFE_PLAN_LANE] {
        crate::runtime::lease::resume_periodic_lane(tx, owner, lane, now)?;
    }
    Ok(())
}

pub use t2_rules::model_json::parse_model_json;

#[cfg(test)]
mod tests {
    use super::parse_model_json;

    #[test]
    fn running_planner_claims_waiting_work_and_restart_retains_calendar_requests() {
        use crate::runtime::lease::{self, Job};
        use jiff::SignedDuration;
        use jiff::Timestamp;

        let mut db = crate::storage::test_db();
        let tx = db.transaction().unwrap();
        let tick = Timestamp::new(100, 0).unwrap();
        let next_tick = tick + SignedDuration::from_secs(1);
        super::resume_periodic_planning(&tx, "owner", tick).unwrap();
        for (key, lane) in [
            ("life", super::LIFE_PLAN_LANE),
            ("calendar", super::CALENDAR_LANE),
        ] {
            lease::enqueue(
                &tx,
                "owner",
                Job {
                    key,
                    lane,
                    payload: &serde_json::json!({}),
                    due: tick,
                },
            )
            .unwrap();
        }
        lease::observe_tick(&tx, "owner", super::LIFE_PLAN_LANE, next_tick).unwrap();
        assert_eq!(
            lease::claim(
                &tx,
                "owner",
                super::LIFE_PLAN_LANE,
                next_tick,
                SignedDuration::from_mins(3)
            )
            .unwrap()
            .unwrap()
            .key,
            "life"
        );
        super::resume_periodic_planning(&tx, "owner", next_tick).unwrap();
        assert_eq!(
            lease::claim(
                &tx,
                "owner",
                super::CALENDAR_LANE,
                next_tick,
                SignedDuration::from_mins(3)
            )
            .unwrap()
            .unwrap()
            .key,
            "calendar"
        );
    }

    #[test]
    fn parse_model_json_handles_plain_fenced_and_prose() {
        assert_eq!(parse_model_json(r#"{"ok":true}"#).unwrap()["ok"], true);
        assert_eq!(
            parse_model_json("```json\n{\"items\": [1, 2]}\n```").unwrap()["items"][1],
            2
        );
        assert_eq!(
            parse_model_json("```JSON\n[\"a\", \"b\"]\n```").unwrap()[0],
            "a"
        );
        assert_eq!(parse_model_json("```\n{\"x\": 7}\n```").unwrap()["x"], 7);
        assert_eq!(
            parse_model_json("Sure, here is the result:\n```\n[\"note\"]\n```\nHope this helps!")
                .unwrap()[0],
            "note"
        );
        assert!(parse_model_json("not json").is_none());
    }

    #[test]
    fn parse_model_json_repairs_literal_line_breaks_without_removing_escaped_ones() {
        let raw = "{\"messages\n\":[{\"type\":\"text\",\"content\":\"没有\n对齐\\n重新对折\"}]}";
        let value = parse_model_json(raw).unwrap();
        assert_eq!(value["messages"][0]["content"], "没有对齐\n重新对折");
    }
}
