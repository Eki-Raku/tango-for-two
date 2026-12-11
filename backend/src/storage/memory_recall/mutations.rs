use super::*;

fn invalidate_source_edges(
    tx: &rusqlite::Transaction<'_>,
    scope: RecallScope<'_>,
    revision: &str,
    reason: &str,
) -> DomainResult<()> {
    let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.;
    tx.execute(
        "UPDATE relationship_belief_revision AS b SET status='invalidated',active_marker=NULL,
            valid_to=?5,updated_at=CURRENT_TIMESTAMP
         WHERE b.owner_user_id=?1 AND b.role_id=?2 AND b.lineage_id=?3
           AND b.authority_scope='lineage' AND b.status='active'
           AND EXISTS(SELECT 1 FROM json_each(b.source_memory_revision_ids_json) AS source WHERE source.value=?4)",
        params![scope.owner,scope.role_id,scope.lineage_id,revision,now],
    )?;
    tx.execute(
        "UPDATE relationship_open_loop AS loop SET status='suppressed',reason_code='source_invalidated',
            resolved_at=?5,invalidated_at=?5,invalidated_reason=?6,updated_at=CURRENT_TIMESTAMP
         WHERE loop.owner_user_id=?1 AND loop.role_id=?2 AND loop.lineage_id=?3
           AND loop.status IN ('open','eligible','acted') AND loop.invalidated_at IS NULL
           AND EXISTS(SELECT 1 FROM continuity_derivation_edge e
                WHERE e.owner_user_id=loop.owner_user_id AND e.role_id=loop.role_id
                  AND e.lineage_id=loop.lineage_id AND e.timeline_id=loop.timeline_id
                  AND e.source_entity_type='memory_revision' AND e.source_entity_id=?4
                  AND e.target_entity_type='relationship_open_loop' AND e.target_entity_id=loop.loop_id
                  AND e.invalidated_at IS NULL)",
        params![scope.owner,scope.role_id,scope.lineage_id,revision,now,reason],
    )?;
    tx.execute(
        "UPDATE continuity_derivation_edge SET invalidated_at=?5,invalidated_reason=?6,
            updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id=?3 AND source_entity_type='memory_revision'
             AND source_entity_id=?4 AND invalidated_at IS NULL",
        params![scope.owner,scope.role_id,scope.lineage_id,revision,now,reason],
    )?;
    Ok(())
}

