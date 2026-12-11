use crate::postgres::{PgConnection, PgPool, Row};
use jiff::civil::Date;
use jiff::civil::DateTime;
use jiff::civil::Time;
use jiff_sqlx::ToSqlx;
use serde_json::{json, Value};
use std::time::Duration;
use t2_rules::{
    calendar::normalize_month_calendar,
    model_json::parse_chat_json,
    policy::{next_activity_lane, ActivityLane},
    schedule::SCHEDULE_ACTIVITY_TYPES,
};
use uuid::Uuid;

use crate::{
    api::App,
    contact, diary, facts, planning, recall,
    store::{self, Job, JobScope, Outcome, StoreError},
    worker::ask_model,
};

mod interest;

pub(crate) fn occurrence_id(scope: &JobScope, occurrence: &str, grant_revision: i32) -> Uuid {
    Uuid::new_v5(
        &scope.role_id,
        format!("{}:{grant_revision}:{occurrence}", scope.account_id).as_bytes(),
    )
}

fn life_slot_id(scope: &JobScope, day: Date, start: &str) -> Uuid {
    Uuid::new_v5(
        &scope.role_id,
        format!("{}:life:{day}:{start}", scope.account_id).as_bytes(),
    )
}

async fn register_life(
    db: &mut PgConnection,
    scope: &JobScope,
    revision: i32,
    day: Date,
    block: &Value,
    profile: &Value,
) -> Result<(), StoreError> {
    let Some(start) = block["start"].as_str() else {
        return Ok(());
    };
    let request_id = life_slot_id(scope, day, start);
    let interest = profile["interest"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let lane = next_activity_lane(profile["interest_enabled"] == true, interest.is_some());
    let payload = json!({ "local_day":day, "block":block,
        "interest":if lane == ActivityLane::InterestProject { interest } else { None },
    });
    crate::postgres::query(
        "INSERT INTO game_job (job_id,account_id,role_id,kind,request_id,payload,payload_hash,grant_revision)
         VALUES ($1,$2,$3,'life',$4,$5,sha256(convert_to($5::jsonb::text,'UTF8')),$6)
         ON CONFLICT (account_id,role_id,kind,request_id) DO UPDATE SET
            grant_revision=EXCLUDED.grant_revision, state='queued', payload=EXCLUDED.payload, payload_hash=EXCLUDED.payload_hash,
            model_payload=NULL, lease_count=0, result=NULL, lease_id=NULL, lease_until=NULL,
            run_after=now(), created_at=now(), finished_at=NULL
         WHERE game_job.grant_revision < EXCLUDED.grant_revision AND game_job.model_dispatched_at IS NULL
           AND (game_job.state='queued' OR game_job.state='failed' AND game_job.result->>'reason'='grant_changed')",
    )
    .bind(Uuid::new_v4())
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(request_id)
    .bind(payload)
    .bind(revision)
    .execute(db)
    .await?;
    Ok(())
}

const SCHEDULER_BATCH: usize = 96;

async fn schedule(pool: &PgPool, draft_at: Time) -> Result<usize, StoreError> {
    store::prune_terminal_push_jobs(pool).await?;
    let roles: Vec<(String, Uuid)> = crate::postgres::query_as(
        "SELECT account_id, role_id
         FROM game_role WHERE background_enabled AND archived_at IS NULL AND next_life_at <= now()
         ORDER BY next_life_at, role_id,account_id LIMIT $1",
    )
    .bind(SCHEDULER_BATCH as i64)
    .fetch_all(pool)
    .await?;

    let mut processed = 0;
    for (account_id, role_id) in roles {
        let scope = JobScope {
            account_id,
            role_id,
        };
        match schedule_role(pool, &scope, draft_at).await {
            Ok(true) => processed += 1,
            Ok(false) => {}
            Err(error) => {
                eprintln!(
                    "{}",
                    json!({"event":"schedule_role_failed", "role_id":role_id, "error":error.code()})
                );
                if let Err(error) = crate::postgres::query(
                    "UPDATE game_role SET next_life_at=now()+interval '5 minutes'
                     WHERE account_id=$1 AND role_id=$2 AND next_life_at <= now()",
                )
                .bind(&scope.account_id)
                .bind(role_id)
                .execute(pool)
                .await
                {
                    eprintln!(
                        "{}",
                        json!({"event":"schedule_backoff_failed", "role_id":role_id, "error":StoreError::from(error).code()})
                    );
                }
            }
        }
    }
    Ok(processed)
}

async fn schedule_role(
    pool: &PgPool,
    scope: &JobScope,
    draft_at: Time,
) -> Result<bool, StoreError> {
    let mut tx = pool.begin().await?;
    let role: Option<(jiff_sqlx::DateTime, i32, Value)> = crate::postgres::query_as(
        "SELECT now() AT TIME ZONE timezone, grant_revision, profile FROM game_role
         WHERE account_id=$1 AND role_id=$2 AND background_enabled AND archived_at IS NULL AND next_life_at <= now()
         FOR UPDATE SKIP LOCKED",
    ).bind(&scope.account_id).bind(scope.role_id).fetch_optional(&mut *tx).await?;
    let Some((local, revision, profile)) = role else {
        return Ok(false);
    };
    let local = local.to_jiff();
    let day = local.date();
    let mut retry_at = planning::register_due(&mut tx, scope, revision, local, draft_at).await?;
    let blocks = planning::day_plan(&mut *tx, scope, day).await?;
    if let Some(active) = blocks
        .as_ref()
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|block| planning::active_block(block, local))
    {
        register_life(&mut tx, scope, revision, day, active, &profile).await?;
    }
    if let Some(yesterday) = day.yesterday().ok() {
        if diary::register(&mut tx, scope, revision, yesterday, local).await? {
            let near = crate::postgres::query_scalar::<_, jiff_sqlx::Timestamp>(
                "SELECT now()+interval '30 seconds'",
            )
            .fetch_one(&mut *tx)
            .await?
            .to_jiff();
            retry_at = Some(retry_at.map_or(near, |known| known.min(near)));
        }
    }
    let next = next_local_event(local, draft_at, blocks.as_ref());
    crate::postgres::query(
        "UPDATE game_role SET next_life_at=greatest(now()+interval '1 second',
                       least($3::timestamp AT TIME ZONE timezone,$4::timestamptz))
                 WHERE account_id=$1 AND role_id=$2",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(next.to_sqlx())
    .bind(retry_at.map(ToSqlx::to_sqlx))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

fn next_local_event(local: DateTime, draft_at: Time, blocks: Option<&Value>) -> DateTime {
    let midnight = local
        .date()
        .tomorrow()
        .ok()
        .map_or(DateTime::MAX, |day| day.to_datetime(Time::MIN));
    let next_block = blocks
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|block| {
            block["start"]
                .as_str()
                .and_then(|start| Time::strptime("%H:%M", start).ok())
                .filter(|&time| {
                    time > local.time()
                        && planning::active_block(block, local.date().to_datetime(time))
                })
        })
        .min();
    [next_block, (draft_at > local.time()).then_some(draft_at)]
        .into_iter()
        .flatten()
        .min()
        .map_or(midnight, |time| local.date().to_datetime(time))
}

