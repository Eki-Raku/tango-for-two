//! Account-scoped summaries and actions for the native task center.
use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::{workshop, DomainResult, T2Error};

const MAX_LIMIT: i64 = 30;
const CHAT: &str = "chat_reply";
const WORKSHOP: &str = "workshop";
const AVATAR: &str = "avatar";
const EMBEDDING: &str = "embedding";
const SHARED: &str = "shared";

// Sort by creation time across lanes. The lane and row ID break ties without
// relying on user-visible task IDs or completion times that can change.
const REPORT_SQL: &str = "
    WITH candidates(kind, row_id, task_id, created_ms, state) AS (
        SELECT 'chat_reply', id, CAST(id AS TEXT), CAST(created_at * 1000 AS INTEGER), status
          FROM local_chat_job
         WHERE owner_user_id=?1 AND ?2 IN ('all','chat_reply') AND (?3 IS NULL OR role_id=?3)
        UNION ALL
        SELECT 'workshop', id, task_id, started_at_ms, state
          FROM workshop_task
         WHERE owner_user_id=?1 AND ?2 IN ('all','workshop')
           AND queue_scope IN (?4, ?5)
           AND (?3 IS NULL OR (kind='creation' AND json_extract(result_json,'$.character_id')=?3))
        UNION ALL
        SELECT 'avatar', a.id, a.task_id, COALESCE(CAST(unixepoch(a.created_at,'subsec') * 1000 AS INTEGER),0), a.state
          FROM avatar_generation_task a
         WHERE a.owner_user_id=?1 AND ?2 IN ('all','avatar') AND (?3 IS NULL OR a.role_id=?3)
           AND a.queue_scope=?6
        UNION ALL
        SELECT 'relationship', id, CAST(id AS TEXT), COALESCE(CAST(unixepoch(created_at,'subsec') * 1000 AS INTEGER),0), status
          FROM relationship_lifecycle_task
         WHERE owner_user_id=?1 AND ?2 IN ('all','relationship') AND (?3 IS NULL OR role_id=?3)
           AND lower(trim(status)) IN ('completed','succeeded','success','failed','cancelled','uncertain')
           AND op NOT IN ('export_data','delete_account')
        UNION ALL
        SELECT 'shared', id, task_key, created_ms, state
          FROM shared_task_cache
         WHERE owner_user_id=?1 AND ?11 AND (?2='all' OR kind=?2) AND ?3 IS NULL
        UNION ALL
        SELECT 'embedding', e.id, e.task_id,
               COALESCE(CAST(unixepoch(e.created_at,'subsec') * 1000 AS INTEGER), CAST(e.start_time * 1000 AS INTEGER), 0),
               e.status
          FROM embedding_task e
         WHERE e.user_id=?1 AND ?2 IN ('all','embedding') AND (?3 IS NULL OR e.role_id=?3)
    ), totals AS (
        SELECT json_group_object(state, amount) AS counts
          FROM (SELECT state,count(*) AS amount FROM candidates GROUP BY state)
    ), page AS (
        SELECT * FROM candidates
         WHERE ?7 IS NULL OR (created_ms,kind,row_id)<(?7,?8,?9)
         ORDER BY created_ms DESC,kind DESC,row_id DESC LIMIT ?10
    )
    SELECT totals.counts,page.kind,page.row_id,page.task_id,page.created_ms,cached.item,page.state
      FROM totals LEFT JOIN page ON TRUE
      LEFT JOIN shared_task_cache cached
        ON page.kind='shared' AND cached.owner_user_id=?1 AND cached.id=page.row_id
     ORDER BY page.created_ms DESC,page.kind DESC,page.row_id DESC";

fn invalid() -> T2Error {
    T2Error::Validation("invalid task center request".into())
}

pub(crate) fn report(
    conn: &Connection,
    owner: &str,
    kind: &str,
    cursor: Option<&str>,
    role: Option<i64>,
    limit: i64,
) -> DomainResult<Value> {
    report_inner(conn, owner, kind, cursor, role, limit, true)
}

