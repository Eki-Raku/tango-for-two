use super::*;

pub fn memory_history(
    conn: &Connection,
    scope: RecallScope<'_>,
    request: &Value,
) -> DomainResult<Value> {
    let offset = request["offset"]
        .as_u64()
        .ok_or(crate::T2Error::LocalRoleConflict)?;
    let limit = request["limit"]
        .as_u64()
        .filter(|limit| (1..=100).contains(limit))
        .ok_or(crate::T2Error::LocalRoleConflict)?;
    let (items, current_count, history_count) = memory_panel_history(conn, scope, offset, limit)?;
    Ok(
        json!({"items":items,"view":"history","offset":offset,"limit":limit,
        "current_count":current_count,"history_count":history_count,
        "has_more":offset.saturating_add(items.len() as u64)<history_count,
        "as_of":jiff::Timestamp::now().as_millisecond() as f64/1000.}),
    )
}

fn memory_panel_history(
    conn: &Connection,
    scope: RecallScope<'_>,
    offset: u64,
    limit: u64,
) -> DomainResult<(Vec<Value>, u64, u64)> {
    let eligibility =
        Eligibility::read(conn, scope, true)?.ok_or(crate::T2Error::LocalRoleConflict)?;
    let mut query = conn.prepare(
        "SELECT id,memory_type,memory_key,current_revision_id,title,summary,content,
                metadata_json,validity_status,is_archived,valid_from,expires_at,created_at,updated_at
         FROM memory_record WHERE user_id=?1 AND role_id=?2 AND lineage_id=?3
           AND memory_type IN ('short_term','long_term') ORDER BY updated_at DESC,id DESC",
    )?;
    let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.;
    let mut rows = query.query(scoped_query(scope))?;
    let (mut current, mut history) = (0, 0);
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let id = row.get(0)?;
        let metadata = json_value(row.get(7)?, json!({})).unwrap_or(Value::Null);
        let validity: String = row.get(8)?;
        let archived: bool = row.get(9)?;
        let valid_from: Option<f64> = row.get(10)?;
        let expires_at: Option<f64> = row.get(11)?;
        let reason = match evaluate_presentation_reason(
            conn,
            scope,
            &eligibility,
            id,
            &metadata,
            &validity,
            archived,
            valid_from,
            expires_at,
            now,
        )? {
            Some(reason) => reason,
            None => {
                current += 1;
                continue;
            }
        };
        if history >= offset && history - offset < limit {
            let content: String = row.get(6)?;
            let title: Option<String> = row.get(4)?;
            let summary: Option<String> = row.get(5)?;
            let restricted = matches!(
                reason,
                "user_forgotten" | "forgotten_source" | "source_ineligible"
            ) || (!eligibility.romantic_allowed
                && [
                    title.as_deref().unwrap_or_default(),
                    summary.as_deref().unwrap_or_default(),
                    &content,
                ]
                .into_iter()
                .any(asserts_romantic_relationship));
            items.push(json!({"id":id,"role_id":scope.role_id,"lineage_id":scope.lineage_id,
                "memory_type":row.get::<_,String>(1)?,"memory_key":row.get::<_,String>(2)?,
                "current_revision_id":row.get::<_,Option<String>>(3)?,
                "title":if restricted {None} else {title},
                "summary":if restricted {None} else {summary},
                "content":if restricted {""} else {&content},"is_archived":archived,"expires_at":expires_at,
                "created_at":row.get::<_,String>(12)?,"updated_at":row.get::<_,String>(13)?,
                "presentation":{"view":"history","reason":reason,"correction_authority_active":false}}));
        }
        history += 1;
    }
    Ok((items, current, history))
}

