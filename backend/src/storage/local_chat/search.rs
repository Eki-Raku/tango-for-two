//! 本地聊天历史检索与按日分布查询。
use super::reads::{
    history_scope, read_history_row, HISTORY_SELECT_SQL, HISTORY_VISIBLE_WHERE_SQL,
};
use super::*;

fn optional_bool(input: &Value, key: &str) -> DomainResult<bool> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(value)) => Ok(*value),
        Some(_) => Err(invalid()),
    }
}

fn parse_optional_date(input: &Value, key: &str) -> DomainResult<Option<Date>> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            if raw.len() != 10 {
                return Err(invalid());
            }
            let date = Date::strptime("%Y-%m-%d", raw).map_err(|_| invalid())?;
            if date.strftime("%Y-%m-%d").to_string() != *raw {
                return Err(invalid());
            }
            Ok(Some(date))
        }
        Some(_) => Err(invalid()),
    }
}

fn display_timezone(conn: &Connection, owner: &str) -> DomainResult<TimeZone> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT coalesce(nullif(trim(display_timezone_name), ''), nullif(trim(timezone_name), ''), 'Asia/Shanghai')
             FROM \"user\" WHERE user_id=?1",
            params![owner],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw
        .and_then(|name| jiff::tz::TimeZone::get(&name).ok())
        .unwrap_or(jiff::tz::TimeZone::get("Asia/Shanghai").expect("内置 IANA 时区")))
}

fn message_type_clause(kind: &str) -> DomainResult<&'static str> {
    match kind {
        "sticker" => Ok("(h.sticker_type IS NOT NULL OR h.message_type='sticker')"),
        "action" => {
            Ok("(NOT (h.sticker_type IS NOT NULL OR h.message_type='sticker') AND h.message_type='action')")
        }
        "scene" => Ok(
            "((NOT (h.sticker_type IS NOT NULL OR h.message_type='sticker') OR (h.sticker_type='role_sticker' AND json_extract(h.sticker_metadata,'$.media_kind')='photo' AND length(trim(h.message))>0)) AND h.message_type!='action' AND (h.message_type='scene' OR h.interaction_mode='scene'))",
        ),
        "text" => Ok(
            "((NOT (h.sticker_type IS NOT NULL OR h.message_type='sticker') OR (h.sticker_type='role_sticker' AND json_extract(h.sticker_metadata,'$.media_kind')='photo' AND length(trim(h.message))>0)) AND h.message_type='text' AND (h.interaction_mode IS NULL OR h.interaction_mode!='scene'))",
        ),
        _ => Err(invalid()),
    }
}