pub fn device_task_page(
    conn: &Connection,
    owner: &str,
    cursor: Option<&str>,
) -> DomainResult<Value> {
    report_inner(conn, owner, "all", cursor, None, MAX_LIMIT, false)
}

fn report_inner(
    conn: &Connection,
    owner: &str,
    kind: &str,
    cursor: Option<&str>,
    role: Option<i64>,
    limit: i64,
    shared: bool,
) -> DomainResult<Value> {
    if !matches!(
        kind,
        "all"
            | CHAT
            | WORKSHOP
            | AVATAR
            | EMBEDDING
            | "relationship"
            | "schedule"
            | "life"
            | "diary"
            | "contact"
            | "export_data"
            | "delete_account"
    ) {
        return Err(invalid());
    }
    let (before_ms, before_kind, before_id) = if let Some(cursor) = cursor {
        let fields: Vec<_> = cursor.splitn(5, ':').collect();
        let [filter, millis, source, id] = fields.as_slice() else {
            return Err(invalid());
        };
        if *filter != kind
            || !matches!(
                *source,
                CHAT | WORKSHOP | AVATAR | EMBEDDING | "relationship" | SHARED
            )
            || (kind != "all" && *source != kind && *source != SHARED)
        {
            return Err(invalid());
        }
        let millis = millis.parse::<i64>().map_err(|_| invalid())?;
        let id = id
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0)
            .ok_or_else(invalid)?;
        (Some(millis), Some(*source), Some(id))
    } else {
        (None, None, None)
    };
    let limit = limit.clamp(1, MAX_LIMIT);
    let mut stmt = conn.prepare(REPORT_SQL)?;
    let mut rows = stmt.query(params![
        owner,
        kind,
        role,
        workshop::LOCAL_SCOPE,
        workshop::CREATION_SCOPE,
        workshop::avatar::LOCAL_SCOPE,
        before_ms,
        before_kind,
        before_id,
        limit + 1,
        shared,
    ])?;
    let mut tasks = Vec::new();
    let (mut active, mut failed) = (0_i64, 0_i64);
    let mut last_cursor = None;
    let mut next_cursor = None;
    while let Some(row) = rows.next()? {
        if tasks.is_empty() {
            // SQLite counts each stored name across the filter before paging.
            // Use the same projection here and in the task rows as names evolve.
            let counts: HashMap<String, i64> = serde_json::from_str(&row.get::<_, String>(0)?)?;
            for (recorded, count) in counts {
                match TaskState::from_record(&recorded).wire() {
                    "queued" | "working" | "cancelling" => active += count,
                    "failed" => failed += count,
                    _ => {}
                }
            }
        }
        let Some(source) = row.get::<_, Option<String>>(1)? else {
            break;
        };
        if tasks.len() == limit as usize {
            next_cursor = last_cursor;
            break;
        }
        let row_id: i64 = row.get(2)?;
        let task_id: String = row.get(3)?;
        let millis: i64 = row.get(4)?;
        let mut item = match source.as_str() {
            CHAT => chat_item(conn, owner, row_id)?,
            WORKSHOP => workshop_item(conn, owner, &task_id)?,
            AVATAR => avatar_item(conn, owner, &task_id)?,
            EMBEDDING => embedding_item(conn, owner, &task_id)?,
            "relationship" => relationship_item(conn, owner, row_id)?,
            SHARED => cached_item(&row.get::<_, String>(5)?, &row.get::<_, String>(6)?)?,
            _ => return Err(invalid()),
        };
        if item["started_at_ms"].is_null() && source != SHARED && millis > 0 {
            item["started_at_ms"] = json!(millis);
        }
        tasks.push(item);
        last_cursor = Some(format!("{kind}:{millis}:{source}:{row_id}"));
    }
    Ok(
        json!({"tasks":tasks,"active_count":active,"failed_count":failed,
        "has_more":next_cursor.is_some(),"next_cursor":next_cursor}),
    )
}