pub fn memory_dashboard(conn: &Connection, scope: RecallScope<'_>) -> DomainResult<Value> {
    let eligibility = Eligibility::new(conn, scope)?.ok_or(crate::T2Error::LocalRoleConflict)?;
    let mut query = conn.prepare(
        "SELECT id,importance,tags FROM memory_record WHERE user_id=?1 AND role_id=?2 AND lineage_id=?3
         AND validity_status='active' AND is_archived=0 ORDER BY id DESC",
    )?;
    let ids = query.query_map(scoped_query(scope), |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, f64>(1)?,
            row.get::<_, Option<String>>(2)?,
        ))
    })?;
    let mut result = [Vec::new(), Vec::new(), Vec::new()];
    let mut totals = [0, 0, 0];
    for id in ids {
        let (id, importance, tags) = id?;
        let Some(record) = eligibility.record(id)? else {
            continue;
        };
        let index = match record.memory_type.as_str() {
            "short_term" => 0,
            "long_term" => 1,
            "diary" => 2,
            _ => continue,
        };
        totals[index] += 1;
        if result[index].len() >= 120 {
            continue;
        }
        result[index].push(json!({"id":record.fact.id,"role_id":scope.role_id,"lineage_id":scope.lineage_id,
            "current_revision_id":record.fact.revision_id,"memory_type":record.memory_type,"memory_key":record.key,
            "title":record.title,"summary":record.summary,"content":record.fact.text,"importance":importance,"tags":json_value(tags,json!([])),
            "source_history_ids":record.history_ids,"source_memory_ids":record.memory_ids,
            "metadata":record.metadata,"presentation":{"view":"current","reason":"current",
                "correction_authority_active":record.fact.is_correction}}));
    }
    let (_, current_count, history_count) = memory_panel_history(conn, scope, 0, 0)?;
    let [short_term, long_term, diary] = result;
    Ok(
        json!({"short_term":short_term,"long_term":long_term,"diary":diary,"persona":{},"relationship_state":{},
        "memory_view":{"current_count":current_count,"history_count":history_count,
            "has_more":current_count > (short_term.len()+long_term.len()) as u64,
            "as_of":jiff::Timestamp::now().as_millisecond() as f64/1000.},
        "stats":{"short_term_count":totals[0],"long_term_count":totals[1],"diary_count":totals[2]}}),
    )
}

pub fn memory_provenance(
    conn: &Connection,
    scope: RecallScope<'_>,
    id: i64,
) -> DomainResult<Value> {
    let record = load(conn, scope, id)?.ok_or(crate::T2Error::LocalRoleConflict)?;
    let mut query = conn.prepare(
        "SELECT action,created_at FROM memory_provenance_audit
         WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id=?3 AND memory_id=?4 ORDER BY id DESC LIMIT 20",
    )?;
    let audits = query
        .query_map(
            params![scope.owner, scope.role_id, scope.lineage_id, id],
            |row| Ok(json!({"label":row.get::<_,String>(0)?,"created_at":row.get::<_,String>(1)?})),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let references = |count, kind, label| {
        (0..count)
            .map(|_| json!({"kind":kind,"label":label}))
            .collect::<Vec<Value>>()
    };
    Ok(json!({"source_summary":{
        "conversation_sources":references(record.history_ids.len(),"conversation","原始对话"),
        "memory_sources":references(record.revision_ids.len().max(record.memory_ids.len()),"memory","来源记忆")
    },"audits":audits}))
}

pub fn consolidation_sources(
    conn: &Connection,
    scope: RecallScope<'_>,
    chapter: i64,
) -> DomainResult<Value> {
    let eligible = Eligibility::new(conn, scope)?.ok_or(crate::T2Error::LocalRoleConflict)?;
    if eligible.chapters.first().map(|entry| entry.0) != Some(chapter) {
        return Err(crate::T2Error::LocalRoleConflict);
    }
    let cursor: i64 = conn.query_row(
        "SELECT coalesce((SELECT last_processed_history_id FROM memory_pipeline_state
         WHERE user_id=?1 AND role_id=?2 AND lineage_id=?3),0)",
        scoped_query(scope),
        |row| row.get(0),
    )?;
    let mut query = conn.prepare(concat!(
        "SELECT h.id,h.role,h.message,",
        include_str!("history_source.sql"),
        " FROM chat_history h WHERE h.user_id=?1 AND h.role_id=?2 AND h.chapter_id=?3
          AND h.id>?4 AND h.memory_eligible=1 AND h.role IN ('user','assistant') ORDER BY h.id"
    ))?;
    let sources = eligible.visible_messages(
        &mut query,
        params![scope.owner, scope.role_id, chapter, cursor],
        12,
    )?;
    Ok(json!(sources))
}