fn erasure_targets(
    tx: &rusqlite::Transaction<'_>,
    scope: RecallScope<'_>,
    id: i64,
) -> DomainResult<Vec<i64>> {
    let mut statement = tx.prepare(
        "WITH RECURSIVE erased(id) AS (
            SELECT ?1
            UNION
            SELECT child.id FROM erased previous JOIN memory_record child
                ON child.user_id=?2 AND child.role_id=?3 AND child.validity_status!='forgotten'
            WHERE EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(child.source_memory_ids)
                THEN child.source_memory_ids ELSE '[]' END) source WHERE CAST(source.value AS TEXT)=CAST(previous.id AS TEXT))
               OR EXISTS(SELECT 1 FROM memory_revision revision,
                json_each(CASE WHEN json_valid(revision.source_memory_revision_ids)
                    THEN revision.source_memory_revision_ids ELSE '[]' END) source
                WHERE revision.memory_record_id=child.id AND source.value IN (
                    SELECT revision_id FROM memory_revision WHERE memory_record_id=previous.id))
         ) SELECT id FROM erased ORDER BY id",
    )?;
    let ids = statement
        .query_map(params![id, scope.owner, scope.role_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

fn erase_memory_bodies(
    tx: &rusqlite::Transaction<'_>,
    scope: RecallScope<'_>,
    targets: &str,
) -> DomainResult<()> {
    let mut statement = tx.prepare(
        "SELECT revision_id,lineage_id FROM memory_revision WHERE owner_user_id=?1 AND role_id=?2
            AND memory_record_id IN (SELECT value FROM json_each(?3))",
    )?;
    let revisions = statement
        .query_map(params![scope.owner, scope.role_id, targets], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (revision, lineage) in &revisions {
        if let Some(lineage_id) = lineage {
            invalidate_source_edges(
                tx,
                RecallScope {
                    lineage_id,
                    ..scope
                },
                revision,
                "user_forgotten",
            )?;
        }
    }
    for sql in [
        "UPDATE memory_record SET validity_status='forgotten',content='',title=NULL,summary=NULL,topics=NULL,tags=NULL,
             memory_key='forgotten:'||id,metadata_json=NULL,source_history_ids=NULL,source_memory_ids=NULL,updated_at=CURRENT_TIMESTAMP
         WHERE user_id=?1 AND role_id=?2 AND id IN (SELECT value FROM json_each(?3))",
        "UPDATE memory_revision SET validity_status='forgotten',content='',title=NULL,summary=NULL,topics=NULL,tags=NULL,
             source_history_ids=NULL,source_memory_revision_ids=NULL,source_relationship_event_ids=NULL,
             relationship_impact_json=NULL,generation_provenance_json=NULL,updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND role_id=?2 AND memory_record_id IN (SELECT value FROM json_each(?3))",
        "DELETE FROM t2_memory_vector WHERE owner_user_id=?1 AND role_id=?2 AND memory_record_id IN (SELECT value FROM json_each(?3))",
        "UPDATE memory_provenance_audit SET audit_json=NULL,source_history_ids=NULL,updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND role_id=?2 AND memory_id IN (SELECT value FROM json_each(?3))",
        "UPDATE role_life_node SET title='已遗忘的经历',detail=NULL,result_summary=NULL,result_detail=NULL,
             next_node_title=NULL,next_node_detail=NULL,diagnostic_json=NULL,invalidated_at=unixepoch('now','subsec'),
             invalidated_reason='user_forgotten',updated_at=CURRENT_TIMESTAMP
         WHERE user_id=?1 AND role_id=?2 AND memory_id IN (SELECT value FROM json_each(?3))",
    ] {
        tx.execute(sql,params![scope.owner,scope.role_id,targets])?;
    }
    Ok(())
}

/// Forget the selected record, including inactive history and source-linked copies.
pub fn forget_memory(
    tx: &rusqlite::Transaction<'_>,
    scope: RecallScope<'_>,
    id: i64,
) -> DomainResult<Value> {
    use crate::T2Error;
    let Some(eligibility) = Eligibility::read(tx, scope, true)? else {
        return Err(T2Error::LocalRoleConflict);
    };
    let result =
        json!({"forgotten":true,"id":id,"role_id":scope.role_id,"suppression_scope":"role"});
    if eligibility.tombstones.memory_ids.contains(&id) {
        return Ok(result);
    }
    let record = load_record(tx, scope, id, true)?.ok_or(T2Error::LocalRoleConflict)?;
    let targets = json!(erasure_targets(tx, scope, id)?).to_string();
    let (full, slots) = suppression_tokens(&canonical_text(&record), scope);
    let identity = match slots {
        Some([subject, polarity, predicate, object]) => json!({"kind":"source_free_semantic_v2",
            "full_hash":full,"subject_hash":subject,"polarity_hash":polarity,
            "predicate_hash":predicate,"object_hash":object}),
        None => json!({"full_hash":full}),
    };
    tx.execute(
        "INSERT INTO memory_tombstone(owner_user_id,role_id,lineage_id,timeline_scope,lineage_scope,
           source_history_ids,source_memory_ids,semantic_fingerprint,suppression_identities,
           suppression_generation,reason_code,user_confirmed,created_at,updated_at)
         VALUES(?1,?2,?3,'role','role',?4,?5,?6,?7,
           (SELECT coalesce(max(suppression_generation),0)+1 FROM memory_tombstone WHERE owner_user_id=?1 AND role_id=?2),
           'user_forgotten',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
         ON CONFLICT(owner_user_id,role_id,lineage_id,semantic_fingerprint) DO UPDATE SET
           source_memory_ids=(SELECT json_group_array(value) FROM (
                SELECT value FROM json_each(memory_tombstone.source_memory_ids)
                UNION SELECT value FROM json_each(excluded.source_memory_ids))),
           source_history_ids=(SELECT json_group_array(value) FROM (
                SELECT value FROM json_each(memory_tombstone.source_history_ids)
                UNION SELECT value FROM json_each(excluded.source_history_ids))),
           suppression_generation=excluded.suppression_generation,
           updated_at=CURRENT_TIMESTAMP",
        params![scope.owner,scope.role_id,scope.lineage_id,json!(record.history_ids).to_string(),
            targets,full,json!([identity]).to_string()],
    )?;
    erase_memory_bodies(tx, scope, &targets)?;
    tx.execute(
        "INSERT INTO memory_provenance_audit(owner_user_id,role_id,lineage_id,memory_id,action,reason_code,user_confirmed,
            created_at,updated_at) VALUES(?1,?2,?3,?4,'forget','user_forgotten',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![scope.owner,scope.role_id,scope.lineage_id,id],
    )?;
    Ok(result)
}

pub fn set_memory_control(
    tx: &rusqlite::Transaction<'_>,
    scope: RecallScope<'_>,
    id: i64,
    request: &Value,
) -> DomainResult<Value> {
    use crate::T2Error;
    let eligibility = Eligibility::new(tx, scope)?.ok_or(T2Error::LocalRoleConflict)?;
    let action = request["action"].as_str().unwrap_or_default();
    let field = match action {
        "mark_important" => "user_marked_important",
        "mark_incorrect" => "user_marked_incorrect",
        "prohibit_proactive" => "proactive_source_forbidden",
        "hide_from_continuity" => "continuity_hidden",
        _ => return Err(T2Error::Validation("invalid memory control".into())),
    };
    let enabled = match request.get("enabled") {
        None => true,
        Some(value) => value
            .as_bool()
            .ok_or_else(|| T2Error::Validation("invalid memory control".into()))?,
    };
    let (previous, importance, raw_metadata) = tx
        .query_row(
            "SELECT current_revision_id,importance,metadata_json FROM memory_record
         WHERE id=?1 AND user_id=?2 AND role_id=?3 AND lineage_id=?4 AND is_archived=0
           AND validity_status!='forgotten'",
            params![id, scope.owner, scope.role_id, scope.lineage_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, f64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?
        .ok_or(T2Error::LocalRoleConflict)?;
    let mut metadata = json_value(raw_metadata, json!({}))
        .and_then(|value| value.as_object().cloned())
        .ok_or(T2Error::LocalRoleConflict)?;
    if metadata.get("forgotten_by_user").and_then(Value::as_bool) == Some(true)
        || eligibility.tombstones.memory_ids.contains(&id)
    {
        return Err(T2Error::LocalRoleConflict);
    }
    let mut importance = importance;
    let changed = metadata
        .get(field)
        .and_then(Value::as_bool)
        .unwrap_or_default()
        != enabled;
    if changed && action == "mark_important" {
        if enabled {
            metadata.insert("user_marked_important_previous".into(), json!(importance));
            importance = 1.;
        } else if let Some(previous) = metadata
            .remove("user_marked_important_previous")
            .and_then(|value| value.as_f64())
        {
            importance = previous.clamp(0., 1.);
        }
    }
    if changed {
        metadata.insert(field.into(), json!(enabled));
        tx.execute(
            "UPDATE memory_record SET importance=?2,metadata_json=?3,updated_at=CURRENT_TIMESTAMP
             WHERE id=?1 AND user_id=?4 AND role_id=?5 AND lineage_id=?6",
            params![
                id,
                importance,
                Value::Object(metadata).to_string(),
                scope.owner,
                scope.role_id,
                scope.lineage_id
            ],
        )?;
        if enabled && action != "mark_important" {
            invalidate_source_edges(tx, scope, &previous, field)?;
        }
        tx.execute(
            "INSERT INTO memory_provenance_audit(owner_user_id,role_id,lineage_id,memory_id,action,reason_code,user_confirmed,
                audit_json,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,1,?7,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![scope.owner,scope.role_id,scope.lineage_id,id,action,field,
                json!({"after":{"controls":{(field):enabled}}}).to_string()],
        )?;
    }
    Ok(tx.query_row(
        "SELECT current_revision_id,memory_type,memory_key,title,summary,content,importance,metadata_json
          FROM memory_record WHERE id=?1 AND user_id=?2 AND role_id=?3 AND lineage_id=?4",
        params![id,scope.owner,scope.role_id,scope.lineage_id],
        |row| Ok(json!({"id":id,"role_id":scope.role_id,"lineage_id":scope.lineage_id,
            "current_revision_id":row.get::<_,String>(0)?,"memory_type":row.get::<_,String>(1)?,
            "memory_key":row.get::<_,String>(2)?,"title":row.get::<_,Option<String>>(3)?,
            "summary":row.get::<_,Option<String>>(4)?,"content":row.get::<_,String>(5)?,
            "importance":row.get::<_,f64>(6)?,"metadata":json_value(row.get(7)?,json!({}))})),
    )?)
}

pub fn correct_memory(
    tx: &rusqlite::Transaction<'_>,
    scope: RecallScope<'_>,
    id: i64,
    request: &Value,
) -> DomainResult<Value> {
    use crate::T2Error;
    let eligible = Eligibility::new(tx, scope)?.ok_or(T2Error::LocalRoleConflict)?;
    let old = eligible.record(id)?.ok_or(T2Error::LocalRoleConflict)?;
    if request["expected_revision_id"].as_str() != Some(old.fact.revision_id.as_str()) {
        return Err(T2Error::LocalRoleConflict);
    }
    let field = |key: &str, maximum: usize| -> DomainResult<Option<&str>> {
        request
            .get(key)
            .map(|value| {
                value
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty() && text.chars().count() <= maximum)
                    .ok_or_else(|| T2Error::Validation("invalid memory correction".into()))
            })
            .transpose()
    };
    let content = field("content", 8000)?.unwrap_or(&old.fact.text);
    let title = field("title", 160)?.or(old.title.as_deref());
    let summary = field("summary", 800)?.or(old.summary.as_deref());
    let (stored_tags, stored_importance): (Option<String>, f64) = tx.query_row(
        "SELECT tags,importance FROM memory_record WHERE id=?1 AND user_id=?2 AND role_id=?3 AND lineage_id=?4",
        params![id,scope.owner,scope.role_id,scope.lineage_id], |row| Ok((row.get(0)?,row.get(1)?)),
    )?;
    let tags = match request.get("tags") {
        None => json_value(stored_tags, json!([])).unwrap_or_else(|| json!([])),
        Some(value) => {
            let items = value
                .as_array()
                .filter(|items| items.len() <= 64)
                .ok_or_else(|| T2Error::Validation("invalid memory tags".into()))?;
            let tags = items
                .iter()
                .map(|item| {
                    item.as_str()
                        .map(str::trim)
                        .filter(|text| !text.is_empty() && text.chars().count() <= 80)
                        .ok_or_else(|| T2Error::Validation("invalid memory tag".into()))
                })
                .collect::<DomainResult<Vec<_>>>()?;
            json!(tags)
        }
    };
    let importance = match request.get("importance") {
        None => stored_importance,
        Some(value) => value
            .as_f64()
            .filter(|value| (0.0..=1.0).contains(value))
            .ok_or_else(|| T2Error::Validation("invalid memory importance".into()))?,
    };
    let tags_json = tags.to_string();
    let factual_edit = content != old.fact.text.trim();
    let mut metadata = old.metadata.clone();
    let revision = if factual_edit {
        metadata["user_confirmed_fact"] = json!(true);
        let revision = uuid::Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO memory_revision(revision_id,owner_user_id,role_id,lineage_id,memory_record_id,revision_no,
             operation,validity_status,memory_kind,perspective,title,summary,content,topics,tags,importance,confidence,
             emotional_intensity,occurred_at,recorded_at,supersedes_revision_id,source_history_ids,source_memory_revision_ids,
             created_at,updated_at)
             SELECT ?1,owner_user_id,role_id,lineage_id,memory_record_id,revision_no+1,'user_correct','active',
             memory_kind,perspective,?2,?3,?4,topics,?7,?8,confidence,emotional_intensity,occurred_at,
             unixepoch('now','subsec'),revision_id,source_history_ids,source_memory_revision_ids,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
             FROM memory_revision WHERE revision_id=?5 AND owner_user_id=?6",
            params![revision,title,summary,content,old.fact.revision_id,scope.owner,tags_json,importance],
        )?;
        tx.execute(
            "UPDATE memory_record SET current_revision_id=?2,current_revision_no=current_revision_no+1,
              title=?3,summary=?4,content=?5,metadata_json=?6,tags=?10,importance=?11,updated_at=CURRENT_TIMESTAMP
             WHERE id=?1 AND user_id=?7 AND role_id=?8 AND lineage_id=?9",
            params![
                id,
                revision,
                title,
                summary,
                content,
                metadata.to_string(),
                scope.owner,
                scope.role_id,
                scope.lineage_id,
                tags_json,
                importance
            ],
        )?;
        tx.execute(
            "DELETE FROM t2_memory_vector WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id=?3 AND memory_record_id=?4",
            params![scope.owner,scope.role_id,scope.lineage_id,id],
        )?;
        invalidate_source_edges(tx, scope, &old.fact.revision_id, "user_correction")?;
        tx.execute(
            "INSERT INTO memory_provenance_audit(owner_user_id,role_id,lineage_id,memory_id,action,reason_code,user_confirmed,
             created_at,updated_at) VALUES(?1,?2,?3,?4,'user_correct','user_correction',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![scope.owner,scope.role_id,scope.lineage_id,id],
        )?;
        revision
    } else {
        tx.execute(
            "UPDATE memory_record SET title=?2,summary=?3,tags=?4,importance=?5,updated_at=CURRENT_TIMESTAMP
             WHERE id=?1 AND user_id=?6 AND role_id=?7 AND lineage_id=?8",
            params![
                id,
                title,
                summary,
                tags_json,
                importance,
                scope.owner,
                scope.role_id,
                scope.lineage_id
            ],
        )?;
        old.fact.revision_id
    };
    Ok(
        json!({"id":id,"role_id":scope.role_id,"lineage_id":scope.lineage_id,"current_revision_id":revision,
        "memory_type":old.memory_type,"memory_key":old.key,"title":title,"summary":summary,"content":content,"tags":tags,"importance":importance,
        "source_history_ids":old.history_ids,"source_memory_ids":old.memory_ids,"metadata":metadata,
        "presentation":{"view":"current","reason":"current","correction_authority_active":metadata["user_confirmed_fact"] == true}}),
    )
}
