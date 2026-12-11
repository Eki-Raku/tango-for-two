use super::*;

pub fn prepare_parts(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &GenerationClaim,
    parts: &[ReplyPart],
    now: f64,
) -> DomainResult<bool> {
    if !generation_claim_is_current(tx, owner, claim)? {
        return Ok(false);
    }
    if parts.is_empty()
        || parts.len() > 32
        || parts.iter().any(|p| {
            p.text.trim().is_empty()
                || !matches!(p.message_type.as_str(), "text" | "action")
                || !p.delay_seconds.is_finite()
                || !(0.0..=45.0).contains(&p.delay_seconds)
        })
    {
        return Err(invalid());
    }
    let mode = mode(tx, owner, claim.role_id)?;
    let mut due = now;
    for (index, part) in parts.iter().enumerate() {
        due += part.delay_seconds;
        let kind = if mode == "scene" {
            part.message_type.as_str()
        } else {
            "text"
        };
        tx.execute("INSERT INTO local_chat_part(job_id,part_index,message,message_type,due_at) VALUES (?1,?2,?3,?4,?5)",
                   params![claim.job_id,index as i64,part.text,kind,due])?;
    }
    tx.execute(
        "UPDATE local_chat_job SET status='persisted' WHERE owner_user_id=?1 AND id=?2",
        params![owner, claim.job_id],
    )?;
    if parts[0].delay_seconds > 0.0 {
        event(
            tx,
            owner,
            claim.job_id,
            "humanized_typing",
            json!({"is_typing":true,"active":true}),
        )?;
    }
    Ok(true)
}

pub fn publish_due(tx: &Transaction<'_>, owner: &str, now: f64) -> DomainResult<usize> {
    let mut published = 0;
    for _ in 0..64 {
        let next: Option<(i64, i64)> = tx.query_row(
            "SELECT j.id,p.part_index FROM local_chat_job j JOIN local_chat_part p ON j.id=p.job_id
             WHERE j.owner_user_id=?1 AND j.status IN ('persisted','delivering') AND p.history_id IS NULL
               AND p.due_at<=?2 ORDER BY p.due_at,j.id,p.part_index LIMIT 1",
            params![owner,now], |row| Ok((row.get(0)?,row.get(1)?)),
        ).optional()?;
        let Some((job, selected_part)) = next else {
            break;
        };
        type Due = (
            usize,
            String,
            i64,
            i64,
            i64,
            String,
            String,
            i64,
            Option<String>,
            Option<String>,
        );
        let data: DomainResult<Due> = tx.query_row(
            "SELECT p.part_index,j.status,j.revision,j.role_id,j.chapter_id,p.message,
                p.message_type,(SELECT count(*) FROM local_chat_part q WHERE q.job_id=j.id),
                coalesce(p.device_memory_recall,(SELECT a.device_memory_recall FROM local_chat_part a
                  WHERE a.job_id=j.id ORDER BY a.part_index LIMIT 1)),j.lineage_id
             FROM local_chat_job j JOIN local_chat_part p ON j.id=p.job_id
             WHERE j.owner_user_id=?1 AND j.id=?2 AND p.part_index=?3",
            params![owner,job,selected_part],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?))
        ).map_err(Into::into);
        let (index, status, rev, role, chapter, text, kind, count, audit, lineage) = match data {
            Ok(data) => data,
            Err(error) if super::generation::job_data_error(&error) => {
                super::generation::fail_unusable_job(tx, owner, job, now)?;
                continue;
            }
            Err(error) => return Err(error),
        };
        if !stage_matches(tx, owner, job, &status, rev)? {
            stop_one(tx, owner, job, now)?;
            continue;
        }
        // An old queued reply can depend on facts that changed after preparation.
        // The standalone worker cannot revalidate those facts, so stop before publishing.
        if let Some(audit) = audit {
            if serde_json::from_str::<Value>(&audit).is_ok() {
                stop_one(tx, owner, job, now)?;
            } else {
                super::generation::fail_unusable_job(tx, owner, job, now)?;
            }
            continue;
        }
        let mode = mode(tx, owner, role)?;
        tx.execute("INSERT INTO chat_history(user_id,role_id,chapter_id,message,message_type,interaction_mode,role,channel,timestamp,
              vector_status,memory_eligible,assistant_turn_id,created_at,updated_at)
            VALUES (?1,?2,?3,?4,?5,?6,'assistant','chat',?7,0,0,?8,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![owner,role,chapter,text,kind,mode,now,format!("local-{job}") ])?;
        let history = tx.last_insert_rowid();
        tx.execute("UPDATE local_chat_part SET history_id=?3 WHERE job_id=?1 AND part_index=?2 AND history_id IS NULL",
            params![job,index,history])?;
        event(
            tx,
            owner,
            job,
            "humanized_message",
            json!({"history_id":history,"part_index":index,"part_count":count,
            "timestamp":now,"content":text,"message_type":kind,"interaction_mode":mode,
            "device_memory_recall":null}),
        )?;
        let next_due_at: Option<f64> = tx
            .query_row(
                "SELECT due_at FROM local_chat_part WHERE job_id=?1 AND history_id IS NULL
                 ORDER BY part_index LIMIT 1",
                [job],
                |r| r.get(0),
            )
            .optional()?;
        let remaining = next_due_at.is_some();
        tx.execute(
            "UPDATE local_chat_job SET status=?3,finished_at=?4 WHERE owner_user_id=?1 AND id=?2",
            params![
                owner,
                job,
                if remaining { "delivering" } else { "completed" },
                (!remaining).then_some(now)
            ],
        )?;
        if !remaining {
            commit_dialogue_facts(tx, owner, role, chapter, lineage.as_deref(), job, now)?;
            event(
                tx,
                owner,
                job,
                "humanized_finished",
                json!({"timestamp":now,"part_count":count,"status":"completed"}),
            )?;
        } else if next_due_at.is_some_and(|due_at| due_at > now) {
            event(
                tx,
                owner,
                job,
                "humanized_typing",
                json!({"is_typing":true,"active":true}),
            )?;
        }
        published += 1;
    }
    Ok(published)
}

