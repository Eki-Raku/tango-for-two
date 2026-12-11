use super::*;

fn bond_context(
    conn: &Connection,
    owner: &str,
    role: i64,
    chapter: i64,
) -> DomainResult<Option<String>> {
    let lineage: Option<String> = conn
        .query_row(
            "SELECT lineage_id FROM chat_chapter WHERE user_id=?1 AND role_id=?2 AND id=?3",
            params![owner, role, chapter],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT stage, relationship_track, allow_intimate_relationship
             FROM bond
             WHERE user_id=?1 AND character_id=?2 AND lineage_id IS ?3
             ORDER BY id DESC LIMIT 1",
            params![owner, role, lineage],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let romantic = row
        .as_ref()
        .is_some_and(|(_, track, intimate)| track == "romantic" && *intimate != 0);
    let mut sections = Vec::new();
    if let Some((stage, track, intimate)) = row {
        let intimate_label = if intimate != 0 { "允许" } else { "禁止" };
        sections.push(format!(
            "关系阶段：{stage}；关系轨道：{track}；亲密发展：{intimate_label}"
        ));
    }
    let cognition = crate::role_assets::lifecycle::public_cognition(
        conn,
        owner,
        role,
        lineage.as_deref(),
        romantic,
    )?;
    for (key, label) in [
        ("user_model", "用户偏好"),
        ("shared_history", "共同经历"),
        ("relationship_model", "关系默契"),
        ("role_adaptations", "相处方式"),
    ] {
        let summaries: Vec<_> = cognition[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["summary"].as_str())
            .collect();
        if !summaries.is_empty() {
            sections.push(format!("{label}：{}", summaries.join("；")));
        }
    }
    Ok((!sections.is_empty()).then(|| format!("【关系状态】\n{}", sections.join("\n"))))
}

fn prompt_section(label: &str, value: Option<&str>) -> Option<String> {
    let trimmed = value.map(str::trim).filter(|text| !text.is_empty())?;
    Some(format!("【{label}】\n{trimmed}"))
}

fn user_context(conn: &Connection, owner: &str) -> DomainResult<Option<String>> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT user_name, gender FROM \"user\" WHERE user_id=?1",
            params![owner],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((name, gender)) = row else {
        return Ok(None);
    };
    let mut parts = Vec::new();
    if let Some(name) = name.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        parts.push(format!("称呼：{name}"));
    }
    if let Some(gender) = gender.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        parts.push(format!("性别：{gender}"));
    }
    if parts.is_empty() {
        Ok(None)
    } else {
        Ok(Some(format!("【对话对象】\n{}", parts.join("；"))))
    }
}

fn sticker_context(conn: &Connection, owner: &str, role: i64) -> DomainResult<Option<String>> {
    let mut stmt = conn.prepare(
        "SELECT id, label, emotion_key, intent_key, usage_notes
         FROM role_sticker
         WHERE owner_user_id=?1 AND role_id=?2
         ORDER BY display_order ASC, id ASC LIMIT 24",
    )?;
    let rows = stmt
        .query_map(params![owner, role], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Ok(None);
    }
    let lines = rows
        .into_iter()
        .map(|(sid, label, emotion, intent, notes)| {
            let mut tags = Vec::new();
            if let Some(v) = emotion.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                tags.push(v.to_owned());
            }
            if let Some(v) = intent.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                tags.push(v.to_owned());
            }
            let suffix = match (
                tags.is_empty(),
                notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            ) {
                (true, None) => String::new(),
                (false, None) => format!("（{}）", tags.join("/")),
                (true, Some(n)) => format!("：{n}"),
                (false, Some(n)) => format!("（{}）：{n}", tags.join("/")),
            };
            format!("- #{sid} {label}{suffix}")
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Some(format!("【可用表情】\n{lines}")))
}

