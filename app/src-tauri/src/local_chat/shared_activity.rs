use reqwest::Method;
use rusqlite::params;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
use t2_core::{role_assets::shared, storage::task_center, DomainResult, T2Error};
use uuid::Uuid;

use super::{shared_game::request, ChatAccount};

const INVALID: T2Error = T2Error::LocalStorage("invalid account activity");

fn namespace(chat: &ChatAccount) -> DomainResult<(Uuid, Option<String>)> {
    chat.write(|db| {
        db.execute(
            "INSERT INTO shared_task_sync(slot,device_scope) VALUES (1,?1) ON CONFLICT DO NOTHING",
            [Uuid::new_v4().to_string()],
        )?;
        let (device, last): (String, Option<String>) = db.query_row(
            "SELECT device_scope,published_hash FROM shared_task_sync WHERE slot=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok((Uuid::parse_str(&device).map_err(|_| INVALID)?, last))
    })
}

fn device_metadata(chat: &ChatAccount) -> DomainResult<Vec<Value>> {
    chat.read(|db| {
        let mut output = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let page = task_center::device_task_page(db,chat.owner(),cursor.as_deref())?;
            for row in page["tasks"].as_array().ok_or(INVALID)? {
                let kind = row["task_type"].as_str().ok_or(INVALID)?;
                let id = row["task_id"].as_str().ok_or(INVALID)?;
                let source_key = format!("{:x}",Sha256::digest(serde_json::to_vec(&[kind,id])?));
                let role = row["role_id"].as_i64()
                    .and_then(|id| shared::cached_role(db, chat.owner(), id).ok())
                    .and_then(|row| row["role_id"].as_str().map(str::to_owned));
                let created = row["started_at_ms"].as_i64().unwrap_or(0);
                let finished = row["finished_at_ms"].as_i64().filter(|finish| *finish >= created);
                output.push(json!({"source_key":source_key,"kind":kind,"state":row["status"],
                    "created_ms":created,"finished_ms":finished,"progress":row["progress_percentage"],"role":role}));
            }
            cursor = page["next_cursor"].as_str().map(str::to_owned);
            if cursor.is_none() {
                return Ok(output);
            }
        }
    })
}

fn label(kind: &str) -> &'static str {
    match kind {
        "avatar" => "角色头像",
        "workshop" => "角色工坊",
        "embedding" => "记忆整理",
        "relationship" => "关系调整",
        "chat_reply" => "聊天回复",
        "schedule" => "日程",
        "life" => "生活演算",
        "diary" => "日记",
        "contact" => "主动联系",
        "export_data" => "导出账号数据",
        "delete_account" => "注销账号",
        _ => "后台任务",
    }
}

fn status_message(state: &str, detail: &str) -> &'static str {
    match detail {
        "rejected" => "头像请求未被服务接受",
        "cancel_unsent" => "已在派发前取消",
        "cancel_sent" => "已停止应用头像；已派发的请求可能计费",
        "cancel_sync" => "已停止应用头像，正在确认派发状态",
        "saving" => "图片已返回，正在保存裁剪结果",
        "uncertain" => "原请求结果待确认",
        _ => match state {
            "queued" => "已提交，等待处理",
            "working" => "正在处理",
            "succeeded" => "已完成",
            "failed" => "未完成，可查看相关页面",
            "cancelled" => "已取消",
            "cancelling" => "正在取消",
            _ => "状态未确认",
        },
    }
}

fn diary_date(value: &Value) -> Option<&str> {
    let date = value.as_str()?;
    let parsed = date.parse::<jiff::civil::Date>().ok()?;
    (date.len() == 10 && parsed.year() > 0 && parsed.to_string() == date).then_some(date)
}

fn project(chat: &ChatAccount, items: Vec<Value>) -> DomainResult<()> {
    chat.write(|db| {
        for raw in items {
            let key = raw["key"].as_str().ok_or(INVALID)?;
            let kind = raw["kind"].as_str().ok_or(INVALID)?;
            let state = raw["state"].as_str().ok_or(INVALID)?;
            let detail = raw["detail"].as_str().unwrap_or_default();
            let source = if key.starts_with("device:") { "other_device" } else { "cloud" };
            let id = raw["id"].as_str().unwrap_or(key);
            let created = raw["created_ms"].as_i64().ok_or(INVALID)?;
            let role = raw["role"].as_str().and_then(|value| Uuid::parse_str(value).ok())
                .map(|remote| shared::local_role(db,chat.owner(),remote)).transpose()?.flatten();
            let role_name = role.and_then(|id| shared::cached_role(db, chat.owner(), id).ok())
                .and_then(|record| record["name"].as_str().map(str::to_owned));
            let title = match (&role_name, kind) {
                (Some(name), "avatar") => format!("{name}的头像"),
                _ => label(kind).to_owned(),
            };
            let account_task = matches!(kind, "export_data" | "delete_account");
            let can_cancel = if account_task { raw["can_cancel"] == true }
                else { kind=="avatar" && source=="cloud" && (matches!(state,"queued"|"working") || detail=="uncertain") };
            let date = diary_date(&raw["diary_date"]);
            let destination = role.and_then(|r| match kind {
                "avatar" if state == "cancelled" => None,
                "diary" => date.map(|day| format!("/diary?role_id={r}&date={day}")),
                "chat_reply" | "contact" => Some(format!("/chat?role_id={r}")),
                "embedding" => Some("/memory".to_owned()),
                "life" | "schedule" => Some("/schedule".to_owned()),
                _ => Some(format!("/roles/{r}/edit")),
            });
            let mut item = json!({"task_id":id,"task_type":kind,"origin":source,"status":state,
                "title":title,"role_id":role,"role_name":role_name,"progress_percentage":raw["progress"],
                "started_at_ms":created,"finished_at_ms":raw["finished_ms"],"can_cancel":can_cancel,
                "can_retry":account_task && raw["can_retry"]==true,"download_url":raw["download_url"],
                "destination":destination,"status_message":status_message(state,detail)});
            if kind == "diary" {
                item["diary_date"] = json!(date);
            }
            if kind == "avatar" && source == "cloud" {
                item["dispatch_state"] = raw["dispatch"].clone();
                item["fee_credits"] = raw["fee"].clone();
            }
            db.execute(
                "INSERT INTO shared_task_cache(owner_user_id,task_key,kind,state,created_ms,item)
                 VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(owner_user_id,task_key)
                 DO UPDATE SET state=excluded.state,item=excluded.item,created_ms=excluded.created_ms WHERE item<>excluded.item",
                params![chat.owner(),key,kind,state,created,serde_json::to_string(&item)?],
            )?;
        }
        Ok(())
    })
}

