use super::LocalAccount;
use jiff::Timestamp;
use serde_json::{json, Value};
use std::{ops::ControlFlow, sync::Arc};
use t2_core::{life, runtime::clock::ClockSample, storage::local_chat, DomainResult, T2Error};

pub(super) fn recover(account: &LocalAccount) -> DomainResult<()> {
    account.db.write(&account.gate, &account.stamp, |tx| {
        let now = Timestamp::now();
        local_chat::recover(
            tx,
            account.scope.user_id(),
            now.as_millisecond() as f64 / 1000.0,
        )?;
        life::resume_periodic_planning(tx, account.scope.user_id(), now)
    })
}

pub(super) async fn tick(account: Arc<LocalAccount>) -> DomainResult<ControlFlow<()>> {
    tokio::task::spawn_blocking(move || tick_blocking(&account))
        .await
        .map_err(|_| T2Error::LocalStorage("isolated test worker panicked"))??;
    Ok(ControlFlow::Continue(()))
}

fn tick_blocking(account: &LocalAccount) -> DomainResult<()> {
    let owner = account.scope.user_id();
    if account.browser_dev {
        super::dev_workshop::finish_avatar(account, None)?;
    }
    if account.fixture_replies {
        let now = Timestamp::now().as_millisecond() as f64 / 1000.0;
        let claim = account.db.write(&account.gate, &account.stamp, |tx| {
            local_chat::publish_due(tx, owner, now)?;
            local_chat::claim(tx, owner, now)
        })?;
        if let Some(claim) = claim {
            let parts = [local_chat::ReplyPart {
                text: if account.browser_dev {
                    "我看到了。你想从哪一部分说起？".into()
                } else {
                    "已记下今天整理了图书馆书架。".into()
                },
                message_type: "text".into(),
                delay_seconds: 0.0,
            }];
            account.db.write(&account.gate, &account.stamp, |tx| {
                local_chat::prepare_parts(tx, owner, &claim, &parts, now)
            })?;
            return Ok(());
        }
    }

    let work = account.db.write(&account.gate, &account.stamp, |tx| {
        life::claim_planning_round(tx, owner, ClockSample::at(Timestamp::now()))
    })?;
    let Some(work) = work else { return Ok(()) };
    let input = account.db.read(&account.gate, &account.stamp, |conn| {
        work.input(conn, owner, ClockSample::at(Timestamp::now()))
    });
    if matches!(input, Err(T2Error::LocalRoleConflict)) {
        return account.db.write(&account.gate, &account.stamp, |tx| {
            work.settle(tx, owner, ClockSample::at(Timestamp::now()), None, false)
        });
    }
    let input = input?;
    account.db.write(&account.gate, &account.stamp, |tx| {
        work.bind_input(tx, owner, ClockSample::at(Timestamp::now()), &input)
    })?;
    let result = model_fixture(work.lane, &input);
    account.db.write(&account.gate, &account.stamp, |tx| {
        work.settle(
            tx,
            owner,
            ClockSample::at(Timestamp::now()),
            Some(&result),
            false,
        )
    })
}

fn model_fixture(lane: &str, input: &Value) -> Value {
    match lane {
        life::CALENDAR_LANE => json!({ "entries": [{
            "entry_key": format!("qa-library-visit-{}", input["window_start"].as_str().unwrap_or_default()), "entry_kind": "calendar_event",
            "title": "图书馆整理", "start_date": input["window_start"], "end_date": input["window_start"],
            "start_time": "09:00", "end_time": "10:00", "activity_type": "study",
            "constraint_level": "soft", "status": "confirmed"
        }] }),
        life::SCHEDULE_LANE => {
            let entry = &input["calendar"][0];
            json!({ "blocks": [{
                "start": entry["start_time"], "end": entry["end_time"],
                "activity": entry["title"], "activity_type": entry["activity_type"],
                "interruptibility": "free", "note": "", "commitment_ref": entry["calendar_ref"]
            }] })
        }
        _ => json!({ "events": [] }),
    }
}
