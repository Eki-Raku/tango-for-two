use super::*;

pub(super) fn interest_enabled(
    db: &Connection,
    owner: &str,
    role: i64,
    lineage: &str,
) -> DomainResult<bool> {
    Ok(interest_preference(db, owner, role, lineage)?["enabled"] == true)
}

pub(super) fn interest_preference(
    db: &Connection,
    owner: &str,
    role: i64,
    lineage: &str,
) -> DomainResult<Value> {
    let value = crate::life::read_preference(db, owner, &format!("interest-project:{role}:{lineage}"))?;
    let revision = value["revision"].as_str().unwrap_or("");
    Ok(
        json!({"enabled":value["enabled"]==true && !revision.is_empty(),"revision":revision,"lineage_id":lineage}),
    )
}

pub fn save_interest_preference(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    payload: &Value,
) -> DomainResult<Value> {
    let active = scope(tx, owner, role)?;
    let lineage = active
        .lineage
        .as_deref()
        .filter(|id| payload["lineage_id"].as_str() == Some(*id))
        .ok_or(T2Error::LocalRoleConflict)?;
    let enabled = payload["enabled"]
        .as_bool()
        .ok_or_else(|| T2Error::Validation("invalid interest preference".into()))?;
    if interest_enabled(tx, owner, role, lineage)? != enabled {
        let value = json!({"enabled":enabled,"lineage_id":lineage,"revision":uuid::Uuid::new_v4().to_string()});
        crate::life::write_preference(tx, owner, &format!("interest-project:{role}:{lineage}"), &value)?;
        reconcile_activity_lanes(tx, owner)?;
    }
    interest_status(tx, owner, role)
}

