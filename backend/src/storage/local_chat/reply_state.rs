use super::*;

pub(super) fn stage_matches(
    conn: &Connection,
    owner: &str,
    job: i64,
    status: &str,
    rev: i64,
) -> DomainResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM local_chat_job j JOIN chat_chapter c
          ON c.user_id=j.owner_user_id AND c.role_id=j.role_id AND c.id=j.chapter_id
          JOIN role_character r ON r.owner_user_id=j.owner_user_id AND r.role_id=j.role_id
          WHERE j.owner_user_id=?1 AND j.id=?2 AND j.status=?3 AND j.revision=?4
            AND c.status='active' AND c.active_marker='active' AND c.lineage_id IS j.lineage_id
            AND c.last_activated_at IS j.chapter_version AND r.archived_at IS NULL
            AND j.role_task_epoch=coalesce((SELECT w.revision FROM local_role_task_epoch w
              WHERE w.owner_user_id=j.owner_user_id AND w.role_id=j.role_id),0)
            AND j.boundary_version=coalesce((SELECT b.relationship_boundary_version FROM bond b
                WHERE b.user_id=j.owner_user_id AND b.character_id=j.role_id AND b.lineage_id IS j.lineage_id
                ORDER BY b.id DESC LIMIT 1),0))",
        params![owner,job,status,rev],|r|r.get(0))?)
}

pub fn generation_claim_is_current(
    conn: &Connection,
    owner: &str,
    claim: &GenerationClaim,
) -> DomainResult<bool> {
    stage_matches(conn, owner, claim.job_id, "generating", claim.revision)
}

pub(super) fn event(
    tx: &Transaction<'_>,
    owner: &str,
    job: i64,
    event_type: &str,
    mut payload: Value,
) -> DomainResult<()> {
    let (role,chapter,lineage,rev):(i64,i64,Option<String>,i64)=tx.query_row(
        "SELECT role_id,chapter_id,lineage_id,revision FROM local_chat_job WHERE owner_user_id=?1 AND id=?2",
        params![owner,job],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))
    )?;
    payload["job_id"] = json!(job);
    payload["role_id"] = json!(role);
    payload["chapter_id"] = json!(chapter);
    payload["lineage_id"] = json!(lineage);
    payload["input_revision"] = json!(rev);
    payload["source_message_ids"] = json!(source_ids(tx, job)?);
    tx.execute(
        "INSERT INTO local_chat_event(owner_user_id,role_id,chapter_id,job_id,event_type,payload)
                VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            owner,
            role,
            chapter,
            job,
            event_type,
            serde_json::to_string(&payload)?
        ],
    )?;
    Ok(())
}

pub fn input_typing(
    tx: &Transaction<'_>,
    owner: &str,
    input: &Value,
    now: f64,
) -> DomainResult<Value> {
    let scope = current(tx, owner, input)?;
    let state = input
        .get("state")
        .and_then(|v| v.as_str())
        .unwrap_or("idle");
    if !matches!(state, "typing" | "idle") {
        return Err(invalid());
    }
    if state == "typing" {
        tx.execute(
            "UPDATE local_chat_job SET due_at = CASE WHEN due_at > ?8 THEN due_at ELSE ?8 END
             WHERE id=(SELECT id FROM local_chat_job WHERE owner_user_id=?1 AND role_id=?2 AND chapter_id=?3
                AND lineage_id IS ?4 AND boundary_version=?5 AND chapter_version IS ?6 AND role_task_epoch=?7
                AND status='queued' AND started_at IS NULL ORDER BY id DESC LIMIT 1)",
            params![owner, scope.role, scope.chapter, scope.lineage, scope.boundary,
                scope.chapter_version, scope.role_task_epoch, now + 3.8],
        )?;
    }
    Ok(json!({"accepted":true,"role_id":scope.role,"chapter_id":scope.chapter,"state":state}))
}