fn relationship_item(conn: &Connection, owner: &str, id: i64) -> DomainResult<Value> {
    let (role, state, finished): (Option<i64>, String, Option<i64>) = conn.query_row(
        "SELECT role_id,status,CAST(unixepoch(updated_at,'subsec')*1000 AS INTEGER)
         FROM relationship_lifecycle_task WHERE owner_user_id=?1 AND id=?2",
        params![owner, id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let (status, message) = TaskState::from_record(&state).projection();
    Ok(
        json!({"task_id":id.to_string(),"task_type":"relationship","title":"关系调整",
        "role_id":role,"role_name":null,"status":status,"status_message":message,"progress_percentage":null,
        "started_at_ms":null,"finished_at_ms":finished,
        "can_cancel":false,"can_retry":false,"destination":role.map(|id| format!("/roles/{id}/edit"))}),
    )
}

fn chat_item(conn: &Connection, owner: &str, id: i64) -> DomainResult<Value> {
    let (role, name, phase, start, end, message) = conn.query_row(
        "SELECT j.role_id,r.role_name,j.status,j.started_at,j.finished_at,j.user_message_id
           FROM local_chat_job j JOIN role_character r ON j.owner_user_id=r.owner_user_id AND r.role_id=j.role_id
          WHERE j.owner_user_id=?1 AND j.id=?2",
        params![owner, id],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?,
                  row.get::<_, Option<f64>>(3)?, row.get::<_, Option<f64>>(4)?, row.get::<_, i64>(5)?)),
    )?;
    let state = TaskState::from_record(&phase);
    let status = state.wire();
    let reason = match phase.as_str() {
        "queued" => "等待生成",
        "generating" => "正在生成",
        "persisted" | "delivering" => "正在投递",
        "completed" => "回复已送达",
        "failed" => "回复失败",
        "uncertain" => "上游结果待确认",
        "stopped" => "回复已停止",
        _ => state.projection().1,
    };
    let destination = if phase == "failed" {
        format!("/chat?role_id={role}&failed_message_id={message}")
    } else {
        format!("/chat?role_id={role}")
    };
    Ok(
        json!({"task_id":id.to_string(),"task_type":CHAT,"title":"聊天回复","role_id":role,"role_name":name,
        "status":status,"status_message":reason,"progress_percentage":null,
        "started_at_ms":start.map(|v|(v*1000.) as i64),"finished_at_ms":end.map(|v|(v*1000.) as i64),
        "can_cancel":false,"can_retry":false,"destination":destination}),
    )
}

fn task_missing() -> T2Error {
    T2Error::NotFound("local background task".into())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TaskState {
    Queued,
    Working,
    Cancelling,
    Succeeded,
    Failed,
    Cancelled,
    Uncertain,
    Unknown,
}

impl TaskState {
    fn from_record(state: &str) -> Self {
        match state.trim().to_ascii_lowercase().as_str() {
            "queued" | "pending" => Self::Queued,
            "working" | "running" | "processing" | "generating" | "persisted" | "delivering" => {
                Self::Working
            }
            "cancelling" => Self::Cancelling,
            "succeeded" | "completed" | "success" => Self::Succeeded,
            "failed" => Self::Failed,
            "cancelled" | "stopped" => Self::Cancelled,
            "uncertain" => Self::Uncertain,
            _ => Self::Unknown,
        }
    }

    fn projection(self) -> (&'static str, &'static str) {
        match self {
            Self::Queued => ("queued", "等待处理"),
            Self::Working => ("working", "正在处理"),
            Self::Cancelling => ("cancelling", "正在取消"),
            Self::Succeeded => ("succeeded", "已完成"),
            Self::Cancelled => ("cancelled", "已取消，可返回原页面继续"),
            Self::Failed => ("failed", "未完成"),
            // The client groups unconfirmed outcomes under “未完成” and
            // displays this message without offering an automatic retry.
            Self::Uncertain => ("failed", "原请求结果待确认"),
            Self::Unknown => ("failed", "历史任务状态无法确认"),
        }
    }

    fn wire(self) -> &'static str {
        self.projection().0
    }
}