/// 在当前角色可见范围内按关键词、消息类型、发送者和日期检索本地聊天记录。
pub fn search_history(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Value> {
    let (role, chapter) = history_scope(conn, owner, input)?;
    let query = match input.get("query") {
        None | Some(Value::Null) => "",
        Some(Value::String(text)) => text.trim(),
        Some(_) => return Err(invalid()),
    };
    if query.chars().count() > 100 {
        return Err(invalid());
    }
    let message_predicates = match input.get("message_types") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| message_type_clause(item.as_str().ok_or_else(invalid)?))
            .collect::<DomainResult<Vec<_>>>()?,
        Some(_) => return Err(invalid()),
    };
    let sender = match input.get("sender") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if matches!(value.as_str(), "user" | "assistant") => {
            Some(value.as_str())
        }
        Some(_) => return Err(invalid()),
    };
    let start = parse_optional_date(input, "date_from")?;
    let end = parse_optional_date(input, "date_to")?;
    if let (Some(from), Some(to)) = (start, end) {
        if from > to {
            return Err(invalid());
        }
    }
    if query.is_empty()
        && message_predicates.is_empty()
        && sender.is_none()
        && start.is_none()
        && end.is_none()
    {
        return Err(invalid());
    }
    let limit = optional_id(input, "limit")?.unwrap_or(30);
    if !(1..=50).contains(&limit) {
        return Err(invalid());
    }
    let detailed = optional_bool(input, "detailed")?;
    let mut upper_bound_id = optional_id(input, "upper_bound_id")?;
    let before_id = match optional_id(input, "before_id")? {
        Some(0) => return Err(invalid()),
        other => other,
    };
    if detailed && upper_bound_id.is_none() {
        let max_sql = format!(
            "{ROUTE_SQL} SELECT coalesce(max(h.id), 0) FROM chat_history h WHERE {HISTORY_VISIBLE_WHERE_SQL}"
        );
        let computed: i64 =
            conn.query_row(&max_sql, params![owner, role, chapter], |r| r.get(0))?;
        upper_bound_id = Some(computed);
    }

    let mut args: Vec<SqlValue> = vec![
        SqlValue::from(owner.to_owned()),
        SqlValue::from(role),
        chapter.map(SqlValue::from).unwrap_or(SqlValue::Null),
    ];
    let mut clauses = vec!["h.role IN ('user','assistant')".to_owned()];
    if let Some(upper) = upper_bound_id {
        args.push(upper.into());
        clauses.push(format!("h.id <= ?{}", args.len()));
    }
    if !query.is_empty() {
        let escaped = query
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        args.push(format!("%{escaped}%").into());
        clauses.push(format!(
            "lower(h.message) LIKE lower(?{}) ESCAPE '\\'",
            args.len()
        ));
    }
    if !message_predicates.is_empty() {
        clauses.push(format!("({})", message_predicates.join(" OR ")));
    }
    if let Some(sender) = sender {
        args.push(sender.to_owned().into());
        clauses.push(format!("h.role = ?{}", args.len()));
    }
    let dates = if start.is_some() || end.is_some() {
        let zone = display_timezone(conn, owner)?;
        let end = end.map(Date::tomorrow).transpose().map_err(|_| invalid())?;
        crate::storage::local_dates::date_filter(&zone, start, end, "h.timestamp", &mut args)
            .ok_or_else(invalid)?
    } else {
        String::new()
    };

    let mut filter_where = format!("{HISTORY_VISIBLE_WHERE_SQL} AND {}{dates}", clauses.join(" AND "));
    let total: i64 = if detailed {
        let count_sql =
            format!("{ROUTE_SQL} SELECT count(h.id) FROM chat_history h WHERE {filter_where}");
        conn.query_row(&count_sql, params_from_iter(args.iter()), |r| r.get(0))?
    } else {
        0
    };

    if let Some(before) = before_id {
        args.push(before.into());
        filter_where.push_str(&format!(" AND h.id < ?{}", args.len()));
    }
    let fetch_limit = limit + i64::from(detailed);
    args.push(fetch_limit.into());
    let rows_sql = format!(
        "{ROUTE_SQL} {HISTORY_SELECT_SQL} WHERE {filter_where} ORDER BY h.id DESC LIMIT ?{}",
        args.len()
    );
    let mut stmt = conn.prepare(&rows_sql)?;
    let mut rows = stmt
        .query_map(params_from_iter(args.iter()), read_history_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    if detailed {
        let has_more = rows.len() > limit as usize;
        rows.truncate(limit as usize);
        let next_before_id = if has_more {
            rows.last().and_then(|row| row["id"].as_i64())
        } else {
            None
        };
        Ok(json!({
            "items": rows,
            "total": total,
            "next_before_id": next_before_id,
            "upper_bound_id": upper_bound_id.unwrap_or(0),
        }))
    } else {
        Ok(json!(rows))
    }
}

/// 按用户显示时区汇总指定月份内包含聊天记录的日期列表或每日计数。
pub fn history_days(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Value> {
    let (role, chapter) = history_scope(conn, owner, input)?;
    let month = input
        .get("month")
        .and_then(Value::as_str)
        .filter(|value| value.len() == 7 && value.as_bytes()[4] == b'-')
        .ok_or_else(invalid)?;
    let start_date = Date::strptime("%Y-%m-%d", &format!("{month}-01")).map_err(|_| invalid())?;
    if start_date.strftime("%Y-%m").to_string() != month {
        return Err(invalid());
    }
    let detailed = optional_bool(input, "detailed")?;
    let next_month = if start_date.month() == 12 {
        Date::new(start_date.year() + 1, 1, 1)
    } else {
        Date::new(start_date.year(), start_date.month() + 1, 1)
    }
    .map_err(|_| invalid())?;
    let tz = display_timezone(conn, owner)?;
    let mut args = vec![owner.to_owned().into(), role.into(), chapter.map_or(SqlValue::Null, SqlValue::from)];
    let dates = crate::storage::local_dates::date_filter(
        &tz, Some(start_date), Some(next_month), "h.timestamp", &mut args,
    )
    .ok_or_else(invalid)?;

    let sql = format!(
        "{ROUTE_SQL} SELECT h.id, h.timestamp
         FROM chat_history h
         WHERE {HISTORY_VISIBLE_WHERE_SQL}
           AND h.role IN ('user','assistant')
           AND h.timestamp IS NOT NULL{dates}
         ORDER BY h.id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params_from_iter(args.iter()), |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut days: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for (msg_id, ts) in rows {
        let secs = ts.floor() as i64;
        let nanos = ((ts - ts.floor()) * 1_000_000_000.0).clamp(0.0, 999_999_999.0) as i32;
        if let Ok(utc) = Timestamp::new(secs, nanos) {
            let day = utc.to_zoned(tz.clone()).strftime("%Y-%m-%d").to_string();
            days.entry(day)
                .and_modify(|(count, _)| *count += 1)
                .or_insert((1, msg_id));
        }
    }

    if detailed {
        let list = days
            .into_iter()
            .map(|(date, (count, first_message_id))| {
                json!({"date": date, "count": count, "first_message_id": first_message_id})
            })
            .collect::<Vec<_>>();
        Ok(json!({"days": list}))
    } else {
        Ok(json!(days.into_keys().collect::<Vec<_>>()))
    }
}
