use super::generation::reply_failure_code;
use super::*;

pub(super) fn history_scope(
    conn: &Connection,
    owner: &str,
    input: &Value,
) -> DomainResult<(i64, Option<i64>)> {
    let role = id(input, "role_id")?;
    let owned: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM role_character WHERE owner_user_id=?1 AND role_id=?2)",
        params![owner, role],
        |r| r.get(0),
    )?;
    if !owned {
        return Err(STALE);
    }
    let chapter = match optional_id(input, "chapter_id")? {
        Some(id) => {
            let found:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM chat_chapter WHERE user_id=?1 AND role_id=?2 AND id=?3)",
                params![owner,role,id],|r|r.get(0))?;
            if !found {
                return Err(STALE);
            }
            Some(id)
        }
        None => conn
            .query_row(
                "SELECT id FROM chat_chapter WHERE user_id=?1 AND role_id=?2
                         AND status='active' AND active_marker='active'",
                params![owner, role],
                |r| r.get(0),
            )
            .optional()?,
    };
    Ok((role, chapter))
}

pub(super) const HISTORY_SELECT_SQL: &str = "SELECT h.id,h.chapter_id,h.role,h.message,h.message_type,h.interaction_mode,h.channel,
          h.timestamp,h.role_read_at,h.sticker_type,h.sticker_metadata,h.reply_to,h.proactive_event_id,h.source_type,
          h.assistant_turn_id,
          CASE WHEN c.id IS NOT NULL AND r.role_id IS NOT NULL AND r.archived_at IS NULL
                 AND j.lineage_id IS c.lineage_id AND j.chapter_version IS c.last_activated_at
                 AND j.role_task_epoch=coalesce(w.revision,0)
                 AND j.boundary_version=coalesce((SELECT b.relationship_boundary_version FROM bond b
                   WHERE b.user_id=j.owner_user_id AND b.character_id=j.role_id AND b.lineage_id IS j.lineage_id
                   ORDER BY b.id DESC LIMIT 1),0)
               THEN j.status END,
          j.id,h.device_memory_recall,
          CASE WHEN pe.id IS NOT NULL THEN (
            SELECT json_group_array(m.id)
            FROM memory_record m
            WHERE m.user_id=h.user_id AND m.role_id=h.role_id AND m.lineage_id IS pe.lineage_id
              AND m.is_archived=0 AND m.validity_status='active'
              AND m.id IN (
                SELECT value FROM json_each(
                  CASE
                    WHEN json_valid(pe.source_memory_ids) AND json_type(pe.source_memory_ids)='array'
                      THEN pe.source_memory_ids
                    WHEN json_extract(ep.diagnostic_json,'$.memory_id') IS NOT NULL
                      THEN json_array(json_extract(ep.diagnostic_json,'$.memory_id'))
                    ELSE '[]'
                  END
                )
              )
          ) END,
          ep.event_type,
          (SELECT i.operation_id FROM local_chat_input i WHERE i.history_id=h.id AND i.owner_user_id=h.user_id
              ORDER BY i.job_id LIMIT 1)
         FROM chat_history h LEFT JOIN local_chat_job j ON j.id=(SELECT max(k.id) FROM local_chat_job k
               JOIN local_chat_input i ON i.job_id=k.id WHERE i.history_id=h.id AND k.owner_user_id=h.user_id)
         LEFT JOIN chat_chapter c ON c.id=j.chapter_id AND c.user_id=j.owner_user_id AND c.role_id=j.role_id
               AND c.status='active' AND c.active_marker='active'
         LEFT JOIN role_character r ON r.owner_user_id=j.owner_user_id AND r.role_id=j.role_id
         LEFT JOIN local_role_task_epoch w ON w.owner_user_id=j.owner_user_id AND w.role_id=j.role_id
         LEFT JOIN proactive_event pe ON pe.id=h.proactive_event_id AND pe.user_id=h.user_id
         LEFT JOIN event_pool_event ep ON ep.id=(SELECT max(e.id) FROM event_pool_event e
               WHERE e.proactive_event_id=pe.id AND e.user_id=pe.user_id AND e.role_id=pe.character_id)";