pub(super) fn payload_for(
    conn: &Connection,
    owner: &str,
    role: i64,
    chapter: i64,
    message: i64,
) -> DomainResult<Value> {
    const PERSONA_LABELS: [&str; 6] = [
        "角色名称",
        "角色背景",
        "外貌特征",
        "说话方式",
        "世界观设定",
        "额外规则",
    ];
    const HISTORY_WINDOW: usize = 40;
    const PHOTO_BUDGET: usize = 4;

    let profile = conn.query_row(
        "SELECT r.role_name,c.role_background,c.role_appearance,c.speech_pattern,c.world_setting,c.extra_rules
         FROM role_character r LEFT JOIN role_config c USING(owner_user_id,role_id)
         WHERE r.owner_user_id=?1 AND r.role_id=?2",
        params![owner, role],
        |r| {
            (0..6)
                .map(|i| r.get::<_, Option<String>>(i))
                .collect::<rusqlite::Result<Vec<_>>>()
        },
    )?;
    let mut sections = PERSONA_LABELS
        .iter()
        .zip(profile.iter())
        .filter_map(|(label, value)| prompt_section(label, value.as_deref()))
        .collect::<Vec<_>>();
    if let Some(section) = user_context(conn, owner)? {
        sections.push(section);
    }
    if let Some(section) = bond_context(conn, owner, role, chapter)? {
        sections.push(section);
    }
    if let Some(section) = sticker_context(conn, owner, role)? {
        sections.push(section);
    }
    let interaction_mode = mode(conn, owner, role)?;
    let formatting = if interaction_mode == "scene" {
        "请以角色本人身份自然回应，输出 JSON：{\"messages\":[{\"type\":\"action\",\"content\":\"可观察动作\"},{\"type\":\"text\",\"content\":\"台词\"}]}（type 限 action/text，按需省略）。action 仅写可观察的神态与动作，不写内心独白、不代写用户言行、不编造未提供的过往细节。"
    } else {
        "请以角色本人身份用中文自然对话（空行分段发送 1–4 条短气泡，或输出 {\"messages\":[{\"type\":\"text\",\"content\":\"...\"}]}）。不描写双方线下同处或肢体接触，不代写用户言行、不编造未提供的过往细节。"
    };
    let mut system = sections.join("\n\n");
    system.truncate(system.floor_char_boundary(6_000.min(system.len())));
    system.push_str("\n\n");
    system.push_str(formatting);
    // UTF-8 bytes bound text token use conservatively across user-selected models.
    // Keep room for the retrieval supplements and image envelope added by the native caller.
    let mut remaining = 28_000usize.saturating_sub(system.len() + 5_000);
    let mut messages = vec![json!({"role":"system","content":system})];

    let sql = format!(
        "{ROUTE_SQL} SELECT h.role,h.message,h.message_type,h.sticker_metadata,h.reply_to
             FROM chat_history h WHERE h.user_id=?1 AND h.role_id=?2 AND h.id<=?4
             AND h.role IN ('user','assistant') AND {VISIBLE_SQL} ORDER BY h.id DESC LIMIT {HISTORY_WINDOW}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![owner, role, chapter, message], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    struct PreparedTurn {
        role: String,
        content: String,
        photos: Vec<String>,
    }

    let mut prepared = Vec::with_capacity(rows.len());
    for (role, mut content, kind, media, quoted) in rows {
        if let Some(quote) = quoted.and_then(|value| serde_json::from_str::<Value>(&value).ok()) {
            if let Some(quoted) = quote["message"].as_str() {
                content = format!("引用：{quoted}\n\n{content}");
            }
        }
        if kind == "action" {
            content = format!("[场景动作，未说出口]\n{content}");
        }
        let mut photos = Vec::new();
        if let Some(media) = media.and_then(|value| serde_json::from_str::<Value>(&value).ok()) {
            let is_photo = media["media_kind"].as_str() == Some("photo")
                || media["photos"].as_array().is_some();
            if is_photo {
                let refs = media["photos"]
                    .as_array()
                    .map_or_else(|| vec![&media], |items| items.iter().collect());
                for item in refs {
                    if let Some(url) = item["asset_url"].as_str().filter(|url| valid_photo(url)) {
                        photos.push(url.to_owned());
                    }
                }
            } else {
                let label = media["label"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("表情");
                if content.trim().is_empty() {
                    content = format!("[发送了表情：{label}]");
                } else {
                    content = format!("{content}\n[附带表情：{label}]");
                }
            }
        }
        let available = remaining.saturating_sub(32);
        if content.len() > available && !prepared.is_empty() {
            break;
        }
        content.truncate(content.floor_char_boundary(available.min(content.len())));
        remaining = available.saturating_sub(content.len());
        prepared.push(PreparedTurn {
            role,
            content,
            photos,
        });
    }

    prepared.reverse();
    // Keep only the most recent 4 photo attachments as multimodal image_url blocks.
    let mut remaining_photos = PHOTO_BUDGET;
    let mut kept_photos = vec![Vec::new(); prepared.len()];
    for (idx, turn) in prepared.iter().enumerate().rev() {
        if turn.photos.is_empty() {
            continue;
        }
        let take = turn.photos.len().min(remaining_photos);
        let skip = turn.photos.len() - take;
        remaining_photos -= take;
        kept_photos[idx] = turn.photos[skip..].to_vec();
    }

    for (turn, kept) in prepared.into_iter().zip(kept_photos) {
        let skipped = turn.photos.len().saturating_sub(kept.len());
        let mut text = turn.content;
        if skipped > 0 {
            let note = if skipped == 1 {
                "[历史图片]"
            } else {
                "[历史图片若干]"
            };
            text = if text.trim().is_empty() {
                note.to_owned()
            } else {
                format!("{text}\n{note}")
            };
        }
        let value = if kept.is_empty() {
            json!(text)
        } else {
            let mut parts = vec![json!({"type":"text","text":text})];
            for url in kept {
                parts.push(json!({"type":"image_url","image_url":{"url":url}}));
            }
            json!(parts)
        };
        messages.push(json!({"role":turn.role,"content":value}));
    }
    Ok(json!({"messages":messages,"stream":false}))
}

pub(super) fn job_data_error(error: &T2Error) -> bool {
    matches!(
        error,
        T2Error::LocalStorage("invalid local chat data")
            | T2Error::Serialization(_)
            | T2Error::Validation(_)
            | T2Error::NotFound(_)
            | T2Error::Database(
                rusqlite::Error::QueryReturnedNoRows
                    | rusqlite::Error::FromSqlConversionFailure(_, _, _)
                    | rusqlite::Error::InvalidColumnType(_, _, _)
                    | rusqlite::Error::IntegralValueOutOfRange(_, _)
            )
    )
}

pub(super) fn fail_unusable_job(
    tx: &Transaction<'_>,
    owner: &str,
    job: i64,
    now: f64,
) -> DomainResult<()> {
    let has_messages: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_chat_part WHERE job_id=?1 AND history_id IS NOT NULL)",
        [job],
        |row| row.get(0),
    )?;
    if has_messages {
        stop_one(tx, owner, job, now)?;
    } else {
        tx.execute(
            "DELETE FROM local_chat_part WHERE job_id=?1 AND history_id IS NULL",
            [job],
        )?;
        finish_failure(tx, owner, job, "failed", now)?;
    }
    Ok(())
}