fn evaluate_presentation_reason(
    conn: &Connection,
    scope: RecallScope<'_>,
    eligibility: &Eligibility<'_>,
    id: i64,
    metadata: &Value,
    validity: &str,
    archived: bool,
    valid_from: Option<f64>,
    expires_at: Option<f64>,
    now: f64,
) -> DomainResult<Option<&'static str>> {
    let reason = if metadata["forgotten_by_user"] == true || validity == "forgotten" {
        "user_forgotten"
    } else if metadata
        .get("superseded_by_correction")
        .is_some_and(|value| !value.is_null() && value != false)
    {
        "source_corrected"
    } else if metadata["user_marked_incorrect"] == true {
        "user_marked_incorrect"
    } else if metadata["continuity_hidden"] == true {
        "continuity_hidden"
    } else if validity != "active" {
        "validity_inactive"
    } else if archived {
        "archived"
    } else if valid_from.is_some_and(|time| !time.is_finite())
        || expires_at.is_some_and(|time| !time.is_finite())
    {
        "invalid_time"
    } else if valid_from.is_some_and(|time| time > now) {
        "not_yet_effective"
    } else if expires_at.is_some_and(|time| time < now) {
        "ttl_expired"
    } else if load(conn, scope, id)?
        .is_some_and(|record| eligibility.tombstones.matches(&record, scope))
    {
        "forgotten_source"
    } else if eligibility.record(id)?.is_none() {
        "source_ineligible"
    } else {
        return Ok(None);
    };
    Ok(Some(reason))
}

pub(crate) fn trace_memory_state(
    conn: &Connection,
    owner: &str,
    role_id: i64,
    task_lineage: Option<&str>,
    active_lineage: Option<&str>,
    memory_id: i64,
    now: f64,
) -> DomainResult<(
    String,
    String,
    Option<Value>,
    Option<String>,
    Option<String>,
)> {
    let row = conn
        .query_row(
            "SELECT memory_type, memory_key, current_revision_id, metadata_json, validity_status, is_archived, valid_from, expires_at
             FROM memory_record
             WHERE user_id=?1 AND role_id=?2 AND lineage_id IS ?3 AND id=?4",
            params![owner, role_id, task_lineage, memory_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, bool>(5)?,
                    r.get::<_, Option<f64>>(6)?,
                    r.get::<_, Option<f64>>(7)?,
                ))
            },
        )
        .optional()?;
    let Some((
        memory_type,
        memory_key,
        current_revision_id,
        metadata_raw,
        validity,
        archived,
        valid_from,
        expires_at,
    )) = row
    else {
        return Ok((
            "unavailable".into(),
            "record_not_retained".into(),
            None,
            None,
            None,
        ));
    };
    if task_lineage != active_lineage || task_lineage.is_none() {
        return Ok((
            "unavailable".into(),
            "lineage_not_current".into(),
            None,
            Some(memory_type),
            current_revision_id,
        ));
    }
    let lineage = task_lineage.unwrap_or_default();
    let scope = RecallScope {
        owner,
        role_id,
        lineage_id: lineage,
    };
    let Some(eligibility) = Eligibility::read(conn, scope, true)? else {
        return Ok((
            "unavailable".into(),
            "lineage_not_current".into(),
            None,
            Some(memory_type),
            current_revision_id,
        ));
    };
    let metadata = json_value(metadata_raw, json!({})).unwrap_or(Value::Null);
    let reason_opt = evaluate_presentation_reason(
        conn,
        scope,
        &eligibility,
        memory_id,
        &metadata,
        &validity,
        archived,
        valid_from,
        expires_at,
        now,
    )?;
    let (view, mut state, reason) = match reason_opt {
        None => ("current", "current".to_owned(), "current".to_owned()),
        Some(r) => ("history", "history".to_owned(), r.to_owned()),
    };
    if reason == "user_forgotten" {
        state = "deleted".to_owned();
    }
    let locator = if state != "unavailable"
        && matches!(memory_type.as_str(), "short_term" | "long_term" | "diary")
    {
        let diary_date = if memory_type == "diary" {
            memory_key
                .strip_prefix("diary-")
                .filter(|d| !d.is_empty())
                .map(str::to_owned)
        } else {
            None
        };
        let path = if memory_type == "diary" {
            "/diary"
        } else {
            "/memory"
        };
        let mut destination = format!("{path}?role_id={role_id}&memory_id={memory_id}&view={view}");
        if let Some(ref date) = diary_date {
            destination.push_str(&format!("&date={date}"));
        }
        Some(json!({
            "memory_id": memory_id,
            "role_id": role_id,
            "lineage_id": lineage,
            "revision_id": current_revision_id,
            "view": view,
            "memory_type": memory_type,
            "diary_date": diary_date,
            "destination": destination,
        }))
    } else {
        None
    };
    Ok((
        state,
        reason,
        locator,
        Some(memory_type),
        current_revision_id,
    ))
}
