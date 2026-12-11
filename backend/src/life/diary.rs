use jiff::civil::Date;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};

use super::schedule::scope;
use crate::{
    storage::memory_recall::{self, RecallScope},
    DomainResult, T2Error,
};

fn day(value: &Value, fallback: Date) -> DomainResult<Date> {
    if value.is_null() {
        return Ok(fallback);
    }
    value
        .as_str()
        .and_then(|value| Date::strptime("%Y-%m-%d", value).ok())
        .ok_or_else(|| T2Error::Validation("invalid diary date".into()))
}

pub fn diary_snapshot(
    db: &Connection,
    owner: &str,
    role: i64,
    body: &Value,
) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let today = crate::runtime::clock::BusinessClock::now_utc_for_account(db, owner)
        .to_zoned(active.zone.clone())
        .date();
    let date = day(&body["target_date"], today)?;
    if date > today {
        return Err(T2Error::LocalRoleConflict);
    }
    let lineage = active
        .lineage
        .as_deref()
        .ok_or(T2Error::LocalRoleConflict)?;
    let epoch: i64 = db.query_row(
        "SELECT coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?1 AND role_id=?2),0)",
        params![owner,role],|row|row.get(0),
    )?;
    Ok(
        json!({"date":date,"chapter":active.chapter,"lineage":lineage,"epoch":epoch,
        "timezone":active.zone.iana_name(),"sources":memory_recall::diary_sources(db,
            RecallScope {owner,role_id:role,lineage_id:lineage},active.chapter,date,active.zone)?}),
    )
}

