use super::*;

pub(crate) fn is_current_source(
    conn: &Connection,
    scope: RecallScope<'_>,
    id: i64,
    revision: &str,
) -> DomainResult<bool> {
    let Some(eligibility) = Eligibility::read(conn, scope, true)? else {
        return Ok(false);
    };
    Ok(eligibility
        .record(id)?
        .is_some_and(|record| record.fact.revision_id == revision))
}

/// A diary can use committed conversation and life facts from its current chapter.
pub fn diary_sources(
    conn: &Connection,
    scope: RecallScope<'_>,
    chapter: i64,
    date: jiff::civil::Date,
    zone: jiff::tz::TimeZone,
) -> DomainResult<Value> {
    let Some(eligibility) = Eligibility::new(conn, scope)? else {
        return Err(crate::T2Error::LocalRoleConflict);
    };
    if eligibility.chapters.first().map(|entry| entry.0) != Some(chapter) {
        return Err(crate::T2Error::LocalRoleConflict);
    }
    let conflict = crate::T2Error::LocalRoleConflict;
    let mut args = vec![scope.owner.to_owned().into(), scope.role_id.into(), chapter.into()];
    let dates = crate::storage::local_dates::date_filter(
        &zone, Some(date), Some(date.tomorrow().map_err(|_| conflict)?),
        "coalesce(player.timestamp,h.timestamp)", &mut args,
    )
    .ok_or(crate::T2Error::LocalRoleConflict)?;
    let mut query = conn.prepare(&format!(
        concat!("SELECT h.id,h.role,h.message,", include_str!("history_source.sql"), " FROM chat_history h
         LEFT JOIN local_chat_part part ON part.history_id=h.id AND h.role='assistant'
         LEFT JOIN local_chat_job job ON job.id=part.job_id AND job.owner_user_id=h.user_id
           AND job.role_id=h.role_id AND job.chapter_id=h.chapter_id
         LEFT JOIN chat_history player ON player.id=job.user_message_id AND player.user_id=h.user_id
           AND player.role_id=h.role_id AND player.chapter_id=h.chapter_id
         WHERE h.user_id=?1 AND h.role_id=?2 AND h.chapter_id=?3
           AND h.role IN ('user','assistant') AND h.memory_eligible=1{}
         ORDER BY h.id DESC LIMIT 120"), dates,
    ))?;
    // The diary window is the newest 120 messages before applying source visibility.
    let mut messages = eligibility.visible_messages(
        &mut query,
        rusqlite::params_from_iter(args.iter()),
        120,
    )?;
    messages.reverse();
    let mut nodes = conn.prepare(
        "SELECT n.memory_id FROM role_life_node n
         WHERE n.user_id=?1 AND n.role_id=?2 AND n.timeline_id=?3 AND n.lineage_id=?4
           AND n.status='committed' AND n.invalidated_at IS NULL AND n.processed_local_date=?5
           AND n.memory_id IS NOT NULL ORDER BY n.id DESC LIMIT 24",
    )?;
    let ids = nodes.query_map(
        params![
            scope.owner,
            scope.role_id,
            chapter,
            scope.lineage_id,
            date.to_string()
        ],
        |row| row.get(0),
    )?;
    let mut life = Vec::new();
    for id in ids {
        if let Some(source) = eligibility.record(id?)? {
            life.push(json!({"id":source.fact.id,"revision_id":source.fact.revision_id,"text":source.fact.text}));
        }
    }
    Ok(json!({"messages":messages,"life":life}))
}

/// Render frozen source references under the current account, role and lineage.
pub fn source_memory_page(
    conn: &Connection,
    scope: RecallScope<'_>,
    parent: i64,
    request: &Value,
) -> DomainResult<Value> {
    use crate::T2Error;
    let Some(eligibility) = Eligibility::new(conn, scope)? else {
        return Err(T2Error::LocalRoleConflict);
    };
    let Some(record) = load(conn, scope, parent)? else {
        return Err(T2Error::LocalRoleConflict);
    };
    if request["revision_id"].as_str() != Some(record.fact.revision_id.as_str())
        || eligibility.tombstones.matches(&record, scope)
    {
        return Err(T2Error::LocalRoleConflict);
    }
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for (index, reference) in record.revision_ids.iter().enumerate() {
        let unavailable =
            |reason| json!({"source_index":index+1,"status":"unavailable","reason":reason});
        let frozen = conn.query_row(
            "SELECT memory_record_id,coalesce(title,''),content,occurred_at
             FROM memory_revision WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id=?3 AND revision_id=?4",
            params![scope.owner,scope.role_id,scope.lineage_id,reference],
            |row|Ok((row.get::<_,i64>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,Option<f64>>(3)?)),
        ).optional()?;
        let item = match frozen {
            Some((id, title, text, at)) if id != parent && seen.insert(id) => {
                match eligibility.record(id)? {
                    Some(current) if current.fact.revision_id == *reference => {
                        let mut excerpt: String = text.chars().take(240).collect();
                        if text.chars().count() > 240 {
                            excerpt.push('…');
                        }
                        json!({"source_index":index+1,"status":"available","reason":null,"id":id,
                        "revision_id":reference,"memory_type":current.memory_type,"title":title,
                        "excerpt":excerpt,"content":text,"occurred_at":at})
                    }
                    Some(_) => unavailable("source_changed"),
                    None => unavailable("source_ineligible"),
                }
            }
            _ => unavailable("missing_source"),
        };
        items.push(item);
    }
    let snapshot = digest(
        &json!([
            scope.owner,
            scope.role_id,
            scope.lineage_id,
            eligibility.chapters,
            parent,
            record.fact.revision_id,
            items
        ])
        .to_string(),
    );
    let offset = request["after_index"].as_u64().unwrap_or_default() as usize;
    let expected = request["snapshot"].as_str();
    if expected.is_some_and(|value| value != snapshot)
        || (offset > 0 && expected.is_none())
        || offset > items.len()
    {
        return Err(T2Error::LocalRoleConflict);
    }
    let size = request["limit"].as_u64().unwrap_or(10).clamp(1, 50) as usize;
    let end = (offset + size).min(items.len());
    let has_more = end < items.len();
    let empty = if !items.is_empty() {
        None
    } else if record.memory_ids.is_empty() {
        Some("no_declared_sources")
    } else {
        Some("unverifiable_source_snapshot")
    };
    Ok(
        json!({"items":&items[offset..end],"snapshot":snapshot,"has_more":has_more,
        "next_after_index":has_more.then_some(end),"empty_reason":empty}),
    )
}

/// Materialize only declared messages that still belong to the visible conversation.
pub fn source_message_page(
    conn: &Connection,
    scope: RecallScope<'_>,
    parent: i64,
    request: &Value,
) -> DomainResult<Value> {
    use crate::T2Error::LocalRoleConflict;
    let eligibility = Eligibility::read(conn, scope, true)?.ok_or(LocalRoleConflict)?;
    let record = eligibility.record(parent)?.ok_or(LocalRoleConflict)?;
    if request["revision_id"].as_str() != Some(record.fact.revision_id.as_str()) {
        return Err(LocalRoleConflict);
    }
    let after = request["after_id"]
        .as_i64()
        .filter(|value| *value >= 0)
        .ok_or(LocalRoleConflict)?;
    let limit = request["limit"].as_u64().unwrap_or(10).clamp(1, 50) as usize;
    let role_name: String = conn.query_row(
        "SELECT role_name FROM role_character WHERE owner_user_id=?1 AND role_id=?2",
        params![scope.owner, scope.role_id],
        |row| row.get(0),
    )?;
    let mut source_ids = record.history_ids;
    source_ids.sort_unstable();
    source_ids.dedup();
    let mut items = Vec::new();
    let mut message = conn.prepare(
        "SELECT role,message,timestamp FROM chat_history WHERE id=?1 AND user_id=?2 AND role_id=?3
            AND role IN ('user','assistant')",
    )?;
    for id in &source_ids {
        if eligibility.tombstones.history_ids.contains(id) {
            continue;
        }
        let Some((speaker, content, timestamp)) = message
            .query_row(params![id, scope.owner, scope.role_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<f64>>(2)?,
                ))
            })
            .optional()?
        else {
            continue;
        };
        if content.trim().is_empty()
            || (!eligibility.romantic_allowed && asserts_romantic_relationship(&content))
        {
            continue;
        }
        let timestamp = timestamp.filter(|time| *time > 0. && *time <= 253402300799.);
        let excerpt = if content.chars().count() > 240 {
            content
                .chars()
                .take(240)
                .chain(std::iter::once('…'))
                .collect()
        } else {
            content.clone()
        };
        items.push(
            json!({"id":id,"speaker":if speaker=="user" {"你"} else {&role_name},
            "role":speaker,"timestamp":timestamp,"excerpt":excerpt,"content":content}),
        );
    }
    let snapshot = digest(
        &json!([
            scope.owner,
            scope.role_id,
            scope.lineage_id,
            eligibility.chapters,
            parent,
            record.fact.revision_id,
            source_ids,
            items
        ])
        .to_string(),
    );
    let expected = request["snapshot"].as_str();
    if expected.is_some_and(|value| value != snapshot) || (after > 0 && expected.is_none()) {
        return Err(LocalRoleConflict);
    }
    let mut page: Vec<_> = items
        .into_iter()
        .filter(|item| item["id"].as_i64().is_some_and(|id| id > after))
        .take(limit + 1)
        .collect();
    let has_more = page.len() > limit;
    page.truncate(limit);
    let next = if has_more {
        page.last().and_then(|item| item["id"].as_i64())
    } else {
        None
    };
    let empty = page.is_empty().then_some(if source_ids.is_empty() {
        "no_declared_sources"
    } else {
        "unavailable_sources"
    });
    Ok(
        json!({"items":page,"snapshot":snapshot,"has_more":has_more,"next_after_id":next,"empty_reason":empty}),
    )
}