pub fn interest_status(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let lineage = active
        .lineage
        .as_deref()
        .ok_or(T2Error::LocalRoleConflict)?;
    let mut status = interest_preference(db, owner, role, lineage)?;
    let mut query = db.prepare(
        "SELECT a.title,a.status,a.diagnostic_json,
          (SELECT json_object('title',n.title,'plan_date',n.plan_date,'status',n.status,'failure_kind',n.failure_kind)
           FROM role_life_node n WHERE n.activity_id=a.id AND n.user_id=a.user_id AND n.role_id=a.role_id
           AND n.timeline_id=a.timeline_id AND n.lineage_id=a.lineage_id AND n.invalidated_at IS NULL
           AND n.status IN ('pending','claimed','failed') ORDER BY n.seq DESC LIMIT 1),a.id
         FROM role_life_activity a WHERE a.user_id=?1 AND a.role_id=?2 AND a.timeline_id=?3 AND a.lineage_id=?4
           AND a.invalidated_at IS NULL AND (json_type(a.diagnostic_json,'$.interest_project')='object'
             OR json_type(a.diagnostic_json,'$.interest_candidate') IN ('object','true'))
         ORDER BY (a.status='paused') DESC,a.updated_at DESC,a.id DESC LIMIT 3",
    )?;
    let rows = query
        .query_map(
            params![owner, role, active.chapter, lineage],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    crate::life::schedule::sqlite_json(r, 2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    status["projects"] = json!(rows.into_iter().map(|(title,state,diagnostic,step,activity)| {
        let project = &diagnostic["interest_project"];
        let references = project["source_revisions"].as_object();
        let sources = references.into_iter().flatten().filter_map(|(id, revision)| {
            Some(RecallCandidate { id:id.parse().ok()?,revision_id:revision.as_str()?.to_owned() })
        }).collect::<Vec<_>>();
        let facts = compile_recall(db,RecallScope {owner,role_id:role,lineage_id:lineage},&sources,sources.len())?;
        let stale = project["basis_revised"] == true || references.is_some_and(|refs| refs.len()!=sources.len())
            || sources.iter().any(|source| !facts.iter().any(|fact| fact.id==source.id && fact.revision_id==source.revision_id));
        let visible = (project.is_object() && !stale).then(|| json!({"goal":project["goal"],
            "basis":project["basis"],"success_criteria":project["success_criteria"]}));
        let step = step.as_deref().and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let mut query = db.prepare(
            "SELECT n.seq,n.title,n.processed_local_date,n.processed_local_time,n.outcome,
              n.result_detail,json_extract(n.diagnostic_json,'$.project_review'),m.id,m.current_revision_id
             FROM role_life_node n JOIN memory_record m ON m.id=n.memory_id AND m.user_id=n.user_id
                AND m.role_id=n.role_id AND m.lineage_id=n.lineage_id
             WHERE n.activity_id=?1 AND n.user_id=?2 AND n.role_id=?3 AND n.lineage_id=?4
                AND n.timeline_id=?5 AND n.status='committed' AND n.invalidated_at IS NULL
                AND m.current_revision_id IS NOT NULL ORDER BY n.seq DESC"
        )?;
        let mut rows = query.query(params![activity,owner,role,lineage,active.chapter])?;
        let mut results = Vec::new();
        while let Some(row) = rows.next()? {
            let source = RecallCandidate { id:row.get(7)?,revision_id:row.get(8)? };
            if let Some(fact) = compile_recall(db,RecallScope {owner,role_id:role,lineage_id:lineage},
                    std::slice::from_ref(&source),1)?.into_iter().find(|fact| fact.id==source.id && !fact.is_correction) {
                let corrected = row.get::<_,Option<String>>(5)?.as_deref()!=Some(fact.text.as_str());
                let review = if corrected { None } else { row.get::<_,Option<String>>(6)?
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok()) };
                results.push(json!({"seq":row.get::<_,i64>(0)?,"title":row.get::<_,String>(1)?,
                    "date":row.get::<_,Option<String>>(2)?,"time":row.get::<_,Option<String>>(3)?,
                    "outcome":row.get::<_,Option<String>>(4)?,"summary":fact.text,"corrected":corrected,"review":review}));
                if results.len()==6 { break; }
            }
        }
        Ok(json!({"title":title,"active":project.is_object() && matches!(state.as_str(),"active"|"paused"),
            "paused":state=="paused","candidate":!project.is_object(),"needs_revision":stale,
            "end_reason":project["ended_with"],"project":visible,"results":results,
            "current_step":if matches!(state.as_str(),"active"|"paused") && !stale {step} else {None}}))
    }).collect::<DomainResult<Vec<_>>>()?);
    let life = life_activity(db, owner, role)?;
    status["waiting_for_activity"] = json!(life["activity_kind"] == "daily_life");
    status["life"] = life_intensity_status(db, owner, role, Timestamp::now())?;
    let day = Timestamp::now().to_zoned(active.zone.clone()).date();
    status["date"] = json!(day.to_string());
    status["timezone"] = json!(active.zone.iana_name());
    Ok(status)
}

/// Hand over the active activity without deleting either lane's progress.
/// Paused activities remain bound to their original chapter and lineage.
fn reconcile_activity_lanes(tx: &Transaction<'_>, owner: &str) -> DomainResult<()> {
    let mut query = tx.prepare(
        "SELECT c.role_id,c.id,c.lineage_id FROM chat_chapter c
         JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
         WHERE c.user_id=?1 AND c.status='active' AND c.active_marker='active' AND r.archived_at IS NULL",
    )?;
    let roles = query
        .query_map([owner], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (role, chapter, lineage) in roles {
        let enabled = interest_enabled(tx, owner, role, lineage.as_deref().unwrap_or(""))?;
        let mut query = tx.prepare(
            "SELECT id,status,diagnostic_json FROM role_life_activity
             WHERE user_id=?1 AND role_id=?2 AND timeline_id=?3 AND lineage_id IS ?4
             AND invalidated_at IS NULL AND status IN ('active','paused') ORDER BY id",
        )?;
        let activities = query
            .query_map(params![owner, role, chapter, lineage], |r| {
                let diagnostic: Option<String> = r.get(2)?;
                let value = diagnostic
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .unwrap_or(Value::Null);
                let interest = !value["interest_project"].is_null()
                    || is_interest_candidate(&value["interest_candidate"]);
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, interest))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let preferred = if enabled {
            activities
                .iter()
                .find(|(_, status, interest)| *interest && status == "active")
                .or_else(|| activities.iter().find(|(_, _, interest)| *interest))
        } else {
            None
        };
        let preferred = preferred
            .or_else(|| {
                activities
                    .iter()
                    .find(|(_, status, interest)| !*interest && status == "active")
            })
            .or_else(|| activities.iter().find(|(_, _, interest)| !*interest))
            .map(|(id, _, _)| *id);
        for (id, status, _) in &activities {
            if status == "active" && Some(*id) != preferred {
                tx.execute(
                    "UPDATE role_life_node SET status='pending',claimed_at=NULL,
                         failure_kind='claim_recovered',updated_at=CURRENT_TIMESTAMP
                     WHERE activity_id=?1 AND user_id=?2 AND status='claimed' AND invalidated_at IS NULL",
                    params![id, owner],
                )?;
                tx.execute("UPDATE role_life_activity SET status='paused',updated_at=CURRENT_TIMESTAMP WHERE id=?1 AND user_id=?2", params![id, owner])?;
            }
        }
        if let Some(id) = preferred {
            tx.execute("UPDATE role_life_activity SET status='active',updated_at=CURRENT_TIMESTAMP WHERE id=?1 AND user_id=?2 AND status='paused'", params![id, owner])?;
        }
    }
    Ok(())
}