pub(super) const HISTORY_VISIBLE_WHERE_SQL: &str = "h.user_id=?1 AND h.role_id=?2 AND ((?3 IS NULL AND h.chapter_id IS NULL) OR (EXISTS(SELECT 1 FROM route r WHERE r.id=h.chapter_id AND (r.cutoff IS NULL OR h.id<=r.cutoff)) AND EXISTS(SELECT 1 FROM route WHERE parent IS NULL OR fork IS NULL)))";

pub(super) fn read_history_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut result = json!({"id":row.get::<_,i64>(0)?,"chapter_id":row.get::<_,Option<i64>>(1)?,
        "role":row.get::<_,String>(2)?,"message":row.get::<_,String>(3)?,"message_type":row.get::<_,String>(4)?,
        "interaction_mode":row.get::<_,Option<String>>(5)?,"channel":row.get::<_,String>(6)?,
        "timestamp":row.get::<_,Option<f64>>(7)?,"role_read_at":row.get::<_,Option<f64>>(8)?,
        "sticker_type":row.get::<_,Option<String>>(9)?,"proactive_event_id":row.get::<_,Option<i64>>(12)?,
        "source":row.get::<_,Option<String>>(13)?,"assistant_turn_id":row.get::<_,Option<String>>(14)?});
    for (column, key) in [
        (10, "sticker_metadata"),
        (11, "reply_to"),
        (17, "device_memory_recall"),
    ] {
        if let Some(value) = row.get::<_, Option<String>>(column)? {
            let parsed = serde_json::from_str::<Value>(&value).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(
                    column,
                    rusqlite::types::Type::Text,
                    Box::new(err),
                )
            })?;
            result[key] = parsed;
        }
    }
    if let Some(job) = row.get::<_, Option<i64>>(16)? {
        result["job_id"] = json!(job);
    }
    if let Some(operation) = row.get::<_, Option<String>>(20)? {
        result["client_operation_id"] = json!(operation);
    }
    let status = row.get::<_, Option<String>>(15)?;
    if let Some(error) = reply_failure_code(status.as_deref().unwrap_or_default()) {
        result["delivery_state"] = json!("failed");
        result["reply_error_code"] = json!(error);
    }
    if row.get::<_, Option<i64>>(12)?.is_some() {
        let source_count = row
            .get::<_, Option<String>>(18)?
            .and_then(|raw| serde_json::from_str::<Vec<i64>>(&raw).ok())
            .map(|ids| ids.into_iter().filter(|id| *id > 0).count())
            .unwrap_or(0);
        let event_type = row
            .get::<_, Option<String>>(19)?
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        let mut metadata = json!({
            "proactive_feedback": {
                "less_like_this": event_type.is_some(),
                "suppress_source": source_count == 1,
                "reduce_today": true,
                "pause": true
            }
        });
        if let Some(ref et) = event_type {
            metadata["event_pool"] = json!({ "event_type": et });
        }
        result["metadata"] = metadata;
    }
    Ok(result)
}