async fn read_account_tasks(chat: &ChatAccount) -> DomainResult<()> {
    let data = super::shared_game::account_data(chat).await?;
    let mut tasks = Vec::new();
    for raw in data["tasks"].as_array().ok_or(INVALID)? {
        let kind = raw["op"].as_str().ok_or(INVALID)?;
        let id = raw["task_id"].as_str().ok_or(INVALID)?;
        let state = match raw["status"].as_str() {
            Some("pending") => "queued",
            Some("running") => "working",
            Some("ready" | "downloaded" | "completed") => "succeeded",
            Some("failed" | "expired") => "failed",
            Some("cancelled" | "superseded") => "cancelled",
            _ => continue,
        };
        // A preview is excluded; the action appears only once confirmed.
        let Some(at) = raw["confirmed_at"].as_f64() else {
            continue;
        };
        tasks.push(
            json!({"kind":kind,"id":id,"key":format!("account:{id}"),"state":state,
            "created_ms":(at*1000.) as i64,"can_cancel":raw["can_cancel"],
            "can_retry":raw["can_retry"],"download_url":raw["download_url"]}),
        );
    }
    project(chat, tasks)
}

pub(super) async fn refresh(chat: &ChatAccount) -> DomainResult<()> {
    // The task page and worker may observe the same transitions in parallel.
    // A single publisher preserves observation order without blocking reads.
    static SYNC: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    let mutex = SYNC.get_or_init(|| tokio::sync::Mutex::new(()));
    let Ok(_sync) = mutex.try_lock() else {
        return Ok(());
    };
    let _ = read_account_tasks(chat).await;
    let (scope, last) = namespace(chat)?;
    let tasks = device_metadata(chat)?;
    let hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&tasks)?));
    if last.as_deref() != Some(&hash) {
        for batch in tasks.chunks(80) {
            let _: Value = request(
                chat,
                Method::PUT,
                "account/activity",
                Some(&json!({"device_scope":scope,"tasks":batch})),
            )
            .await?;
        }
        chat.write(|db| {
            db.execute(
                "UPDATE shared_task_sync SET published_hash=?1 WHERE slot=1",
                [&hash],
            )?;
            Ok(())
        })?;
    }

    let mut after = String::new();
    loop {
        let path = format!("account/activity?device_scope={scope}&after={after}");
        let page: Value = request(chat, Method::GET, &path, None).await?;
        project(chat, page["tasks"].as_array().ok_or(INVALID)?.clone())?;
        match page["next"].as_str() {
            Some(cursor)
                if cursor > after.as_str()
                    && cursor.len() <= 128
                    && cursor
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b':')) =>
            {
                after = cursor.to_owned()
            }
            Some(_) => return Err(INVALID),
            None => return Ok(()),
        }
    }
}

pub(super) fn cancelled_notice(response: &mut Value) {
    response["status_message"] = json!(status_message(
        "cancelled",
        response["phase"].as_str().unwrap_or_default()
    ));
}

pub(super) async fn reconcile_avatar_receipts(chat: &ChatAccount) -> DomainResult<()> {
    let roles: Vec<i64> = chat.read(|db| {
        let mut read = db.prepare(
            "SELECT DISTINCT CAST(json_extract(item,'$.role_id') AS INTEGER)
             FROM shared_task_cache WHERE owner_user_id=?1 AND task_key LIKE 'avatar:%'
             AND json_extract(item,'$.can_cancel')=1 AND json_type(item,'$.role_id')='integer'",
        )?;
        let roles = read
            .query_map([chat.owner()], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(roles)
    })?;
    for role in roles {
        // Only current receipts. This GET cannot submit a model request.
        let _ = super::shared_game::avatar_operation(
            chat,
            "workshop_avatar_status",
            &json!({"role_id":role}),
        )
        .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diary_destinations_only_include_dates_the_reader_can_select() {
        for year in [0, 1, 4, 99, 100, 400, 1582, 1900, 2000, 2100, 9999] {
            let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
            for month in 0..=13 {
                let days = match month {
                    2 if leap => 29,
                    2 => 28,
                    4 | 6 | 9 | 11 => 30,
                    1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
                    _ => 0,
                };
                for day in [0, 1, 27, 28, 29, 30, 31, 32] {
                    let raw = json!(format!("{year:04}-{month:02}-{day:02}"));
                    let valid = year > 0 && day > 0 && day <= days;
                    assert_eq!(diary_date(&raw).is_some(), valid, "{raw}");
                }
            }
        }
    }
}