pub fn stop(tx: &Transaction<'_>, owner: &str, input: &Value, now: f64) -> DomainResult<Value> {
    let scope = current(tx, owner, input)?;
    let bound = optional_id(input, "job_id")?;
    let mut stmt=tx.prepare("SELECT id FROM local_chat_job WHERE owner_user_id=?1 AND role_id=?2 AND chapter_id=?3
                  AND status IN ('queued','generating','persisted','delivering') AND (?4 IS NULL OR id=?4) ORDER BY id")?;
    let jobs = stmt
        .query_map(params![owner, scope.role, scope.chapter, bound], |row| {
            row.get::<_, i64>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stopped = 0;
    for job in &jobs {
        stopped += stop_one(tx, owner, *job, now)?;
    }
    Ok(
        json!({"phase":if jobs.is_empty(){"idle"}else{"stopped"},"job_id":jobs.last(),
             "role_id":scope.role,"chapter_id":scope.chapter,"lineage_id":scope.lineage,
             "stopped_parts":stopped,"cancelled":!jobs.is_empty()}),
    )
}

pub(crate) fn stop_role_work(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    now: f64,
) -> DomainResult<()> {
    let mut query = tx.prepare(
        "SELECT id FROM local_chat_job WHERE owner_user_id=?1 AND role_id=?2
         AND status IN ('queued','generating','persisted','delivering') ORDER BY id",
    )?;
    let jobs = query
        .query_map(params![owner, role], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for job in jobs {
        stop_one(tx, owner, job, now)?;
    }
    Ok(())
}

pub(super) fn stop_one(
    tx: &Transaction<'_>,
    owner: &str,
    job: i64,
    now: f64,
) -> DomainResult<usize> {
    tx.execute(
        "UPDATE local_chat_job SET status='stopped',finished_at=?3,revision=revision+1
                WHERE owner_user_id=?1 AND id=?2",
        params![owner, job, now],
    )?;
    let count = tx.execute(
        "DELETE FROM local_chat_part WHERE job_id=?1 AND history_id IS NULL",
        [job],
    )?;
    event(
        tx,
        owner,
        job,
        "humanized_stopped",
        json!({"stopped_parts":count,"cancelled":true}),
    )?;
    Ok(count)
}

pub fn active_reply(conn: &Connection, owner: &str, input: &Value) -> DomainResult<Value> {
    let scope = current(conn, owner, input)?;
    let existing:Option<Value>=conn.query_row("SELECT j.id,j.status,j.revision,j.user_message_id,j.due_at,
        count(p.part_index),count(p.history_id) FROM local_chat_job j LEFT JOIN local_chat_part p ON p.job_id=j.id
        WHERE j.owner_user_id=?1 AND j.role_id=?2 AND j.chapter_id=?3
          AND j.status IN ('queued','generating','persisted','delivering')
        GROUP BY j.id ORDER BY CASE j.status WHEN 'queued' THEN 1 ELSE 0 END,j.id LIMIT 1",
        params![owner,scope.role,scope.chapter],|row|{
            let status:String=row.get(1)?;
            Ok(json!({"job_id":row.get::<_,i64>(0)?,"phase":match status.as_str(){
                "queued" => "pending","generating" => "running",_=>"delivering"},
                "role_id":scope.role,"chapter_id":scope.chapter,"lineage_id":scope.lineage,
                "input_revision":row.get::<_,i64>(2)?,"source_message_ids":source_ids(conn,row.get(0)?)?,
                "generation_due_at":row.get::<_,f64>(4)?,"part_count":row.get::<_,i64>(5)?,"published_parts":row.get::<_,i64>(6)?}))
        }
    ).optional()?;
    Ok(existing.unwrap_or_else(||json!({"job_id":null,"phase":"idle","role_id":scope.role,"chapter_id":scope.chapter,
      "lineage_id":scope.lineage,"input_revision":null,"source_message_ids":[],"part_count":0,"published_parts":0})))
}