pub fn history(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Value> {
    let (role, chapter) = history_scope(conn, owner, input)?;
    let before = optional_id(input, "before_id")?;
    let after = optional_id(input, "after_id")?;
    let around = optional_id(input, "around_id")?;
    if [before.is_some(), after.is_some(), around.is_some()]
        .into_iter()
        .filter(|x| *x)
        .count()
        > 1
    {
        return Err(invalid());
    }
    let limit = optional_id(input, "limit")?.unwrap_or(20).clamp(1, 100);
    let sql = format!(
        "{ROUTE_SQL} {HISTORY_SELECT_SQL}
         WHERE {HISTORY_VISIBLE_WHERE_SQL}
           AND (?4 IS NULL OR h.id<?4) AND (?5 IS NULL OR h.id>?5)
         ORDER BY CASE WHEN ?7 IS NOT NULL THEN abs(h.id-?7) END,
                  CASE WHEN ?5 IS NOT NULL THEN h.id END ASC,h.id DESC LIMIT ?6"
    );
    // Incremental reads use an exclusive local history ID, which can be a gap
    // or belong to another role. Shared transcript order is for display reads.
    let shared: bool = after.is_none() && conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM shared_role_cache WHERE owner_user_id=?1 AND role_id=?2)",
        params![owner, role],
        |row| row.get(0),
    )?;
    let sql = if shared {
        format!("{ROUTE_SQL},
             mapped AS (SELECT history_id,max(message_cursor) AS cursor,max(part) AS part
                         FROM shared_message_cache WHERE owner_user_id=?1 AND role_id=?2 GROUP BY history_id),
             ordered AS (SELECT history.id,row_number() OVER (ORDER BY coalesce(mapped.cursor,0),
                        coalesce(mapped.part,0),history.id) AS pos
                         FROM chat_history history LEFT JOIN mapped ON mapped.history_id=history.id
                         WHERE history.user_id=?1 AND history.role_id=?2),
             selected AS (SELECT id,pos FROM ordered
                         WHERE (?4 IS NULL OR pos<(SELECT pos FROM ordered WHERE id=?4)))
             {HISTORY_SELECT_SQL} JOIN selected ON selected.id=h.id
             WHERE {HISTORY_VISIBLE_WHERE_SQL}
             ORDER BY CASE WHEN ?7 IS NOT NULL THEN abs(pos-(SELECT pos FROM ordered WHERE id=?7)) END,
                      pos DESC LIMIT ?6")
    } else {
        sql
    };
    let mut statement = conn.prepare(&sql)?;
    let mut result = statement
        .query_map(
            params![owner, role, chapter, before, after, limit, around],
            read_history_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if around.is_some() {
        if shared {
            let mut positions = std::collections::HashMap::new();
            let mut lookup = conn.prepare(
                "SELECT message_cursor,part FROM shared_message_cache
                WHERE owner_user_id=?1 AND role_id=?2 AND history_id=?3 ORDER BY part DESC LIMIT 1",
            )?;
            for value in &result {
                let id = value["id"].as_i64().unwrap_or_default();
                let position = lookup
                    .query_row(params![owner, role, id], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
                    })
                    .optional()?
                    .unwrap_or_default();
                positions.insert(id, position);
            }
            result.sort_by_key(|value| {
                let id = value["id"].as_i64().unwrap_or_default();
                (positions[&id], id)
            });
        } else {
            result.sort_by_key(|value| value["id"].as_i64());
        }
    } else if after.is_none() {
        result.reverse();
    }
    Ok(json!(result))
}