pub fn claim(tx: &Transaction<'_>, owner: &str, now: f64) -> DomainResult<Option<GenerationClaim>> {
    loop {
        let job: Option<i64> = tx.query_row("SELECT id FROM local_chat_job j WHERE owner_user_id=?1 AND status='queued' AND due_at<=?2
              AND NOT EXISTS (SELECT 1 FROM local_chat_job earlier WHERE earlier.owner_user_id=j.owner_user_id
                 AND earlier.role_id=j.role_id AND earlier.chapter_id=j.chapter_id AND earlier.id<j.id
                 AND earlier.status IN ('queued','generating','persisted','delivering')) ORDER BY id LIMIT 1",
            params![owner,now],|row|row.get(0),
        ).optional()?;
        let Some(job_id) = job else {
            return Ok(None);
        };
        let loaded = (|| -> DomainResult<_> {
            let (role, chapter, message, revision, request, started, lineage): (i64, i64, i64, i64, String, Option<f64>, Option<String>)
                = tx.query_row("SELECT role_id,chapter_id,(SELECT max(history_id) FROM local_chat_input WHERE job_id=j.id),
                      revision,request_id,started_at,lineage_id FROM local_chat_job j WHERE id=?1 AND owner_user_id=?2",
                   params![job_id,owner],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)))?;
            if !stage_matches(tx, owner, job_id, "queued", revision)? {
                return Ok(None);
            }
            let revision = revision.checked_add(1).ok_or(BAD)?;
            let request_id: RequestId = request.parse().map_err(|_| BAD)?;
            let input = payload_for(tx, owner, role, chapter, message)?;
            Ok(Some((
                role, chapter, revision, request_id, input, started, lineage,
            )))
        })();
        let (role_id, chapter_id, revision, request_id, input, started, lineage_id) = match loaded {
            Ok(Some(prepared)) => prepared,
            Ok(None) => {
                stop_one(tx, owner, job_id, now)?;
                continue;
            }
            Err(error) if job_data_error(&error) => {
                fail_unusable_job(tx, owner, job_id, now)?;
                continue;
            }
            Err(error) => return Err(error),
        };
        let started_at = started.unwrap_or(now);
        tx.execute(
            "UPDATE local_chat_job SET status='generating',revision=?3,started_at=?4
                    WHERE owner_user_id=?1 AND id=?2",
            params![owner, job_id, revision, started_at],
        )?;
        return Ok(Some(GenerationClaim {
            job_id,
            role_id,
            chapter_id,
            lineage_id,
            revision,
            request_id,
            input,
            started_at,
        }));
    }
}