fn cached_item(raw: &str, recorded: &str) -> DomainResult<Value> {
    let state = TaskState::from_record(recorded);
    let (status, message) = state.projection();
    let mut item: Value = serde_json::from_str(raw)?;
    let fields = item.as_object_mut()
        .ok_or(T2Error::LocalStorage("invalid cached account task"))?;
    let item_state = fields.get("status").and_then(Value::as_str);
    let needs_wire_status = item_state != Some(status);
    // Keep cloud detail for consistent records, including pending receipt and cancellation messages.
    if item_state.is_none_or(|value| TaskState::from_record(value) != state)
        || matches!(state, TaskState::Uncertain | TaskState::Unknown)
    {
        fields.insert("status_message".into(), json!(message));
        fields.insert("can_cancel".into(), json!(false));
        fields.insert("can_retry".into(), json!(false));
    }
    if needs_wire_status {
        fields.insert("status".into(), json!(status));
    }
    Ok(item)
}

fn visible_name(value: &str) -> String {
    value.trim().chars().take(50).collect()
}

pub fn workshop_item(conn: &Connection, owner: &str, id: &str) -> DomainResult<Value> {
    let (kind, state, role, name, start, finish, complete, total, local, error) = conn
        .query_row(
            "SELECT w.kind,w.state,r.role_id,coalesce(r.role_name,
                    CASE WHEN w.kind='creation' THEN json_extract(w.result_json,'$.name')
                         ELSE json_extract(w.request_json,'$.name') END,''),
                w.started_at_ms,w.finished_at_ms,
                (SELECT count(*) FROM json_each(w.shards_json)
                 WHERE value->>'$.state' IN ('succeeded','failed','skipped')),
                json_array_length(w.shards_json),w.queue_scope=?3,w.error_json
           FROM workshop_task w LEFT JOIN role_character r ON r.owner_user_id=w.owner_user_id
             AND w.kind='creation' AND r.role_id=json_extract(w.result_json,'$.character_id')
          WHERE w.owner_user_id=?1 AND w.task_id=?2
            AND w.queue_scope IN (?3, ?4)",
            params![owner, id, workshop::LOCAL_SCOPE, workshop::CREATION_SCOPE],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, bool>(8)?,
                    row.get::<_, Option<String>>(9)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(task_missing)?;
    let task_state = TaskState::from_record(&state);
    let (status, message) = task_state.projection();
    let label = match kind.as_str() {
        "creation" => "角色创建",
        "profile" => "角色档案生成",
        "memory" => "基础记忆生成",
        "avatar" => "角色头像生成",
        _ => "角色工坊任务",
    };
    let destination = match kind.as_str() {
        "creation" => {
            Some(role.map_or_else(|| "/roles".to_owned(), |role| format!("/roles/{role}/edit")))
        }
        "profile" | "memory" if local => Some(format!("/workshop?task_id={id}")),
        _ => None,
    };
    let progress = match (status, total) {
        ("succeeded", _) => Some(100),
        (_, 1..) => Some((100 * complete + total / 2) / total),
        ("queued", _) => Some(0),
        _ => None,
    };
    let name = visible_name(&name);
    let title = if name.is_empty() {
        label.to_owned()
    } else {
        format!("{name}的{label}")
    };
    let mut item = json!({"task_id":id,"task_type":WORKSHOP,"status":status,"title":title,"role_id":role,
        "role_name":(!name.is_empty()).then_some(name),"progress_percentage":progress,
        "started_at_ms":start,"finished_at_ms":finish,"can_cancel":local && matches!(state.as_str(),"pending"|"running"),
        "can_retry":false,"destination":destination,"status_message":message});
    match (task_state, kind.as_str()) {
        (TaskState::Succeeded, "creation") => item["status_message"] = json!("角色已创建"),
        (TaskState::Failed, "profile" | "memory") if local => {
            let error = error
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or(Value::Null);
            let failure = workshop::TaskFailure::from_error(&error);
            item["status_message"] = json!(workshop_failure_message(failure.code, failure.stage()));
            item["error_code"] = json!(failure.code);
            item["error_detail"] = json!(failure.detail());
        }
        _ => {}
    }
    Ok(item)
}