pub fn unread_summary(conn: &Connection, owner: &str) -> DomainResult<Value> {
    let mut stmt=conn.prepare("SELECT c.role_id,c.id,c.lineage_id FROM chat_chapter c
      JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
      WHERE c.user_id=?1 AND c.status='active' AND c.active_marker='active' AND r.archived_at IS NULL ORDER BY c.role_id")?;
    let data = stmt
        .query_map([owner], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut result = Vec::new();
    for (role, chapter, lineage) in data {
        let key = lineage
            .as_deref()
            .unwrap_or("")
            .trim()
            .chars()
            .take(36)
            .collect::<String>();
        let last: i64 = conn
            .query_row(
                "SELECT last_read_history_id FROM conversation_read_cursor
                WHERE owner_user_id=?1 AND role_id=?2 AND chapter_id=?3 AND lineage_id=?4",
                params![owner, role, chapter, key],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let sql=format!("{ROUTE_SQL} SELECT coalesce(max(h.id),0),count(CASE WHEN h.id>?4 THEN 1 END)
              FROM chat_history h WHERE h.user_id=?1 AND h.role_id=?2 AND h.role='assistant' AND {VISIBLE_SQL}");
        let (latest, count): (i64, i64) =
            conn.query_row(&sql, params![owner, role, chapter, last], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        result.push(
            json!({"role_id":role,"chapter_id":chapter,"lineage_id":lineage,
          "latest_visible_history_id":latest,"last_read_history_id":last,"unread_count":count}),
        );
    }
    Ok(json!(result))
}

pub fn events_since(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Value> {
    let (role, chapter) = if input["role_id"].is_null() && input["chapter_id"].is_null() {
        (None, None)
    } else {
        let (role, chapter) = history_scope(conn, owner, input)?;
        (Some(role), Some(chapter))
    };
    let after = optional_id(input, "after_event_id")?.unwrap_or(0);
    let limit = optional_id(input, "limit")?.unwrap_or(100).clamp(1, 200);
    let mut stmt=conn.prepare("SELECT e.id,e.event_type,e.payload FROM local_chat_event e
      JOIN local_chat_job j ON j.id=e.job_id
      JOIN chat_chapter c ON c.id=e.chapter_id AND c.user_id=e.owner_user_id AND c.role_id=e.role_id
      JOIN role_character r ON r.owner_user_id=e.owner_user_id AND r.role_id=e.role_id
      WHERE e.owner_user_id=?1 AND e.id>?4 AND (?2 IS NULL OR (e.role_id=?2 AND e.chapter_id=?3))
        AND c.status='active' AND c.active_marker='active' AND c.lineage_id IS j.lineage_id
        AND c.last_activated_at IS j.chapter_version AND r.archived_at IS NULL
            AND j.role_task_epoch=coalesce((SELECT w.revision FROM local_role_task_epoch w
              WHERE w.owner_user_id=j.owner_user_id AND w.role_id=j.role_id),0)
        AND j.boundary_version=coalesce((SELECT b.relationship_boundary_version FROM bond b
          WHERE b.user_id=e.owner_user_id AND b.character_id=e.role_id AND b.lineage_id IS c.lineage_id
          ORDER BY b.id DESC LIMIT 1),0)
      ORDER BY e.id LIMIT ?5")?;
    let data = stmt
        .query_map(params![owner, role, chapter, after, limit], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!(data
        .into_iter()
        .map(|(id, kind, payload)| Ok(
            json!({"event_id":id,"event_type":kind,"data":serde_json::from_str::<Value>(&payload)?})
        ))
        .collect::<DomainResult<Vec<_>>>()?))
}

pub fn event_feed_tail(conn: &Connection, owner: &str) -> DomainResult<Value> {
    let (chat, proactive): (i64, i64) = conn.query_row(
        "SELECT (SELECT coalesce(max(id),0) FROM local_chat_event WHERE owner_user_id=?1),
                (SELECT coalesce(max(id),0) FROM proactive_event WHERE user_id=?1
                 AND status='fired' AND invalidated_at IS NULL)",
        [owner],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(json!({"chat":chat,"proactive":proactive}))
}

pub fn event_feed(
    conn: &Connection,
    owner: &str,
    chat_after: i64,
    proactive_after: i64,
) -> DomainResult<Value> {
    let chat = events_since(conn, owner, &json!({"after_event_id":chat_after.max(0),"limit":100}))?;
    let proactive = crate::life::delivered_contacts_since(conn, owner, proactive_after.max(0), 100)?;
    let position = crate::role_assets::shared::position(conn)?;
    Ok(json!({"chat":chat,"proactive":proactive,"sharedPosition":position}))
}

pub fn task_report(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Value> {
    crate::storage::task_center::report(
        conn,
        owner,
        input["task_type"].as_str().unwrap_or("all"),
        input["cursor"].as_str(),
        optional_id(input, "role_id")?,
        optional_id(input, "limit")?.unwrap_or(30),
    )
}