fn commit_dialogue_facts(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    chapter: i64,
    lineage: Option<&str>,
    job: i64,
    now: f64,
) -> DomainResult<()> {
    tx.execute(
        "UPDATE chat_history SET memory_eligible=1,updated_at=CURRENT_TIMESTAMP
         WHERE user_id=?1 AND role_id=?2 AND chapter_id=?3 AND channel='chat' AND length(trim(message))>0
           AND ((role='user' AND id IN (SELECT history_id FROM local_chat_input WHERE owner_user_id=?1 AND job_id=?4))
                OR (role='assistant' AND id IN (SELECT history_id FROM local_chat_part WHERE job_id=?4)))",
        params![owner,role,chapter,job],
    )?;
    let Some(lineage) = lineage else {
        return Ok(());
    };
    tx.execute(
        "INSERT INTO bond(user_id,character_id,lineage_id,valence,arousal,control,trust,distance,boundary,
          stage,relationship_track,allow_intimate_relationship,total_messages,last_counted_history_id,
          first_met_at,last_active_at,last_updated_at,created_at,updated_at)
         SELECT owner_user_id,role_id,?3,valence,arousal,control,trust,distance,boundary,'stranger',
            'companion',0,0,0,?4,?4,?4,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
         FROM role_character WHERE owner_user_id=?1 AND role_id=?2
         ON CONFLICT(user_id,character_id,lineage_id) DO NOTHING",
        params![owner,role,lineage,now],
    )?;
    let (count, cursor, last): (i64,Option<i64>,Option<f64>) = tx.query_row(
        "SELECT count(*),max(h.id),max(h.timestamp)
         FROM chat_history h JOIN bond b ON b.user_id=h.user_id AND b.character_id=h.role_id AND b.lineage_id=?3
         WHERE h.user_id=?1 AND h.role_id=?2 AND h.chapter_id=?4
           AND h.id>b.last_counted_history_id
           AND h.role IN ('user','assistant') AND h.channel!='proactive'
           AND NOT EXISTS(SELECT 1 FROM proactive_event p WHERE p.user_id=h.user_id
             AND p.character_id=h.role_id AND p.history_id=h.id)",
        params![owner,role,lineage,chapter],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    )?;
    if let Some(cursor) = cursor {
        tx.execute(
            "UPDATE bond SET total_messages=total_messages+?4,last_counted_history_id=?5,
                last_active_at=max(coalesce(last_active_at,0),coalesce(?6,0)),
                last_updated_at=?7,updated_at=CURRENT_TIMESTAMP WHERE user_id=?1 AND character_id=?2 AND lineage_id=?3",
            params![owner,role,lineage,count,cursor,last,now],
        )?;
    }
    Ok(())
}