fn workshop_failure_message(code: Option<&str>, stage: Option<&str>) -> &'static str {
    match (code, stage) {
        (Some("WS-3009"), _) => "模型请求未发出（未扣费）",
        (Some("WS-3010"), _) => "模型响应未确认，请先核对费用",
        (Some("WS-3012"), _) => "模型输出格式异常，未能保存候选",
        (Some("WS-3011"), Some("provider_model_not_found")) => "配置的模型不可用或已下线",
        (Some("WS-3011"), Some("provider_no_channel")) => "暂无可用的模型服务线路",
        (Some("WS-3011"), Some("provider_quota")) => "模型服务额度不足",
        (Some("WS-3011"), Some("provider_auth_failed")) => "模型服务认证或权限异常",
        (Some("WS-3011"), Some("provider_rate_limited")) => "模型服务请求过于频繁",
        (Some("WS-3011"), Some("provider_content_blocked")) => "生成请求未通过内容审核",
        (Some("WS-3011"), Some("entitlement_sync_pending")) => "套餐权益尚未同步，请求未发出",
        (Some("WS-3011"), Some("provider_server_error")) => "模型服务暂时不可用",
        (Some("WS-3011"), _) => "官方模型请求未成功",
        (Some("WS-3001"), _) => "未找到角色参考资料",
        (Some("WS-3002"), _) => "生成等待超时",
        (Some("WS-3003"), _) => "生成服务暂时繁忙",
        (Some("WS-3006"), _) => "联网检索触发验证限制",
        (Some("WS-3007"), _) => "联网检索未完成",
        _ => "生成未完成，可查看详情",
    }
}