pub fn has_pending(conn: &Connection, owner: &str) -> DomainResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_chat_job WHERE owner_user_id=?1
          AND status IN ('queued','generating','persisted','delivering'))",
        [owner],
        |r| r.get(0),
    )?)
}

pub fn recover(tx: &Transaction<'_>, owner: &str, now: f64) -> DomainResult<()> {
    // Stable request id retained. Gateway claim state decides lookup, safe submit,
    // or uncertain BYOK recovery; local chat must not generate a second id here.
    tx.execute(
        "UPDATE local_chat_job SET status='queued',due_at=?2,revision=revision+1
         WHERE owner_user_id=?1 AND status='generating'",
        params![owner, now],
    )?;
    Ok(())
}

/// Recovery time begins when this gateway ID is first claimed for dispatch.
pub fn generation_recovery_expired(
    db: &Connection,
    claim: &GenerationClaim,
    request_id: Option<&RequestId>,
    now: f64,
) -> DomainResult<bool> {
    let dispatched = match request_id {
        Some(id) => super::super::model_gateway::official_dispatch_started_at(db, id)?,
        None => None,
    };
    Ok(now >= dispatched.unwrap_or(claim.started_at) + 300.0)
}

pub fn defer_generation(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &GenerationClaim,
    next_poll: f64,
) -> DomainResult<bool> {
    if !generation_claim_is_current(tx, owner, claim)? {
        return Ok(false);
    }
    tx.execute(
        "UPDATE local_chat_job SET status='queued',due_at=?3 WHERE owner_user_id=?1 AND id=?2",
        params![owner, claim.job_id, next_poll],
    )?;
    Ok(true)
}

pub(super) fn reply_failure_code(status: &str) -> Option<&'static str> {
    match status {
        "failed" => Some("LOCAL_REPLY_FAILED"),
        "uncertain" => Some("LOCAL_REPLY_UNCERTAIN"),
        _ => None,
    }
}

pub fn complete_failure(
    tx: &Transaction<'_>,
    owner: &str,
    claim: &GenerationClaim,
    uncertain: bool,
    now: f64,
) -> DomainResult<bool> {
    if !generation_claim_is_current(tx, owner, claim)? {
        return Ok(false);
    }
    let status = if uncertain { "uncertain" } else { "failed" };
    finish_failure(tx, owner, claim.job_id, status, now)?;
    Ok(true)
}

fn finish_failure(
    tx: &Transaction<'_>,
    owner: &str,
    job: i64,
    status: &str,
    now: f64,
) -> DomainResult<()> {
    tx.execute(
        "UPDATE local_chat_job SET status=?3,finished_at=?4 WHERE owner_user_id=?1 AND id=?2",
        params![owner, job, status, now],
    )?;
    event(
        tx,
        owner,
        job,
        "humanized_failed",
        json!({
            "status":status,"error_code":reply_failure_code(status),
            "retryable":true,"timestamp":now,
        }),
    )?;
    Ok(())
}