struct Prepared {
    request: Value,
    snapshot: Value,
    plan: Value,
    interest: Value,
    epoch: i64,
    diary_enhanced: bool,
}

async fn prepare(app: &App, job: &Job) -> Result<Option<Prepared>, StoreError> {
    let relevant = matches!(job.kind.as_str(), "schedule" | "life" | "contact");
    let found = if relevant {
        let mode = recall::account_mode(&app.pool, &job.scope.account_id).await?;
        recall::collect(&app.pool, &app.platform, job, mode).await?
    } else {
        None
    };
    let mut tx = app.pool.begin().await?;
    let role = crate::postgres::query(
        "SELECT profile, facts_epoch, native_shared, allow_intimate_relationship, now() AT TIME ZONE timezone AS local_now FROM game_role WHERE account_id=$1 AND role_id=$2 AND grant_revision=$3
           AND background_enabled AND archived_at IS NULL FOR UPDATE",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(job.grant_revision)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(role) = role else {
        return Ok(None);
    };
    let profile: Value = role.try_get("profile")?;
    let contact_boundary =
        if job.kind == "contact" && !role.try_get::<bool, _>("allow_intimate_relationship")? {
            "保持非亲密同伴边界。"
        } else {
            ""
        };
    let epoch: i64 = role.try_get("facts_epoch")?;
    let local = role
        .try_get::<jiff_sqlx::DateTime, _>("local_now")?
        .to_jiff();
    if job.kind == "life" && planning::payload_date(&job.payload, "local_day") != Some(local.date())
    {
        return Ok(None);
    }
    let model: Option<Option<Value>> = crate::postgres::query_scalar(
        "SELECT model_payload FROM game_job WHERE job_id=$1 AND lease_id=$2 AND lease_until>now() FOR UPDATE",
    ).bind(job.job_id).bind(job.lease_id).fetch_optional(&mut *tx).await?;
    let Some(model) = model else {
        return Ok(None);
    };
    let snapshot = if matches!(job.kind.as_str(), "memory" | "diary") {
        if job.kind == "diary"
            && planning::payload_date(&job.payload, "local_day")
                .is_none_or(|day| day >= local.date())
        {
            return Ok(None);
        }
        let snapshot = facts::snapshot(&mut tx, job).await?;
        if snapshot.as_array().is_none_or(Vec::is_empty) {
            return Ok(None);
        }
        if job.kind == "diary"
            && job.payload["source_versions"] != facts::source_versions(&snapshot)
        {
            return Ok(None);
        }
        snapshot
    } else {
        Value::Null
    };
    if job.kind == "contact" && contact::check_before_model(&mut tx, job).await? {
        tx.commit().await?;
        return Ok(None);
    }
    if let Some(previous) = model {
        if previous["source_versions"] != facts::source_versions(&snapshot)
            || job.kind != "diary"
                && previous["facts_epoch"]
                    .as_i64()
                    .is_some_and(|previous| previous != epoch)
        {
            return Ok(None);
        }
        tx.commit().await?;
        return Ok(Some(Prepared {
            request: previous["request"].clone(),
            snapshot,
            plan: previous["plan"].clone(),
            interest: previous["interest"].clone(),
            epoch,
            diary_enhanced: previous["diary_enhanced"] == true,
        }));
    }
    let mut context_sources = Vec::new();
    let mut conversation = if matches!(job.kind.as_str(), "schedule" | "life" | "contact") {
        contact::recent_conversation(&mut tx, job).await?
    } else {
        Vec::new()
    };
    for row in &mut conversation {
        for key in ["source", "quote_source"] {
            if let Some(source) = row
                .as_object_mut()
                .and_then(|row| row.remove(key))
                .filter(|source| !source.is_null())
            {
                context_sources.push(source);
            }
        }
    }
    let plan = if job.kind == "schedule" {
        let Some(plan) = planning::prepare(&mut tx, job, local).await? else {
            return Ok(None);
        };
        plan
    } else {
        Value::Null
    };
    let mut recent_facts: Vec<Value> = if matches!(job.kind.as_str(), "schedule" | "life") {
        crate::postgres::query_scalar(
            "SELECT jsonb_build_object('day', local_day, 'kind', kind, 'body', body,
                       'source',jsonb_build_object('id',fact_id,'revision',revision))
             FROM game_fact WHERE account_id=$1 AND role_id=$2 AND NOT forgotten AND local_day <= $3
             ORDER BY (body ? 'player_confirmed_correction') DESC, created_at DESC, fact_id LIMIT 8",
        ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(local.date().to_sqlx()).fetch_all(&mut *tx).await?
    } else {
        Vec::new()
    };
    for row in &mut recent_facts {
        if let Some(source) = row.as_object_mut().and_then(|row| row.remove("source")) {
            context_sources.push(source);
        }
    }
    let day_experiences: Vec<Value> = if job.kind == "life" {
        crate::postgres::query_scalar(
            "SELECT jsonb_build_object('body',body,'source',jsonb_build_object('id',fact_id,'revision',revision))
             FROM game_fact WHERE account_id=$1 AND role_id=$2 AND kind='life' AND NOT forgotten AND local_day=$3
             ORDER BY created_at DESC,fact_id DESC LIMIT 12",
        ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(local.date().to_sqlx()).fetch_all(&mut *tx).await?
    } else {
        Vec::new()
    };
    context_sources.extend(day_experiences.iter().map(|fact| fact["source"].clone()));
    let project = if job.kind == "life" && profile["interest_enabled"] == true {
        match job.payload["interest"].as_str() {
            Some(goal) if profile["interest"].as_str().map(str::trim) == Some(goal) => {
                let previous = interest::previous(&mut tx, &job.scope, goal).await?;
                if !previous.is_null() {
                    context_sources
                        .push(json!({"id":previous["id"],"revision":previous["revision"]}));
                }
                json!({"goal":goal,"previous":previous})
            }
            _ if role.try_get::<bool, _>("native_shared")?
                && profile["interest"]
                    .as_str()
                    .is_none_or(|goal| goal.trim().is_empty()) =>
            {
                json!({"propose_goal":true})
            }
            _ => Value::Null,
        }
    } else {
        Value::Null
    };
    let interest_instruction = if project["propose_goal"] == true {
        "若本次经历自然形成长期爱好，可附 \"interest_goal\":\"目标（≤120字）\"。"
    } else {
        ""
    };
    let day_instruction = format!(
        "按角色当地日期与剩余时段规划今日日程，遵守最新约定。仅输出紧凑 JSON {{\"blocks\":[...]}}（至多 8 段，空档可留空）。每项含 start、end（HH:MM，末段可至 24:00，有序不重叠）、activity、activity_type（限 {}；兴趣用 leisure/personal，洗漱用 personal）、interruptibility（free/delayed/blocked）。",
        SCHEDULE_ACTIVITY_TYPES.join("/")
    );
    let instruction = match job.kind.as_str() {
        "schedule" if job.payload.get("month").is_some() => {
            "按窗口生成稀疏月历，仅记录跨日阶段、固定规律与明确约定（计划不等于已发生经历）。仅输出 JSON {\"entries\":[...]}（无事项可为空数组）。每项含 entry_key、entry_kind（life_phase/recurring_routine/calendar_event）、title、start_date/end_date（YYYY-MM-DD，窗口内）、activity_type（如 appointment/personal）、constraint_level（soft/hard）、status（tentative/confirmed）；可选 start_time/end_time、weekdays（1=周一）。"
        }
        "schedule" => day_instruction.as_str(),
        "life" => {
            "结合当前时间、今日已发生经历、最新聊天与玩家纠正推进角色行动（日程仅作草稿，玩家改约以最新事实为准）。仅输出 JSON：{\"experience\":\"本次真实经历（不代写玩家或虚构未确认互动）\"}。若推进了未完成的 interest_project，附 \"interest_progress\":{\"result\":\"阶段成果\",\"review\":\"复盘\",\"completed\":false,\"next_step\":\"下一步\"}（completed 为布尔值，完成后可省略 next_step），延续上一阶段不重做已完成事项。"
        }
        "memory" => {
            "仅依据输入有效事实提炼记忆，无证据不推断玩家态度、同意或关系变化。输出 JSON：{\"summary\":\"客观摘要\",\"relationship\":\"可选关系变化\",\"cognition\":[{\"section\":\"user_model\",\"key\":\"concept_key\",\"summary\":\"摘要\",\"hypothesis\":false}]}。cognition 至多 4 条，section 限 user_model（明确偏好）/ shared_history（共同事实）/ relationship_model（明确边界）/ role_adaptations（相处方式），key 为简洁小写英文概念名，合理推论但未证实的偏好将 hypothesis 设为 true。"
        }
        "contact" => {
            "仅在刚完成的真实经历与最近对话自然支持时主动联系，不追问玩家已回答的问题。输出 JSON：{\"contact\":\"一条自然的中文短消息\"}，无必要时设 contact 为 null。"
        }
        "diary" if job.payload["draft"].is_string() => {
            "对照给定事实复核日记初稿：删除无来源的经历、细节与臆测的玩家态度，保留当天真实经历与晚间对话。仅输出 JSON {\"diary\":\"第一人称正文\"}。"
        }
        "diary" => {
            "仅用目标日期素材撰写自然简洁的第一人称日记，涵盖当天已知经历与晚间对话，不虚构共同经历。仅输出 JSON {\"diary\":\"正文\"}。"
        }
        _ => return Ok(None),
    };
    let corrections = if relevant {
        recall::corrections(&mut tx, &job.scope)
            .await?
            .into_iter()
            .map(|(text, source)| {
                context_sources.push(source);
                text
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let selection = found
        .filter(|context| context.epoch == epoch)
        .map(|context| {
            context_sources.extend(context.source_versions);
            context.value
        });
    let model_facts = if job.kind == "diary" {
        json!(diary::prompt_facts(&snapshot))
    } else {
        snapshot.clone()
    };
    let diary_enhanced = job.kind == "diary" && profile["enhanced_context"] == true;
    let task = if job.kind == "diary" {
        json!({"local_day":job.payload["local_day"], "draft":job.payload["draft"]})
    } else {
        job.payload.clone()
    };
    let interest_prompt = project
        .is_object()
        .then(|| json!({"goal":project["goal"],"previous_stage":project["previous"]["stage"]}));
    let max_tokens = match job.kind.as_str() {
        "diary" => 4096,
        "schedule" => 2400,
        _ => 1200,
    };
    let request = json!({"messages": [
        { "role": "system", "content": format!("{instruction}{contact_boundary}{interest_instruction}") },
        { "role": "user", "content": json!({"role": profile, "task": task, "local_now":local, "plan":plan, "facts": model_facts, "recent_facts":recent_facts, "day_experiences":day_experiences.iter().map(|row| &row["body"]).collect::<Vec<_>>(), "interest_project":interest_prompt, "recent_conversation": conversation, "confirmed_corrections":corrections, "retrieved":selection}).to_string() }
    ], "max_tokens": max_tokens, "stream":false});
    let frozen = json!({"request": request, "plan":plan, "source_versions": facts::source_versions(&snapshot),
        "context_sources":context_sources, "facts_epoch":epoch, "diary_enhanced":diary_enhanced, "interest":project});
    crate::postgres::query("UPDATE game_job SET model_payload=$2 WHERE job_id=$1")
        .bind(job.job_id)
        .bind(frozen)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some(Prepared {
        request,
        snapshot,
        plan,
        interest: project,
        epoch,
        diary_enhanced,
    }))
}

fn bounded(value: &Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.chars().count() <= max)
}

async fn persist(
    db: &mut PgConnection,
    job: &Job,
    input: &Prepared,
    result: &Value,
) -> Result<(), StoreError> {
    let snapshot = &input.snapshot;
    match job.kind.as_str() {
        "schedule" if job.payload.get("month").is_some() => {
            if let Some(entries) = normalize_month_calendar(result, &input.plan) {
                if store::finish(db, job, Outcome::Completed(json!({"entries":entries}))).await? {
                    planning::wake_after_plan(db, &job.scope).await?;
                }
                return Ok(());
            }
        }
        "schedule" => {
            if let Some(blocks) = planning::normalize_day(&result["blocks"]) {
                if store::finish(db, job, Outcome::Completed(json!({"blocks": blocks.len()})))
                    .await?
                {
                    crate::postgres::query(
                        "INSERT INTO game_plan (account_id,role_id,local_day,blocks)
                         VALUES ($1,$2,$3::text::date,$4) ON CONFLICT DO NOTHING",
                    )
                    .bind(&job.scope.account_id)
                    .bind(job.scope.role_id)
                    .bind(job.payload["local_day"].as_str())
                    .bind(json!(blocks))
                    .execute(&mut *db)
                    .await?;
                    planning::wake_after_plan(db, &job.scope).await?;
                }
                return Ok(());
            }
        }
        "contact" => {
            if let Some(text) = bounded(&result["contact"], 500) {
                return contact::persist(db, job, text).await;
            }
            if result
                .as_object()
                .is_some_and(|item| item.get("contact") == Some(&Value::Null))
            {
                store::finish(db, job, Outcome::Completed(json!({"contact":"not_needed"}))).await?;
                return Ok(());
            }
        }
        "life" => {
            if let Some(experience) = bounded(&result["experience"], 1500) {
                let current_goal: Option<String> = crate::postgres::query_scalar(
                    "SELECT profile->>'interest' FROM game_role WHERE account_id=$1 AND role_id=$2
                     AND profile->'interest_enabled'='true'::jsonb",
                )
                .bind(&job.scope.account_id)
                .bind(job.scope.role_id)
                .fetch_optional(&mut *db)
                .await?
                .flatten();
                let goal = input.interest["goal"]
                    .as_str()
                    .filter(|goal| current_goal.as_deref().map(str::trim) == Some(*goal));
                let mut fact = json!({"experience":experience, "interest":goal});
                if let Some(goal) = goal {
                    let prior = interest::previous(db, &job.scope, goal).await?;
                    if prior == input.interest["previous"] {
                        if let Some(progress) =
                            interest::advance(&prior, &result["interest_progress"])
                        {
                            fact["interest_progress"] = progress;
                        }
                    }
                }
                if store::finish(db, job, Outcome::Completed(json!({"recorded": true}))).await? {
                    if input.interest["propose_goal"] == true {
                        if let Some(goal) = bounded(&result["interest_goal"], 120)
                            .filter(|goal| crate::api::valid_text(goal))
                        {
                            crate::postgres::query(
                                "UPDATE game_role SET profile=jsonb_set(profile,'{interest}',to_jsonb($3::text)),
                                    profile_revision=profile_revision+1,capability_revision=capability_revision+1
                                 WHERE account_id=$1 AND role_id=$2 AND native_shared AND profile->'interest_enabled'='true'
                                   AND coalesce(btrim(profile->>'interest'),'')=''",
                            ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(goal).execute(&mut *db).await?;
                        }
                    }
                    facts::record(db, job, "life", &fact).await?;
                    contact::maybe_enqueue(db, job, &fact).await?;
                }
                return Ok(());
            }
        }
        "memory" => {
            if let Some(summary) = bounded(&result["summary"], 1200) {
                if store::finish(db, job, Outcome::Completed(json!({"recorded": true}))).await? {
                    crate::postgres::query(
                        "INSERT INTO game_memory(account_id,role_id,fact_id,source_revision,summary,relationship)
                         VALUES ($1,$2,$3::text::uuid,$4,$5,$6)
                         ON CONFLICT (account_id,role_id,fact_id) DO UPDATE SET
                            summary=EXCLUDED.summary, relationship=EXCLUDED.relationship, source_revision=EXCLUDED.source_revision",
                    ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(snapshot[0]["id"].as_str())
                     .bind(snapshot[0]["revision"].as_i64().and_then(|value| i32::try_from(value).ok()))
                     .bind(summary).bind(bounded(&result["relationship"], 500)).execute(&mut *db).await?;
                    if let Ok(id) = serde_json::from_value::<Uuid>(snapshot[0]["id"].clone()) {
                        if let Some(revision) = snapshot[0]["revision"].as_i64().and_then(|value| i32::try_from(value).ok()) {
                            if result["cognition"].is_array() {
                                crate::cognition::record(db, &job.scope, id, revision, &result["cognition"]).await?;
                                crate::cognition::bump(db, &job.scope).await?;
                            }
                        }
                    }
                }
                return Ok(());
            }
        }
        "diary" => {
            if let Some(diary) = bounded(&result["diary"], 4000) {
                return super::diary::persist(db, job, snapshot, diary, input.diary_enhanced).await;
            }
            return diary::fallback(db, job, snapshot, Outcome::Failed("invalid_model_reply"))
                .await;
        }
        _ => {}
    }
    store::finish(db, job, Outcome::Failed("invalid_model_reply")).await?;
    Ok(())
}

async fn perform(app: &App, job: &Job) -> Result<(), StoreError> {
    if job.kind == "contact" && contact::prepare_clock(app, job).await? {
        return Ok(());
    }
    let prepared = prepare(app, job).await?;
    let outcome = if let Some(input) = prepared.as_ref() {
        match ask_model(app, job, &input.request).await? {
            Ok(receipt) => {
                let value = receipt.result.as_ref().and_then(parse_chat_json);
                value
                    .map(Outcome::Completed)
                    .unwrap_or(Outcome::Failed("invalid_model_reply"))
            }
            Err(outcome) => outcome,
        }
    } else {
        Outcome::Failed("source_changed")
    };
    let wake_plan = job.kind == "schedule" && matches!(outcome, Outcome::Failed(_));

    let mut tx = app.pool.begin().await?;
    let activity_day = (job.kind == "life")
        .then(|| planning::payload_date(&job.payload, "local_day"))
        .flatten();
    let role: Option<(i64, jiff_sqlx::DateTime)> = crate::postgres::query_as(
        "SELECT facts_epoch, now() AT TIME ZONE timezone FROM game_role WHERE account_id=$1 AND role_id=$2
            AND background_enabled AND archived_at IS NULL AND grant_revision=$3
            AND ($4::date IS NULL OR (now() AT TIME ZONE timezone)::date=$4) FOR UPDATE",
    )
    .bind(&job.scope.account_id)
    .bind(job.scope.role_id)
    .bind(job.grant_revision)
    .bind(activity_day.map(ToSqlx::to_sqlx))
    .fetch_optional(&mut *tx)
    .await?;

    if let Some((current_epoch, local)) = role {
        if let Some(input) = prepared {
            if job.kind != "diary" && current_epoch != input.epoch
                || !input.snapshot.is_null()
                    && facts::source_versions(&facts::snapshot(&mut tx, job).await?)
                        != facts::source_versions(&input.snapshot)
            {
                store::finish(&mut tx, job, Outcome::Failed("source_changed")).await?;
            } else if let Outcome::Completed(result) = &outcome {
                persist(&mut tx, job, &input, result).await?;
            } else if job.kind == "diary" && matches!(outcome, Outcome::Failed(_)) {
                diary::fallback(&mut tx, job, &input.snapshot, outcome).await?;
            } else {
                store::finish(&mut tx, job, outcome).await?;
            }
        } else {
            store::finish(&mut tx, job, outcome).await?;
        }
        if job.kind == "diary" {
            if let Some(day) = planning::payload_date(&job.payload, "local_day") {
                diary::register(
                    &mut tx,
                    &job.scope,
                    job.grant_revision,
                    day,
                    local.to_jiff(),
                )
                .await?;
            }
        }
    } else {
        store::finish(&mut tx, job, Outcome::Failed("grant_changed")).await?;
    }
    if wake_plan || role.is_none() && job.kind == "life" && !job.model_dispatched {
        planning::wake_after_plan(&mut tx, &job.scope).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn run(app: App, lane: crate::runtime::Lane) {
    crate::runtime::run_jobs(
        app,
        lane,
        &["schedule", "life", "memory", "diary", "contact"],
        perform,
    )
    .await;
}

pub async fn run_push(app: App, lane: crate::runtime::Lane) {
    crate::runtime::run_jobs(app, lane, &["push"], contact::dispatch).await;
}

pub async fn run_scheduler(app: App, lane: crate::runtime::Lane, draft_at: Time) {
    while !app.runtime.is_stopping() {
        let result = tokio::select! {
            _ = app.runtime.stopping() => break,
            result = schedule(&app.pool, draft_at) => result,
        };
        match result {
            Ok(count) => {
                lane.tick();
                if count == SCHEDULER_BATCH {
                    tokio::task::yield_now().await;
                    continue;
                }
            }
            Err(error) => {
                eprintln!(
                    "{}",
                    json!({"event":"schedule_batch_failed","error":error.code()})
                );
                return;
            }
        }
        app.runtime.pause(Duration::from_secs(10)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_wake_uses_real_events_and_role_midnight() {
        let day = Date::new(2026, 12, 31).unwrap();
        let today = day.at(20, 0, 0, 0);
        let draft = Time::constant(21, 0, 0, 0);
        let blocks = json!([
            {"start":"20:05", "end":"20:15", "activity_type":"unknown"},
            {"start":"20:30", "end":"20:50", "activity_type":"personal"},
        ]);
        assert_eq!(
            next_local_event(today, draft, Some(&blocks)),
            day.at(20, 30, 0, 0)
        );
        assert_eq!(
            next_local_event(day.at(20, 45, 0, 0), draft, Some(&blocks)),
            day.to_datetime(draft)
        );
        assert_eq!(
            next_local_event(day.to_datetime(draft), draft, Some(&blocks)),
            day.tomorrow().unwrap().to_datetime(Time::MIN)
        );
    }
}