pub fn avatar_item(conn: &Connection, owner: &str, id: &str) -> DomainResult<Value> {
    let (state, role, name, archived, error, start, finish, phase) = conn
        .query_row(
            "SELECT a.state,a.role_id,r.role_name,r.archived_at IS NOT NULL,a.error_code,
                CAST(unixepoch(a.created_at,'subsec')*1000 AS INTEGER),
                CAST(unixepoch(a.finished_at,'subsec')*1000 AS INTEGER),a.phase
           FROM avatar_generation_task a JOIN role_character r
             ON r.owner_user_id=a.owner_user_id AND r.role_id=a.role_id
          WHERE a.owner_user_id=?1 AND a.task_id=?2 AND a.queue_scope=?3",
            params![owner, id, workshop::avatar::LOCAL_SCOPE],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(task_missing)?;
    let task_state = TaskState::from_record(&state);
    let (status, message) = task_state.projection();
    let error = match (task_state, error.as_deref()) {
        (
            TaskState::Failed | TaskState::Uncertain,
            Some(
                code @ ("AVATAR_CONFIG_MODEL_MISSING"
                | "AVATAR_GENERATION_FAILED"
                | "AVATAR_STALE_ROLE_MEDIA"
                | "AVATAR_UPSTREAM_UNKNOWN"),
            ),
        ) => Some(code),
        _ => None,
    };
    let can_retry = task_state == TaskState::Failed
        && !archived && workshop::avatar::can_retry_failure(error);
    let status_message = match error {
        Some("AVATAR_CONFIG_MODEL_MISSING") => "请配置可用的图片模型",
        Some("AVATAR_UPSTREAM_UNKNOWN") => "图片请求结果未确认，请检查服务用量后再决定是否重新生成",
        Some("AVATAR_STALE_ROLE_MEDIA") => "角色资料已变更，请前往角色设置查看",
        _ if phase == "cancel_sync" => "已停止应用头像，正在同步取消；请求可能已计费",
        _ if phase == "cancel_sent" => "已停止应用头像；已派发的请求可能计费",
        _ if phase == "cancel_unsent" => "已在派发前取消",
        _ if can_retry => "生成未完成，可重新生成",
        _ => message,
    };
    let destination = match (archived, error) {
        (true, _) => None,
        (_, Some("AVATAR_CONFIG_MODEL_MISSING")) => {
            Some("/settings?tab=models&panel=connections".to_owned())
        }
        _ => Some(format!("/roles/{role}/edit")),
    };
    let name = visible_name(&name);
    let title = if name.is_empty() {
        "角色头像".to_owned()
    } else {
        format!("{name}的头像")
    };
    let progress = match status {
        "queued" => Some(0),
        "succeeded" => Some(100),
        _ => None,
    };
    Ok(
        json!({"task_id":id,"task_type":AVATAR,"status":status,"title":title,"role_id":role,
        "role_name":(!name.is_empty()).then_some(name),"progress_percentage":progress,
        "started_at_ms":start,"finished_at_ms":finish,"can_cancel":matches!(state.as_str(),"pending"|"running"),"can_retry":can_retry,
        "destination":destination,"status_message":status_message,"error_code":error,
        "recovery_action":if can_retry {"regenerate"} else {"view"}}),
    )
}

pub fn embedding_item(conn: &Connection, owner: &str, id: &str) -> DomainResult<Value> {
    let (raw_status, role_id, raw_name, total_items, completed_items, start_time, end_time,
        raw_error, created_ms) = conn
        .query_row(
            "SELECT e.status,e.role_id,r.role_name,e.total_items,e.completed_items,e.start_time,
                    e.end_time,e.error_message,CAST(unixepoch(e.created_at,'subsec') * 1000 AS INTEGER)
               FROM embedding_task e
               LEFT JOIN role_character r ON r.owner_user_id=e.user_id AND r.role_id=e.role_id
              WHERE e.user_id=?1 AND e.task_id=?2",
            params![owner, id],
            |row| Ok((
                row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<String>>(2)?, row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?, row.get::<_, Option<f64>>(5)?,
                row.get::<_, Option<f64>>(6)?, row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<i64>>(8)?,
            )),
        )
        .optional()?
        .ok_or_else(task_missing)?;
    let state = TaskState::from_record(&raw_status);
    let (status, message) = state.projection();
    let role_name = raw_name
        .as_deref()
        .map(visible_name)
        .filter(|name| !name.is_empty());
    let total = total_items.max(0);
    let completed = completed_items.max(0);
    let progress = if total > 0 {
        Some(((completed * 100 + total / 2) / total).clamp(0, 100))
    } else if status == "queued" {
        Some(0)
    } else if status == "succeeded" {
        Some(100)
    } else {
        None
    };
    let title = match role_name.as_deref() {
        Some(name) => format!("{name}的记忆整理"),
        None => "记忆整理".to_owned(),
    };
    let result_summary = if total > 0 {
        format!("已处理 {completed} / {total} 条")
    } else {
        "未记录处理条数".to_owned()
    };
    let destination = match (state, role_id, role_name.as_ref()) {
        (TaskState::Failed, Some(rid), Some(_)) => format!("/memory?role_id={rid}"),
        _ => "/memory".to_owned(),
    };
    let status_message = if state == TaskState::Failed {
        "记忆整理未完成，可到记忆页查看"
    } else {
        message
    };
    // Retained embedding jobs are readable after their worker was retired.
    let mut item = json!({
        "task_id": id,
        "task_type": EMBEDDING,
        "status": status,
        "title": title,
        "result_summary": result_summary,
        "role_id": role_id,
        "role_name": role_name,
        "progress_percentage": progress,
        "started_at_ms": start_time.map(|v| (v * 1000.0) as i64).or(created_ms),
        "finished_at_ms": end_time.map(|v| (v * 1000.0) as i64),
        "can_cancel": false,
        "can_retry": false,
        "destination": destination,
        "status_message": status_message,
    });
    if state == TaskState::Failed {
        let error_message = match raw_error.as_deref() {
            Some("vector_local_write_failed") => "向量写入失败",
            Some("gateway_result_persistence_failed") => "向量结果保存失败",
            Some("embedding_retry_exhausted") => "自动重试次数已用完",
            _ => "记忆整理失败",
        };
        item["error_message"] = json!(error_message);
    }
    Ok(item)
}

fn load_revision_snapshot(
    conn: &Connection,
    owner: &str,
    role_id: i64,
    lineage_id: Option<&str>,
    revision_id: &str,
) -> DomainResult<Option<(i64, i64, Option<String>, Value)>> {
    let row = conn
        .query_row(
            "SELECT revision_id, revision_no, operation, validity_status, memory_kind,
                    perspective, title, summary, content, topics, tags,
                    importance, confidence, emotional_intensity, occurred_at,
                    recorded_at, valid_from, valid_to, memory_record_id, supersedes_revision_id
               FROM memory_revision
              WHERE revision_id=?1 AND owner_user_id=?2 AND role_id=?3 AND lineage_id IS ?4",
            params![revision_id, owner, role_id, lineage_id],
            |r| {
                let parse_json_opt = |col: usize| -> Value {
                    r.get::<_, Option<String>>(col)
                        .ok()
                        .flatten()
                        .and_then(|s| serde_json::from_str(&s).ok())
                        .unwrap_or(Value::Null)
                };
                let memory_record_id: i64 = r.get(18)?;
                let revision_no: i64 = r.get(1)?;
                let supersedes: Option<String> = r.get(19)?;
                let snap = json!({
                    "revision_id": r.get::<_, String>(0)?,
                    "revision_no": revision_no,
                    "operation": r.get::<_, String>(2)?,
                    "validity_status": r.get::<_, String>(3)?,
                    "memory_kind": r.get::<_, String>(4)?,
                    "perspective": r.get::<_, String>(5)?,
                    "title": r.get::<_, Option<String>>(6)?,
                    "summary": r.get::<_, Option<String>>(7)?,
                    "content": r.get::<_, String>(8)?,
                    "topics": parse_json_opt(9),
                    "tags": parse_json_opt(10),
                    "importance": r.get::<_, f64>(11)?,
                    "confidence": r.get::<_, f64>(12)?,
                    "emotional_intensity": r.get::<_, f64>(13)?,
                    "occurred_at": r.get::<_, Option<f64>>(14)?,
                    "recorded_at": r.get::<_, Option<f64>>(15)?,
                    "valid_from": r.get::<_, Option<f64>>(16)?,
                    "valid_to": r.get::<_, Option<f64>>(17)?,
                });
                Ok((memory_record_id, revision_no, supersedes, snap))
            },
        )
        .optional()?;
    Ok(row)
}

pub fn embedding_memories(
    conn: &Connection,
    owner: &str,
    role_id: i64,
    task_id: &str,
    offset: i64,
    limit: i64,
) -> DomainResult<Value> {
    if role_id <= 0 || offset < 0 || !(1..=50).contains(&limit) {
        return Err(invalid());
    }
    let task_row = conn
        .query_row(
            "SELECT e.lineage_id, e.work_items_json, e.status, e.total_items
               FROM embedding_task e
               JOIN role_character r ON r.owner_user_id=e.user_id AND r.role_id=e.role_id
              WHERE e.user_id=?1 AND e.task_id=?2 AND e.role_id=?3",
            params![owner, task_id, role_id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(task_missing)?;
    let (task_lineage, work_raw, recorded_status, total_items) = task_row;
    let task_status = TaskState::from_record(&recorded_status).wire();
    let work: Vec<Value> = work_raw
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Vec<Value>>(raw).ok())
        .unwrap_or_default();
    let active_lineage: Option<String> = conn
        .query_row(
            "SELECT lineage_id FROM chat_chapter
              WHERE user_id=?1 AND role_id=?2 AND status='active' AND active_marker='active'
              ORDER BY id DESC LIMIT 1",
            params![owner, role_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let now = crate::runtime::clock::BusinessClock::now_utc_for_account(conn, owner)
        .as_millisecond() as f64
        / 1000.0;
    let start = (offset as usize).min(work.len());
    let end = start.saturating_add(limit as usize).min(work.len());
    let page = &work[start..end];
    let mut items = Vec::with_capacity(page.len());
    for (idx, entry) in page.iter().enumerate() {
        let index = start + idx;
        let memory_id = entry["memory_record_id"].as_i64().filter(|&id| id > 0);
        let revision_id = entry["memory_revision_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let revision_no = entry["memory_revision_no"].as_i64().filter(|&n| n > 0);
        let after_row = match (memory_id, revision_id, revision_no) {
            (Some(mid), Some(rev_id), Some(rev_no)) => {
                load_revision_snapshot(conn, owner, role_id, task_lineage.as_deref(), rev_id)?
                    .filter(|(rec_id, rno, _, _)| *rec_id == mid && *rno == rev_no)
            }
            _ => None,
        };
        let before_snap = match (memory_id, after_row.as_ref()) {
            (Some(mid), Some((_, rev_no, Some(prev_id), _))) => {
                load_revision_snapshot(conn, owner, role_id, task_lineage.as_deref(), prev_id)?
                    .filter(|(rec_id, prev_no, _, _)| *rec_id == mid && *prev_no < *rev_no)
                    .map(|(_, _, _, snap)| snap)
            }
            _ => None,
        };
        let after_snap = after_row.as_ref().map(|(_, _, _, snap)| snap.clone());
        let before_status = if before_snap.is_some() {
            "available"
        } else if after_snap
            .as_ref()
            .is_some_and(|snap| snap["operation"] == "create" && snap["revision_no"] == 1)
        {
            "not_applicable"
        } else {
            "not_recorded"
        };
        let vector_operation = match entry["operation"].as_str() {
            Some(op @ ("upsert" | "delete" | "rebuild")) => op,
            _ => "unknown",
        };
        let (current_state, current_reason, locator, rec_type, rec_curr_rev) =
            if let Some(mid) = memory_id {
                super::memory_recall::trace_memory_state(
                    conn,
                    owner,
                    role_id,
                    task_lineage.as_deref(),
                    active_lineage.as_deref(),
                    mid,
                    now,
                )?
            } else {
                (
                    "unavailable".into(),
                    "record_not_retained".into(),
                    None,
                    None,
                    None,
                )
            };
        let frozen_type = entry["memory_type"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let memory_type_source = if frozen_type.is_some() {
            "task_identity"
        } else if rec_type.is_some() {
            "current_record"
        } else {
            "unavailable"
        };
        let memory_type = frozen_type.or(rec_type);
        let revision_is_current = rec_curr_rev
            .as_deref()
            .zip(after_snap.as_ref().and_then(|s| s["revision_id"].as_str()))
            .is_some_and(|(cur, rev)| cur == rev);
        let revision_operation = after_snap
            .as_ref()
            .and_then(|s| s["operation"].as_str())
            .map(str::to_owned);
        let retained_rev_id = after_snap
            .as_ref()
            .and_then(|s| s["revision_id"].as_str())
            .map(str::to_owned);
        items.push(json!({
            "index": index,
            "memory_id": memory_id,
            "memory_type": memory_type,
            "memory_type_source": memory_type_source,
            "revision_id": retained_rev_id,
            "trace_status": if after_snap.is_some() { "available" } else { "unavailable" },
            "unavailable_reason": if after_snap.is_some() { Value::Null } else { json!("exact_revision_not_retained") },
            "vector_operation": vector_operation,
            "revision_operation": revision_operation,
            "before_status": before_status,
            "before": before_snap,
            "after": after_snap,
            "revision_is_current": revision_is_current,
            "current_state": current_state,
            "current_reason": current_reason,
            "locator": locator,
        }));
    }
    let total = total_items.max(0);
    let recorded = work.len() as i64;
    let has_more = end < work.len();
    let identity_coverage = if work.is_empty() {
        "unavailable"
    } else if recorded == total {
        "complete"
    } else {
        "partial"
    };
    Ok(json!({
        "task_id": task_id,
        "task_type": EMBEDDING,
        "role_id": role_id,
        "lineage_id": task_lineage,
        "semantics": "vector_sync",
        "semantics_message": "本任务同步记忆向量；关联修订及前后原文来自记忆版本账本，不表示本任务执行了正文增改删。",
        "task_status": task_status,
        "recorded_task_status": recorded_status,
        "total_items": total,
        "recorded_items": recorded,
        "unrecorded_items": (total - recorded).max(0),
        "identity_coverage": identity_coverage,
        "offset": offset,
        "limit": limit,
        "items": items,
        "has_more": has_more,
        "next_offset": if has_more { json!(end) } else { Value::Null },
    }))
}

#[cfg(test)]
mod tests;