pub fn read_diaries(db: &Connection, owner: &str, role: i64, body: &Value) -> DomainResult<Value> {
    let (active, archived) = super::schedule::read_scope(db, owner, role, true)?;
    let today = crate::runtime::clock::BusinessClock::now_utc_for_account(db, owner)
        .to_zoned(active.zone.clone())
        .date();
    let selected = day(&body["date"], today)?.to_string();
    let month = if body["month"].is_null() {
        selected[..7].to_owned()
    } else {
        let raw = body["month"]
            .as_str()
            .ok_or_else(|| T2Error::Validation("invalid diary month".into()))?;
        let date = day(&json!(format!("{raw}-01")), today)?;
        format!("{:04}-{:02}", date.year(), date.month())
    };
    let mut query = db.prepare(
        "SELECT r.id,r.memory_key,v.revision_id,v.content FROM memory_record r JOIN memory_revision v
            ON v.revision_id=r.current_revision_id AND v.memory_record_id=r.id AND v.owner_user_id=r.user_id
            AND v.role_id=r.role_id AND v.lineage_id IS r.lineage_id
         WHERE r.user_id=?1 AND r.role_id=?2 AND r.lineage_id IS ?3 AND r.memory_type='diary'
            AND r.memory_key LIKE 'diary-%' AND r.is_archived=0 AND r.validity_status='active'
            AND v.validity_status='active'
         ORDER BY r.memory_key DESC",
    )?;
    let rows = query.query_map(params![owner, role, active.lineage], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;
    let mut dates = Vec::new();
    let mut latest = None;
    let mut entry = None;
    let mut invalidated = Vec::new();
    let scope = RecallScope {
        owner,
        role_id: role,
        lineage_id: active
            .lineage
            .as_deref()
            .ok_or(T2Error::LocalRoleConflict)?,
    };
    for row in rows {
        let (id, key, revision, content) = row?;
        let date = &key[6..];
        if Date::strptime("%Y-%m-%d", date).is_err() {
            continue;
        }
        if !memory_recall::is_current_source(db, scope, id, &revision)? {
            if date.starts_with(&month) || date == selected {
                invalidated.push(json!({"date":date,"reason":"source_corrected"}));
            }
            continue;
        }
        if date <= today.to_string().as_str() && latest.is_none() {
            latest = Some(date.to_owned());
        }
        if date.starts_with(&month) {
            dates.push(date.to_owned());
        }
        if date == selected {
            entry = Some(
                json!({"id":id,"role_id":role,"lineage_id":active.lineage,"current_revision_id":revision,
                "memory_type":"diary","memory_key":key,"content":content}),
            );
        }
    }
    Ok(
        json!({"role_id":role,"role_archived":archived,"lineage_id":active.lineage,"month":month,"selected_date":selected,
        "entry_dates":dates,"selected_entry":entry,"latest_date":latest,
        "diary_context":{"local_date":today,"timezone_name":active.zone.iana_name(),"invalidated_dates":invalidated}}),
    )
}

pub fn read_diary_entry(db: &Connection, owner: &str, id: i64) -> DomainResult<Value> {
    let row = db
        .query_row(
            "SELECT r.role_id, r.lineage_id, v.content
             FROM memory_record r
             JOIN memory_revision v
               ON v.revision_id = r.current_revision_id
              AND v.memory_record_id = r.id
              AND v.owner_user_id = r.user_id
              AND v.role_id = r.role_id
              AND v.lineage_id IS r.lineage_id
             WHERE r.user_id = ?1
               AND r.id = ?2
               AND r.memory_type = 'diary'
               AND r.memory_key LIKE 'diary-%'
               AND r.is_archived = 0
               AND r.validity_status = 'active'
               AND v.validity_status = 'active'",
            params![owner, id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((role, lineage, content)) = row else {
        return Err(T2Error::NotFound("diary".into()));
    };
    let (active, _) = super::schedule::read_scope(db, owner, role, true)?;
    if active.lineage != lineage {
        return Err(T2Error::NotFound("diary".into()));
    }
    Ok(json!({ "content": content }))
}

pub fn save_diary(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    snapshot: &Value,
    content: &str,
) -> DomainResult<Value> {
    let date = snapshot["date"]
        .as_str()
        .ok_or(T2Error::LocalRoleConflict)?;
    if diary_snapshot(tx, owner, role, &json!({"target_date":date}))? != *snapshot {
        return Err(T2Error::LocalRoleConflict);
    }
    let lineage = snapshot["lineage"]
        .as_str()
        .ok_or(T2Error::LocalRoleConflict)?;
    let key = format!("diary-{date}");
    let existing = tx.query_row(
        "SELECT id,current_revision_no,current_revision_id,content,validity_status,is_archived FROM memory_record
         WHERE user_id=?1 AND role_id=?2 AND lineage_id=?3 AND memory_type='diary' AND memory_key=?4",
        params![owner,role,lineage,key], |row| Ok((
            row.get::<_,i64>(0)?,
            row.get::<_,i64>(1)?,
            row.get::<_,Option<String>>(2)?,
            row.get::<_,String>(3)?,
            row.get::<_,String>(4)?,
            row.get::<_,i64>(5)?,
        )),
    ).optional()?;
    let revision = uuid::Uuid::new_v4().to_string();
    let history = json!(snapshot["sources"]["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["id"].as_i64())
        .collect::<Vec<_>>());
    let sources = json!(snapshot["sources"]["life"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["revision_id"].as_str())
        .collect::<Vec<_>>());
    let at = crate::runtime::clock::BusinessClock::now_utc_for_account(tx, owner).as_millisecond()
        as f64
        / 1000.;
    let (id, number, previous) = if let Some((
        id,
        number,
        previous,
        old_content,
        validity_status,
        is_archived,
    )) = existing
    {
        if validity_status == "active" && is_archived == 0 && old_content == content {
            let same_sources: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM memory_revision WHERE revision_id=?1
                 AND source_history_ids=?2 AND source_memory_revision_ids=?3 AND validity_status='active')",
                params![previous,history.to_string(),sources.to_string()], |row|row.get(0),
            )?;
            if same_sources {
                return Ok(json!({"status":"completed","diary_id":id,"date":date}));
            }
        }
        tx.execute(
            "UPDATE memory_record
             SET content=?2,current_revision_no=?3,current_revision_id=?4,
                 source_history_ids=?5,validity_status='active',is_archived=0,
                 metadata_json=NULLIF(json_remove(coalesce(metadata_json,'{}'),'$.forgotten_by_user'),'{}'),
                 updated_at=CURRENT_TIMESTAMP
             WHERE id=?1",
            params![id, content, number + 1, revision, history.to_string()],
        )?;
        tx.execute(
            "UPDATE memory_revision SET validity_status='superseded',updated_at=CURRENT_TIMESTAMP
             WHERE memory_record_id=?1 AND owner_user_id=?2 AND role_id=?3 AND validity_status='active'",
            params![id, owner, role],
        )?;
        tx.execute(
            "DELETE FROM t2_memory_vector WHERE owner_user_id=?1 AND role_id=?2 AND memory_record_id=?3",
            params![owner, role, id],
        )?;
        clear_memory_tombstones(tx, owner, role, id)?;
        (id, number + 1, previous)
    } else {
        let id = tx.query_row(
            "INSERT INTO memory_record(user_id,role_id,lineage_id,memory_type,memory_key,memory_kind,perspective,
               validity_status,current_revision_no,current_revision_id,content,source_history_ids,importance,confidence,
               emotional_intensity,recurrence_count,access_count,is_archived,is_seed,occurred_at,created_at,updated_at)
             VALUES(?1,?2,?3,'diary',?4,'reflection','role','active',1,?5,?6,?7,.5,.8,0,0,0,0,0,?8,
               CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING id",
            params![owner,role,lineage,key,revision,content,history.to_string(),at],|row|row.get(0),
        )?;
        (id, 1, None)
    };
    tx.execute(
        "INSERT INTO memory_revision(revision_id,owner_user_id,role_id,lineage_id,memory_record_id,revision_no,operation,
           validity_status,memory_kind,perspective,content,importance,confidence,emotional_intensity,recorded_at,
           supersedes_revision_id,source_history_ids,source_memory_revision_ids,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,'active','reflection','role',?8,.5,.8,0,?9,?10,?11,?12,
           CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![revision,owner,role,lineage,id,number,if number==1 {"create"} else {"update"},content,at,
            previous,history.to_string(),sources.to_string()],
    )?;
    Ok(json!({"status":"completed","diary_id":id,"date":date}))
}

pub fn consolidation_snapshot(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let lineage = active
        .lineage
        .as_deref()
        .ok_or(T2Error::LocalRoleConflict)?;
    let epoch: i64 = db.query_row(
        "SELECT coalesce((SELECT revision FROM local_role_task_epoch WHERE owner_user_id=?1 AND role_id=?2),0)",
        params![owner,role],|row|row.get(0),
    )?;
    let messages = memory_recall::consolidation_sources(
        db,
        RecallScope {
            owner,
            role_id: role,
            lineage_id: lineage,
        },
        active.chapter,
    )?;
    Ok(
        json!({"chapter":active.chapter,"lineage":lineage,"epoch":epoch,"sources":{"messages":messages}}),
    )
}

fn consolidation_items(content: &str) -> DomainResult<Vec<String>> {
    let raw_items: Vec<String> = match super::parse_model_json(content) {
        Some(value) => serde_json::from_value(value)?,
        None => serde_json::from_str(content)?,
    };
    Ok(raw_items
        .iter()
        .map(|text| text.trim())
        .filter(|text| !text.is_empty())
        .take(6)
        .map(|text| text.chars().take(600).collect())
        .collect())
}

pub fn save_consolidation(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    snapshot: &Value,
    content: &str,
) -> DomainResult<Value> {
    if consolidation_snapshot(tx, owner, role)? != *snapshot {
        return Err(T2Error::LocalRoleConflict);
    }
    let lineage = snapshot["lineage"]
        .as_str()
        .ok_or(T2Error::LocalRoleConflict)?;
    let history: Vec<i64> = snapshot["sources"]["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["id"].as_i64())
        .collect();
    let last = *history.last().ok_or(T2Error::LocalRoleConflict)?;
    let items = consolidation_items(content)?;
    let occurred_at = crate::runtime::clock::BusinessClock::now_utc_for_account(tx, owner)
        .as_millisecond() as f64
        / 1000.;
    let sources = json!(history).to_string();
    for (index, text) in items.iter().enumerate() {
        let revision = uuid::Uuid::new_v4().to_string();
        let id: i64 = tx.query_row(
            "INSERT INTO memory_record(user_id,role_id,lineage_id,memory_type,memory_key,memory_kind,perspective,
               validity_status,current_revision_no,current_revision_id,content,source_history_ids,importance,confidence,
               emotional_intensity,recurrence_count,access_count,is_archived,is_seed,occurred_at,created_at,updated_at)
             VALUES(?1,?2,?3,'short_term',?4,'fact','shared','active',1,?5,?6,?7,.5,.7,0,0,0,0,0,
               ?8,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING id",
            params![owner,role,lineage,format!("native-consolidation:{last}:{index}"),revision,text,sources,occurred_at],|row|row.get(0),
        )?;
        tx.execute(
            "INSERT INTO memory_revision(revision_id,owner_user_id,role_id,lineage_id,memory_record_id,revision_no,operation,
               validity_status,memory_kind,perspective,content,importance,confidence,emotional_intensity,source_history_ids,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,1,'create','active','fact','shared',?6,.5,.7,0,?7,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![revision,owner,role,lineage,id,text,sources],
        )?;
    }
    tx.execute(
        "INSERT INTO memory_pipeline_state(user_id,role_id,lineage_id,last_processed_history_id,last_diary_history_id,
            last_topic_boundary_history_id,last_topic_boundary_should_flush,last_memory_failure_history_id,created_at,updated_at)
         VALUES(?1,?2,?3,?4,0,0,0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
         ON CONFLICT(user_id,role_id,lineage_id) DO UPDATE SET
            last_processed_history_id=excluded.last_processed_history_id,updated_at=CURRENT_TIMESTAMP",
        params![owner,role,lineage,last],
    )?;
    Ok(
        json!({"status":"completed","processed":history.len(),"short_term":items.len(),"long_term":0}),
    )
}

fn clear_memory_tombstones(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    memory_id: i64,
) -> DomainResult<()> {
    let mut query = tx.prepare(
        "SELECT id, source_memory_ids FROM memory_tombstone
         WHERE owner_user_id=?1 AND role_id=?2 AND source_memory_ids IS NOT NULL",
    )?;
    let rows = query
        .query_map(params![owner, role], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(query);
    for (tombstone_id, raw_ids) in rows {
        let Ok(mut ids) = serde_json::from_str::<Vec<i64>>(&raw_ids) else {
            continue;
        };
        let original_len = ids.len();
        ids.retain(|&id| id != memory_id);
        if ids.len() == original_len {
            continue;
        }
        if ids.is_empty() {
            tx.execute(
                "DELETE FROM memory_tombstone WHERE id=?1 AND owner_user_id=?2",
                params![tombstone_id, owner],
            )?;
        } else {
            tx.execute(
                "UPDATE memory_tombstone SET source_memory_ids=?2, updated_at=CURRENT_TIMESTAMP
                 WHERE id=?1 AND owner_user_id=?3",
                params![tombstone_id, json!(ids).to_string(), owner],
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::consolidation_items;
    use serde_json::json;

    #[test]
    fn consolidation_keeps_the_first_six_nonblank_items_and_truncates_long_text() {
        let long_item = "记".repeat(601);
        let raw = json!([
            " \t\n ",
            format!("  {long_item}  "),
            " 第二条 ",
            "",
            "第三条",
            "第四条",
            "第五条",
            " 第六条 ",
            "第七条"
        ]);

        assert_eq!(
            consolidation_items(&raw.to_string()).unwrap(),
            [
                "记".repeat(600),
                "第二条".into(),
                "第三条".into(),
                "第四条".into(),
                "第五条".into(),
                "第六条".into()
            ]
        );
        assert!(consolidation_items(r#"["正常内容", 7]"#).is_err());
    }
}
