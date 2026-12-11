use super::*;
use crate::runtime::clock::ClockSample;

fn fixture() -> Connection {
    let db = crate::storage::test_db();
    db.execute_batch(
        "INSERT INTO role_character(owner_user_id,role_id,role_name,base_valence,base_arousal,
          base_control,base_trust,base_distance,base_boundary,valence,arousal,control,trust,
          distance,boundary,created_at,updated_at)
          VALUES ('owner',1,'角色',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
         INSERT INTO chat_chapter(id,user_id,role_id,lineage_id,title,status,active_marker,created_at,updated_at)
          VALUES (1,'owner',1,'test-lineage','初次对话','active','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
    ).unwrap();
    db
}

#[test]
fn player_can_only_fill_the_current_month_in_the_role_timezone() {
    use crate::life::ensure_current_month_calendar;

    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let november = Date::new(2026, 11, 1).unwrap();
    let december = Date::new(2026, 12, 1).unwrap();
    let now = jiff::civil::DateTime::new(2026, 11, 30, 16, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    let clock = ClockSample::at(now);

    assert!(matches!(
        ensure_current_month_calendar(&tx, "owner", 1, november, clock),
        Err(T2Error::Validation(_))
    ));
    let january = december.checked_add(Span::new().months(1)).ok().unwrap();
    assert!(matches!(
        ensure_current_month_calendar(&tx, "owner", 1, january, clock),
        Err(T2Error::Validation(_))
    ));
    assert_eq!(
        tx.query_row("SELECT count(*) FROM role_calendar_plan_run", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
    for _ in 0..2 {
        let plan = ensure_current_month_calendar(&tx, "owner", 1, december, clock).unwrap();
        assert_eq!(plan["timezone_name"], "Asia/Shanghai");
        assert_eq!(plan["status"], "pending");
        assert_eq!(plan["generation_version"], 1);
    }
}

#[test]
fn worker_prepares_the_next_local_day_and_month_before_publication() {
    use crate::life::{claim_planning_round, enqueue_due_calendars, CALENDAR_LANE};

    let zone = jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区");
    for day_of_month in [15, 31] {
        let mut db = fixture();
        let tx = db.transaction().unwrap();
        let date = Date::new(2026, 12, day_of_month).unwrap();
        let tomorrow = date.tomorrow().unwrap();
        let month = tomorrow.first_of_month();
        let before = t2_rules::time::first_local_instant(&zone, date.at(20, 59, 59, 0))
            .unwrap()
            .timestamp();
        let evening = before + jiff::SignedDuration::from_secs(1);
        let midnight = t2_rules::time::first_local_instant(&zone, tomorrow.at(0, 0, 0, 0))
            .unwrap()
            .timestamp();
        tx.execute_batch(
            "INSERT INTO role_calendar_plan_run(user_id,role_id,lineage_id,timeline_id,
             window_start,window_end,generation_version,timezone_name,status,attempt_count,
             prompt_version,generated_at,created_at,updated_at)
             VALUES ('owner',1,'test-lineage',1,'2026-12-01','2026-12-31',1,'Asia/Shanghai',
               'ready',1,'fixture',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
        )
        .unwrap();
        let blocks = |activity: &str| {
            json!({"blocks":[{"start":"00:00","end":"24:00","activity":activity,
                "activity_type":"leisure","interruptibility":"free"}]})
        };
        let planning_clock = ClockSample::at(before);
        let first = claim_planning_round(&tx, "owner", planning_clock)
            .unwrap()
            .unwrap();
        assert_eq!(first.lane, SCHEDULE_LANE);
        assert_eq!(
            first.input(&tx, "owner", planning_clock).unwrap()["date"],
            date.to_string()
        );
        first
            .settle(
                &tx,
                "owner",
                planning_clock,
                Some(&blocks("当日活动")),
                false,
            )
            .unwrap();

        if day_of_month == 31 {
            let owed = claim_planning_round(&tx, "owner", planning_clock)
                .unwrap()
                .unwrap();
            assert_eq!(owed.lane, CALENDAR_LANE);
            let input = owed.input(&tx, "owner", planning_clock).unwrap();
            assert_eq!(input["window_start"], "2027-01-01");
            assert_eq!(input["window_end"], "2027-01-31");
            let prepared = json!({"entries":[{"entry_key":"next-month-appointment",
                "entry_kind":"calendar_event","title":"新月预约","start_date":"2027-01-01",
                "end_date":"2027-01-01","activity_type":"leisure","constraint_level":"soft","status":"confirmed"}]});
            owed.bind_input(&tx, "owner", planning_clock, &input)
                .unwrap();
            owed.settle(&tx, "owner", planning_clock, Some(&prepared), false)
                .unwrap();
            let hidden = calendar_month(&tx, "owner", 1, month, before).unwrap();
            assert_eq!(hidden["generation_version"], 0);
            assert_eq!(hidden["days"], json!([]));
            assert_eq!(
                calendar_day(&tx, "owner", 1, tomorrow, before).unwrap()["entries"],
                json!([])
            );
        }
        let next_version = || {
            tx.query_row(
            "SELECT generation_version FROM role_daily_schedule WHERE user_id='owner' AND role_id=1 AND schedule_date=?1",
            [tomorrow.to_string()],
            |row| row.get::<_, i64>(0),
        ).optional().unwrap()
        };
        assert_eq!(next_version(), None);
        let evening_clock = ClockSample::at(evening);
        let draft = claim_planning_round(&tx, "owner", evening_clock)
            .unwrap()
            .unwrap();
        assert_eq!(draft.lane, SCHEDULE_LANE);
        let input = draft.input(&tx, "owner", evening_clock).unwrap();
        assert_eq!(input["date"], tomorrow.to_string());
        if day_of_month == 31 {
            assert_eq!(input["calendar"][0]["title"], "新月预约");
        }
        draft
            .settle(
                &tx,
                "owner",
                evening_clock,
                Some(&blocks("次日活动")),
                false,
            )
            .unwrap();
        assert_eq!(next_version(), Some(1));
        assert_eq!(
            calendar_day(&tx, "owner", 1, tomorrow, evening).unwrap()["schedule"],
            Value::Null
        );
        assert_eq!(
            today_schedule(&tx, "owner", 1, evening).unwrap()["blocks"][0]["activity"],
            "当日活动"
        );
        enqueue_published_schedules(&tx, "owner", ClockSample::at(midnight)).unwrap();
        enqueue_due_calendars(&tx, "owner", ClockSample::at(midnight)).unwrap();
        let published = today_schedule(&tx, "owner", 1, midnight).unwrap();
        assert_eq!(published["generation_version"], 1);
        assert_eq!(published["blocks"][0]["activity"], "次日活动");
        assert_eq!(next_version(), Some(1));
        if day_of_month == 31 {
            let published = calendar_month(&tx, "owner", 1, month, midnight).unwrap();
            assert_eq!(published["generation_version"], 1);
            assert_eq!(published["days"][0]["entries"][0]["title"], "新月预约");
        }
    }
}

#[test]
fn calendar_fences_changed_chapters_roles_and_invalid_generated_dates() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let now = jiff::civil::DateTime::new(2026, 11, 14, 6, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    assert_eq!(
        ensure_today_schedule(&tx, "owner", 1, ClockSample::at(now)).unwrap()["status"],
        "unavailable"
    );
    let next_month = Date::new(2026, 12, 1).unwrap();
    for _ in 0..2 {
        super::super::enqueue_month_calendar(&tx, "owner", 1, next_month, ClockSample::at(now))
            .unwrap();
    }
    let claim = crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::CALENDAR_LANE,
        now,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let input =
        super::super::calendar_job_input(&tx, "owner", &claim, ClockSample::at(now)).unwrap();
    assert_eq!(input["role"]["role_name"], "角色");
    assert_eq!(input["window_start"], "2026-12-01");
    assert_eq!(input["window_end"], "2026-12-31");
    assert_eq!(
        calendar_month(&tx, "owner", 1, next_month, now).unwrap()["generation_version"],
        0
    );
    tx.execute("UPDATE chat_chapter SET active_marker=NULL WHERE id=1", [])
        .unwrap();
    assert!(matches!(
        super::super::calendar_job_input(&tx, "owner", &claim, ClockSample::at(now)),
        Err(T2Error::LocalRoleConflict)
    ));
    tx.execute(
        "UPDATE chat_chapter SET active_marker='active' WHERE id=1",
        [],
    )
    .unwrap();
    let calendar = json!({"entries":[{
        "entry_key":"trip","entry_kind":"life_phase","title":"旅行",
        "start_date":"2026-12-07","end_date":"2027-01-02","activity_type":"travel",
        "constraint_level":"hard","status":"confirmed",
        "details":{"blocked_activity_types":["work"]}
    }]});
    let bound =
        super::super::calendar_job_input(&tx, "owner", &claim, ClockSample::at(now)).unwrap();
    super::super::bind_calendar_request(&tx, "owner", &claim, ClockSample::at(now), &bound)
        .unwrap();
    super::super::settle_calendar_job(&tx, "owner", &claim, ClockSample::at(now), Some(&calendar))
        .unwrap();
    assert_eq!(
        calendar_month(&tx, "owner", 1, next_month, now).unwrap()["days"],
        json!([])
    );
    let december = jiff::civil::DateTime::new(2026, 11, 30, 16, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    let published = calendar_month(&tx, "owner", 1, next_month, december).unwrap();
    assert_eq!(published["status"], "ready");
    assert_eq!(published["days"][6]["entries"][0]["title"], "旅行");
    assert!(super::super::settle_calendar_job(
        &tx,
        "owner",
        &claim,
        ClockSample::at(now),
        Some(&calendar)
    )
    .is_err());

    let following_month = Date::new(2027, 1, 1).unwrap();
    super::super::enqueue_month_calendar(&tx, "owner", 1, following_month, ClockSample::at(now))
        .unwrap();
    let invalid_claim = crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::CALENDAR_LANE,
        now,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let bound =
        super::super::calendar_job_input(&tx, "owner", &invalid_claim, ClockSample::at(now))
            .unwrap();
    super::super::bind_calendar_request(&tx, "owner", &invalid_claim, ClockSample::at(now), &bound)
        .unwrap();
    super::super::settle_calendar_job(
        &tx,
        "owner",
        &invalid_claim,
        ClockSample::at(now),
        Some(&calendar),
    )
    .unwrap();
    let january = jiff::civil::DateTime::new(2026, 12, 31, 16, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    let rejected = calendar_month(&tx, "owner", 1, following_month, january).unwrap();
    assert_eq!(rejected["status"], "unavailable");
    assert_eq!(rejected["days"][0]["entries"].as_array().unwrap().len(), 1);
    let stale_month = Date::new(2027, 2, 1).unwrap();
    super::super::enqueue_month_calendar(&tx, "owner", 1, stale_month, ClockSample::at(now))
        .unwrap();
    let stale = crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::CALENDAR_LANE,
        now,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let bound =
        super::super::calendar_job_input(&tx, "owner", &stale, ClockSample::at(now)).unwrap();
    super::super::bind_calendar_request(&tx, "owner", &stale, ClockSample::at(now), &bound)
        .unwrap();
    tx.execute(
        "UPDATE role_character SET role_name='更新后的角色' WHERE role_id=1",
        [],
    )
    .unwrap();
    super::super::settle_calendar_job(
        &tx,
        "owner",
        &stale,
        ClockSample::at(now),
        Some(&json!({"entries":[]})),
    )
    .unwrap();
    let february = jiff::civil::DateTime::new(2027, 1, 31, 16, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    assert_eq!(
        calendar_month(&tx, "owner", 1, stale_month, february).unwrap()["status"],
        "superseded"
    );
    super::super::enqueue_month_calendar(&tx, "owner", 1, stale_month, ClockSample::at(now))
        .unwrap();
    assert_eq!(
        calendar_month(&tx, "owner", 1, stale_month, february).unwrap()["status"],
        "pending"
    );
}

#[test]
fn daily_schedule_requires_a_published_calendar_and_fences_changed_world() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let now = jiff::civil::DateTime::new(2026, 11, 14, 6, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    assert_eq!(
        ensure_today_schedule(&tx, "owner", 1, ClockSample::at(now)).unwrap()["status"],
        "unavailable"
    );
    tx.execute_batch(
        "INSERT INTO role_calendar_plan_run(user_id,role_id,lineage_id,timeline_id,window_start,window_end,
         generation_version,timezone_name,status,attempt_count,prompt_version,generated_at,created_at,updated_at)
         VALUES ('owner',1,'test-lineage',1,'2026-11-01','2026-11-30',1,'Asia/Shanghai','ready',1,'test',1,
         CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
    ).unwrap();
    enqueue_published_schedules(&tx, "other", ClockSample::at(now)).unwrap();
    assert_eq!(
        today_schedule(&tx, "owner", 1, now).unwrap()["generation_version"],
        0
    );
    enqueue_published_schedules(&tx, "owner", ClockSample::at(now)).unwrap();
    let first = today_schedule(&tx, "owner", 1, now).unwrap();
    assert_eq!(first["status"], "pending");
    assert_eq!(
        first,
        ensure_today_schedule(&tx, "owner", 1, ClockSample::at(now)).unwrap()
    );
    assert!(ensure_today_schedule(&tx, "other", 1, ClockSample::at(now)).is_err());
    let count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM local_runtime_job WHERE lane='daily-schedule'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
    tx.execute_batch(
        r#"INSERT INTO role_calendar_entry(user_id,role_id,lineage_id,timeline_id,entry_key,entry_kind,title,
           start_date,end_date,weekdays_json,timezone_name,activity_type,constraint_level,status,
           visibility,source_type,details_json,created_at,updated_at)
           VALUES('owner',1,'test-lineage',1,'phase','life_phase','休假','2026-11-01','2026-11-30','[]',
           'Asia/Shanghai','personal','hard','confirmed','private','generated','{"blocked_activity_types":["work"]}',
           CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);"#,
    ).unwrap();
    let claim = crate::runtime::lease::claim(
        &tx,
        "owner",
        SCHEDULE_LANE,
        now,
        jiff::SignedDuration::from_secs(60),
    )
    .unwrap()
    .unwrap();
    let input = schedule_job_input(&tx, "owner", &claim, ClockSample::at(now)).unwrap();
    assert_eq!(input["name"], "角色");
    assert_eq!(input["calendar"], json!([]));
    assert_eq!(input["blocked_activity_types"], json!(["work"]));
    assert!(!respects_calendar(
        &[json!({"activity_type":"work"})],
        &input
    ));
    assert!(respects_calendar(
        &[json!({"activity_type":"personal"})],
        &input
    ));
    crate::runtime::task_epoch::advance(&tx, "owner", 1).unwrap();
    assert!(matches!(
        schedule_job_input(&tx, "owner", &claim, ClockSample::at(now)),
        Err(T2Error::LocalRoleConflict)
    ));
    settle_schedule_job(&tx, "owner", &claim, ClockSample::at(now), Some(&[])).unwrap();
    assert_eq!(
        today_schedule(&tx, "owner", 1, now).unwrap()["status"],
        "superseded"
    );
}

#[test]
fn event_planning_uses_the_published_schedule_and_rejects_stale_work() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let december = jiff::civil::DateTime::new(2026, 12, 7, 6, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    let month = Date::new(2026, 12, 1).unwrap();
    super::super::enqueue_month_calendar(&tx, "owner", 1, month, ClockSample::at(december))
        .unwrap();
    let calendar = crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::CALENDAR_LANE,
        december,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let input =
        super::super::calendar_job_input(&tx, "owner", &calendar, ClockSample::at(december))
            .unwrap();
    super::super::bind_calendar_request(&tx, "owner", &calendar, ClockSample::at(december), &input)
        .unwrap();
    super::super::settle_calendar_job(&tx, "owner", &calendar, ClockSample::at(december), Some(&json!({"entries":[{
        "entry_key":"trip","entry_kind":"life_phase","title":"旅行",
        "start_date":"2026-12-07","end_date":"2027-01-02","activity_type":"travel",
        "constraint_level":"hard","status":"confirmed","details":{"blocked_activity_types":["work"]}
    }]}))).unwrap();
    enqueue_published_schedules(&tx, "owner", ClockSample::at(december)).unwrap();
    assert_eq!(
        today_schedule(&tx, "owner", 1, december).unwrap()["status"],
        "pending"
    );
    let daily = crate::runtime::lease::claim(
        &tx,
        "owner",
        SCHEDULE_LANE,
        december,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let input = schedule_job_input(&tx, "owner", &daily, ClockSample::at(december)).unwrap();
    assert_eq!(input["calendar"][0]["title"], "旅行");
    assert_eq!(input["blocked_activity_types"], json!(["work"]));
    let blocks = normalize_schedule_blocks(&json!([
        {"start":"00:00","end":"24:00","activity":"观展","activity_type":"leisure","interruptibility":"free"},
    ])).unwrap();
    settle_schedule_job(
        &tx,
        "owner",
        &daily,
        ClockSample::at(december),
        Some(&blocks),
    )
    .unwrap();
    super::super::event_plan::enqueue_event_plan(&tx, "owner", 1, ClockSample::at(december))
        .unwrap();
    let event_job = crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::EVENT_PLAN_LANE,
        december,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    let input =
        super::super::event_plan_job_input(&tx, "owner", &event_job, ClockSample::at(december))
            .unwrap();
    assert_eq!(input["blocks"].as_array().unwrap().len(), 1);
    assert_eq!(input["blocks"][0]["activity"], "观展");
    assert!(crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::EVENT_PLAN_LANE,
        december,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .is_none());
    crate::runtime::task_epoch::advance(&tx, "owner", 1).unwrap();
    assert!(matches!(
        super::super::event_plan_job_input(&tx, "owner", &event_job, ClockSample::at(december)),
        Err(T2Error::LocalRoleConflict)
    ));
    let result = json!({"events":[{"block_index":0,"title":"展览细节","summary":"可能留意一件作品"},
        {"block_index":99,"title":"无时段","summary":"应丢弃"}]});
    super::super::settle_event_plan_job(
        &tx,
        "owner",
        &event_job,
        ClockSample::at(december),
        Some(&result),
    )
    .unwrap();
    let count: i64 = tx
        .query_row("SELECT count(*) FROM event_pool_event", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    super::super::event_plan::enqueue_event_plan(&tx, "owner", 1, ClockSample::at(december))
        .unwrap();
    let updated = crate::runtime::lease::claim(
        &tx,
        "owner",
        super::super::EVENT_PLAN_LANE,
        december,
        jiff::SignedDuration::from_mins(3),
    )
    .unwrap()
    .unwrap();
    super::super::settle_event_plan_job(
        &tx,
        "owner",
        &updated,
        ClockSample::at(december),
        Some(&result),
    )
    .unwrap();
    let entry: (String, String) = tx
        .query_row("SELECT status,title FROM event_pool_event", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(entry, ("pending".into(), "展览细节".into()));
    assert!(super::super::settle_event_plan_job(
        &tx,
        "owner",
        &updated,
        ClockSample::at(december),
        Some(&result)
    )
    .is_err());
}

#[test]
fn generated_intervals_keep_known_time_and_leave_gaps_unknown() {
    let blocks = normalize_schedule_blocks(&json!([
        {"start":"09:00","end":"18:00","activity":"工作","activity_type":"work","interruptibility":"delayed"},
        {"start":"08:00","end":"10:00","activity":"通勤","activity_type":"commute"},
    ])).unwrap();
    assert_eq!(blocks[0]["end"], "08:00");
    assert_eq!(blocks[0]["activity_type"], "unknown");
    assert_eq!(blocks[1]["activity"], "通勤");
    assert_eq!(blocks[2]["start"], "10:00");
    assert_eq!(blocks[3]["end"], "24:00");
    assert!(
        normalize_schedule_blocks(&json!([{"start":"24:00","end":"01:00","activity":"睡觉"}]))
            .is_err()
    );
}

#[test]
fn monthly_and_daily_plans_retry_definite_failures_but_not_unknown_receipts() {
    use super::super::{
        bind_calendar_request, calendar_job_input, enqueue_month_calendar, settle_calendar_job,
        settle_schedule_unknown, CALENDAR_LANE,
    };
    use crate::runtime::lease;
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let owner = "owner";
    let now = jiff::civil::DateTime::new(2026, 11, 14, 8, 0, 0, 0)
        .and_then(|local| jiff::tz::Offset::UTC.to_timestamp(local))
        .unwrap();
    let month = Date::new(2026, 11, 1).unwrap();
    let ttl = jiff::SignedDuration::from_mins(3);
    enqueue_month_calendar(&tx, owner, 1, month, ClockSample::at(now)).unwrap();
    let first = lease::claim(&tx, owner, CALENDAR_LANE, now, ttl)
        .unwrap()
        .unwrap();
    settle_calendar_job(&tx, owner, &first, ClockSample::at(now), None).unwrap();
    enqueue_month_calendar(&tx, owner, 1, month, ClockSample::at(now)).unwrap();
    assert!(lease::claim(&tx, owner, CALENDAR_LANE, now, ttl)
        .unwrap()
        .is_none());

    let later = now + jiff::SignedDuration::from_mins(5);
    enqueue_month_calendar(&tx, owner, 1, month, ClockSample::at(later)).unwrap();
    let retry = lease::claim(&tx, owner, CALENDAR_LANE, later, ttl)
        .unwrap()
        .unwrap();
    assert_eq!(retry.payload["row"], first.payload["row"]);
    assert_ne!(retry.key, first.key);
    let input = calendar_job_input(&tx, owner, &retry, ClockSample::at(later)).unwrap();
    bind_calendar_request(&tx, owner, &retry, ClockSample::at(later), &input).unwrap();
    let calendar = json!({"entries":[{"unusable":true},
       {"entry_key":"visit","entry_kind":"calendar_event","title":"图书馆",
        "start_date":"2026-11-14","end_date":"2026-11-14","activity_type":"study",
        "constraint_level":"soft","status":"tentative"}]});
    settle_calendar_job(&tx, owner, &retry, ClockSample::at(later), Some(&calendar)).unwrap();
    assert_eq!(
        calendar_month(&tx, owner, 1, month, later).unwrap()["status"],
        "ready"
    );
    assert_eq!(
        tx.query_row("SELECT count(*) FROM role_calendar_entry", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );

    let mut prior = None;
    for n in [0, 5, 15] {
        let at = later + jiff::SignedDuration::from_mins(n);
        assert_eq!(
            ensure_today_schedule(&tx, owner, 1, ClockSample::at(at)).unwrap()["status"],
            "pending"
        );
        let claim = lease::claim(&tx, owner, SCHEDULE_LANE, at, ttl)
            .unwrap()
            .unwrap();
        assert_ne!(prior, Some(claim.key.clone()));
        prior = Some(claim.key.clone());
        settle_schedule_job(&tx, owner, &claim, ClockSample::at(at), None).unwrap();
    }
    let end = later + jiff::SignedDuration::from_mins(60);
    let stop = ensure_today_schedule(&tx, owner, 1, ClockSample::at(end)).unwrap();
    assert_eq!(stop["attempt_count"], 3);
    assert!(stop["next_retry_at"].is_null());

    let tomorrow = later + jiff::SignedDuration::from_hours(24);
    ensure_today_schedule(&tx, owner, 1, ClockSample::at(tomorrow)).unwrap();
    let claim = lease::claim(&tx, owner, SCHEDULE_LANE, tomorrow, ttl)
        .unwrap()
        .unwrap();
    settle_schedule_unknown(&tx, owner, &claim, ClockSample::at(tomorrow)).unwrap();
    let state = ensure_today_schedule(
        &tx,
        owner,
        1,
        ClockSample::at(tomorrow + jiff::SignedDuration::from_mins(10)),
    )
    .unwrap();
    assert_eq!(state["failure_reason"], "receipt_unknown");
    assert!(state["next_retry_at"].is_null());
}

#[test]
fn uncertain_daily_schedule_completes_the_lane_with_its_unknown_reason() {
    let mut db = fixture();
    let tx = db.transaction().unwrap();
    let now = "2026-12-07T06:00:00Z".parse::<jiff::Timestamp>().unwrap();
    let clock = ClockSample::at(now);
    tx.execute_batch(
        "INSERT INTO role_calendar_plan_run(user_id,role_id,lineage_id,timeline_id,
         window_start,window_end,generation_version,timezone_name,status,attempt_count,
         prompt_version,generated_at,created_at,updated_at)
         VALUES ('owner',1,'test-lineage',1,'2026-12-01','2026-12-31',1,'Asia/Shanghai',
           'ready',1,'fixture',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
    )
    .unwrap();
    let planning = super::super::claim_planning_round(&tx, "owner", clock)
        .unwrap()
        .unwrap();
    assert_eq!(planning.lane, SCHEDULE_LANE);
    let ttl = jiff::SignedDuration::from_mins(3);
    planning
        .claim
        .renew(
            &tx,
            "owner",
            now + jiff::SignedDuration::from_secs(150),
            ttl,
        )
        .unwrap();
    let finished = ClockSample {
        business: now,
        real: now + jiff::SignedDuration::from_secs(185),
    };
    planning.settle(&tx, "owner", finished, None, true).unwrap();
    let state: (String, String) = tx
        .query_row(
            "SELECT status,failure_reason FROM role_daily_schedule WHERE user_id='owner'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, ("unavailable".into(), "receipt_unknown".into()));
    assert!(
        crate::runtime::lease::claim(&tx, "owner", SCHEDULE_LANE, finished.real, ttl)
            .unwrap()
            .is_none()
    );
}
