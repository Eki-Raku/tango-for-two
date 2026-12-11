use crate::postgres::Row;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, Method, StatusCode},
    Json,
};
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    api::{identity, success, valid_text, ApiError, App},
    diary, planning, recall,
    store::{self, JobScope},
};

#[derive(Deserialize)]
pub(crate) struct PlanDates {
    month: Option<String>,
    day: Option<jiff::civil::Date>,
}

pub(crate) async fn plans(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Query(dates): Query<PlanDates>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    crate::timezone::apply_identity(&app.pool, &user).await?;
    let requested_month = dates.month.as_ref().and_then(|value| {
        let first = jiff::civil::Date::strptime("%Y-%m-%d", &format!("{value}-01")).ok()?;
        (first.strftime("%Y-%m").to_string() == *value).then_some(first)
    });
    // 以天数传入日期，先核对角色和可见月份，再让数据库转换日期和读取日程。
    // 这样超出数据库日期范围的筛选也遵循和普通日期相同的错误顺序。
    let epoch = jiff::civil::date(2000, 1, 1);
    let month_valid = dates.month.is_none() || requested_month.is_some();
    // 指定月份从当月一日起可读；同时指定日期时，要等到两者中较晚的一天。
    let available_from = requested_month.max(dates.day);
    let row = crate::postgres::query(
        "WITH clock AS (
            SELECT now() AT TIME ZONE timezone AS local,timezone,coalesce(version,0) AS revision
              FROM game_role LEFT JOIN game_timeline_version USING(account_id,role_id)
             WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL
         ), requested AS (
            SELECT *, $5::boolean
                AND coalesce($6::integer <= local::date - DATE '2000-01-01',true) AS visible
              FROM clock
         )
         SELECT local,timezone,revision,
             CASE WHEN visible THEN (SELECT result->'entries' FROM game_job
               WHERE account_id=$1 AND role_id=$2 AND kind='schedule' AND state='succeeded'
                 AND payload->>'month'=coalesce($3,to_char(local,'YYYY-MM-01')) AND result ? 'entries'
               ORDER BY finished_at,job_id LIMIT 1) END AS entries,
             CASE WHEN visible THEN (SELECT blocks FROM game_plan
               WHERE account_id=$1 AND role_id=$2
                 AND local_day=coalesce(DATE '2000-01-01' + $4::integer,local::date)) END AS blocks
          FROM requested",
    )
    .bind(&user.account_id)
    .bind(role_id)
    .bind(requested_month.map(|date| date.to_string()))
    .bind(dates.day.map(|day| (day - epoch).get_days()))
    .bind(month_valid)
    .bind(available_from.map(|day| (day - epoch).get_days()))
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    if !month_valid {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_month"));
    }
    let local = row.try_get::<jiff_sqlx::DateTime, _>("local")?.to_jiff();
    let today = local.date();
    let month = requested_month.unwrap_or_else(|| planning::month(today));
    let day = dates.day.unwrap_or(today);
    if !planning::visible_on(today, month, day) {
        return Err(ApiError(StatusCode::NOT_FOUND, "plan_not_available"));
    }
    let timezone: String = row.try_get("timezone")?;
    let revision: i64 = row.try_get("revision")?;
    let entries: Option<Value> = row.try_get("entries")?;
    let blocks: Option<Value> = row.try_get("blocks")?;
    Ok(success(
        json!({"month":month.strftime("%Y-%m").to_string(),"day":day,"entries":entries,"blocks":blocks,
            "today":today,"local_time":local,"timezone":timezone,"revision":revision}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ContextSetting {
    enhanced: bool,
    lineage_id: Uuid,
    expected_revision: i64,
}

async fn context_data(
    db: &mut crate::postgres::PgConnection,
    owner: &str,
    role: Uuid,
) -> Result<Value, ApiError> {
    Ok(crate::postgres::query_scalar(
        "SELECT jsonb_build_object('enhanced',coalesce(profile->'enhanced_context'='true'::jsonb,false),
             'lineage_id',role_id,'revision',context_revision,'last_outcome',
             CASE WHEN outcome.facts_epoch=role.facts_epoch THEN jsonb_build_object('state',outcome.state,'at',floor(extract(epoch FROM outcome.at))::bigint) END)
         FROM game_role role LEFT JOIN game_recall_outcome outcome USING(account_id,role_id)
         WHERE role.account_id=$1 AND role.role_id=$2 AND archived_at IS NULL",
    ).bind(owner).bind(role).fetch_optional(db).await?.ok_or(ApiError(StatusCode::NOT_FOUND,"role_not_found"))?)
}

pub(crate) async fn context(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.view"]).await?;
    Ok(success(
        context_data(&mut *app.pool.acquire().await?, &user.account_id, role).await?,
    ))
}

pub(crate) async fn update_context(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Json(setting): Json<ContextSetting>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.manage"]).await?;
    let stale = ApiError(StatusCode::CONFLICT, "COMMON-9006");
    if setting.lineage_id != role {
        return Err(stale);
    }
    let mut tx = app.pool.begin().await?;
    let revision: i64=crate::postgres::query_scalar(
        "SELECT context_revision FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
    ).bind(&user.account_id).bind(role).fetch_optional(&mut *tx).await?
        .ok_or(ApiError(StatusCode::NOT_FOUND,"role_not_found"))?;
    if setting.expected_revision != revision {
        return Err(stale);
    }
    crate::postgres::query(
        "UPDATE game_role SET facts_epoch=facts_epoch+1,profile_revision=profile_revision+1,
           context_revision=context_revision+1,capability_revision=capability_revision+1,
           profile=jsonb_set(profile,'{enhanced_context}',to_jsonb($3::boolean))
         WHERE account_id=$1 AND role_id=$2 AND coalesce(profile->'enhanced_context'='true'::jsonb,false)<>$3",
    ).bind(&user.account_id).bind(role).bind(setting.enhanced).execute(&mut *tx).await?;
    let data = context_data(&mut tx, &user.account_id, role).await?;
    tx.commit().await?;
    Ok(success(data))
}

#[derive(Deserialize)]
pub(crate) struct TimelineCursor {
    before_fact: Option<Uuid>,
    before_diary: Option<jiff::civil::Date>,
    diary_month: Option<jiff::civil::Date>,
}

pub(crate) async fn timeline(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
    Query(cursor): Query<TimelineCursor>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    crate::timezone::apply_identity(&app.pool, &user).await?;
    // One statement gives the role, page boundaries and both lists the same snapshot.
    let row = crate::postgres::query(
        "SELECT (now() AT TIME ZONE role.timezone)::date AS today, role.timezone,
             coalesce(marker.version,0) AS revision,
             ARRAY(SELECT jsonb_build_object(
                 'fact_id',fact.fact_id,'kind',fact.kind,'body',fact.body,'revision',fact.revision,
                 'day',fact.local_day,'summary',memory.summary,'relationship',memory.relationship,'created_at',fact.created_at)
               FROM game_fact fact LEFT JOIN game_memory memory USING (account_id,role_id,fact_id)
               WHERE fact.account_id=role.account_id AND fact.role_id=role.role_id AND NOT fact.forgotten
                 AND $4::date IS NULL AND $5::date IS NULL
                 AND ($3::uuid IS NULL OR (fact.kind='seed',fact.local_day,fact.created_at,fact.fact_id) <
                    (SELECT kind='seed',local_day,created_at,fact_id FROM game_fact
                     WHERE account_id=role.account_id AND role_id=role.role_id AND fact_id=$3))
               ORDER BY (fact.kind='seed') DESC, fact.local_day DESC, fact.created_at DESC, fact.fact_id DESC
               LIMIT 41) AS facts,
             ARRAY(SELECT jsonb_build_object('day',local_day,'body',body) FROM game_diary
               WHERE account_id=role.account_id AND role_id=role.role_id AND $3::uuid IS NULL
                 AND ($4::date IS NULL OR local_day<$4) AND local_day<(now() AT TIME ZONE role.timezone)::date
                 AND ($5::date IS NULL OR (local_day >= $5 AND local_day < $5 + interval '1 month'))
               ORDER BY local_day DESC LIMIT $6) AS diaries
         FROM game_role role LEFT JOIN game_timeline_version marker USING(account_id,role_id)
         WHERE role.account_id=$1 AND role.role_id=$2",
    )
    .bind(&user.account_id)
    .bind(role)
    .bind(cursor.before_fact)
    .bind(cursor.before_diary.map(ToSqlx::to_sqlx))
    .bind(cursor.diary_month.map(ToSqlx::to_sqlx))
    .bind(if cursor.diary_month.is_some() { 32_i64 } else { 15_i64 })
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    if (cursor.before_fact.is_some() && cursor.before_diary.is_some())
        || cursor.diary_month.is_some_and(|month| month.day() != 1 || cursor.before_fact.is_some() || cursor.before_diary.is_some())
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_cursor"));
    }
    let date: jiff_sqlx::Date = row.try_get("today")?;
    let timezone: String = row.try_get("timezone")?;
    let revision: i64 = row.try_get("revision")?;
    let mut facts: Vec<Value> = row.try_get("facts")?;
    let mut diaries: Vec<Value> = row.try_get("diaries")?;
    let has_more_facts = facts.len() > 40;
    let has_more_diaries = cursor.diary_month.is_none() && diaries.len() > 14;
    facts.truncate(40);
    if cursor.diary_month.is_none() {
        diaries.truncate(14);
    }
    let next_fact = has_more_facts.then(|| &facts[39]["fact_id"]);
    let next_diary = has_more_diaries.then(|| &diaries[13]["day"]);
    Ok(success(
        json!({"facts": facts, "diaries": diaries, "next_fact": next_fact, "next_diary": next_diary,
            "today":date.to_jiff(),"timezone":timezone,"revision":revision}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Revision {
    revision: i32,
    // 空值表示遗忘。写入时仅接受本人确认的一段修订文字。
    correction: Option<String>,
}

pub(crate) async fn revise(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role_id, fact_id)): Path<(Uuid, Uuid)>,
    Json(change): Json<Revision>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["roles.manage"]).await?;
    let text = change.correction.as_deref().map(str::trim);
    if text
        .is_some_and(|value| value.is_empty() || value.chars().count() > 4000 || !valid_text(value))
        || change.revision <= 0
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_revision"));
    }
    let scope = JobScope {
        account_id: user.account_id,
        role_id,
    };
    let mut tx = app.pool.begin().await?;
    let (background, grant_revision, role_time): (bool, i32, jiff_sqlx::DateTime) =
        crate::postgres::query_as(
            "SELECT background_enabled,grant_revision,now() AT TIME ZONE timezone
         FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
        )
        .bind(&scope.account_id)
        .bind(role_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    let original: Option<Value> = crate::postgres::query_scalar(
        "SELECT body FROM game_fact WHERE account_id=$1 AND role_id=$2 AND fact_id=$3 AND revision=$4 AND NOT forgotten",
    ).bind(&scope.account_id).bind(role_id).bind(fact_id).bind(change.revision).fetch_optional(&mut *tx).await?;
    let original = original.ok_or(ApiError(StatusCode::CONFLICT, "fact_revision_conflict"))?;
    let assets = crate::worker::image_ids(&original);
    let corrected = text.map_or(
        Value::Null,
        |value| json!({"player_confirmed_correction":value}),
    );
    let row = crate::postgres::query(
        "UPDATE game_fact SET revision=revision+1, forgotten=$5,
           body=CASE WHEN kind='seed' AND NOT $5
                     THEN jsonb_build_object('title',body->'title','tags',body->'tags','confidence',body->'confidence','seed_order',body->'seed_order') || $6
                     ELSE $6 END
         WHERE account_id=$1 AND role_id=$2 AND fact_id=$3 AND revision=$4 AND NOT forgotten
         RETURNING local_day, revision, kind",
    )
    .bind(&scope.account_id)
    .bind(role_id)
    .bind(fact_id)
    .bind(change.revision)
    .bind(text.is_none())
    .bind(corrected)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError(StatusCode::CONFLICT, "fact_revision_conflict"))?;
    let day: jiff_sqlx::Date = row.try_get("local_day")?;
    let revision: i32 = row.try_get("revision")?;
    let kind: String = row.try_get("kind")?;
    let event_day = (kind != "seed").then_some(day);
    for asset in assets {
        let asset = Uuid::parse_str(asset)
            .map_err(|_| ApiError(StatusCode::SERVICE_UNAVAILABLE, "invalid_fact_asset"))?;
        app.platform
            .attachment(Method::DELETE, token, role_id, asset, grant_revision, None)
            .await?;
    }
    let affected: Vec<(Uuid,Value)> = crate::postgres::query_as(
        "WITH RECURSIVE stale(fact_id,revision) AS (
            VALUES ($3::uuid,$4::integer)
            UNION
            SELECT child.fact_id, child.revision FROM game_fact child JOIN stale parent
              ON child.body->'context_sources' @> jsonb_build_array(jsonb_build_object('id',parent.fact_id,'revision',parent.revision))
            WHERE child.account_id=$1 AND child.role_id=$2 AND NOT child.forgotten
         ), previous AS MATERIALIZED (
             SELECT fact.fact_id,fact.body FROM game_fact fact JOIN stale USING(fact_id)
             WHERE fact.account_id=$1 AND fact.role_id=$2 AND fact.fact_id<>$3
         ) UPDATE game_fact f SET forgotten=true, revision=f.revision+1, body='null'::jsonb
         FROM previous WHERE f.account_id=$1 AND f.role_id=$2 AND f.fact_id=previous.fact_id
         RETURNING f.fact_id,previous.body",
    ).bind(&scope.account_id).bind(role_id).bind(fact_id).bind(change.revision).fetch_all(&mut *tx).await?;
    for (_, body) in &affected {
        for asset in crate::worker::image_ids(body) {
            let asset = Uuid::parse_str(asset)
                .map_err(|_| ApiError(StatusCode::SERVICE_UNAVAILABLE, "invalid_fact_asset"))?;
            app.platform
                .attachment(Method::DELETE, token, role_id, asset, grant_revision, None)
                .await?;
        }
    }
    let mut affected_facts: Vec<_> = affected.into_iter().map(|(id, _)| id).collect();
    affected_facts.push(fact_id);
    store::erase_fact_inputs(&mut tx, &scope, &affected_facts).await?;
    crate::postgres::query(
        "UPDATE game_role SET facts_epoch=facts_epoch+1 WHERE account_id=$1 AND role_id=$2",
    )
    .bind(&scope.account_id)
    .bind(role_id)
    .execute(&mut *tx)
    .await?;
    crate::postgres::query("DELETE FROM game_memory memory USING game_fact fact
        WHERE memory.account_id=$1 AND memory.role_id=$2 AND memory.account_id=fact.account_id
          AND memory.role_id=fact.role_id AND memory.fact_id=fact.fact_id AND (fact.fact_id=$3 OR fact.forgotten)")
        .bind(&scope.account_id)
        .bind(role_id)
        .bind(fact_id)
        .execute(&mut *tx)
        .await?;
    let mut affected_days: Vec<jiff_sqlx::Date> = crate::postgres::query_scalar("DELETE FROM game_diary diary WHERE diary.account_id=$1 AND diary.role_id=$2
        AND (local_day=$3 OR EXISTS (SELECT 1 FROM jsonb_array_elements(diary.source_versions) ref WHERE NOT EXISTS (
            SELECT 1 FROM game_fact fact WHERE fact.account_id=$1 AND fact.role_id=$2
              AND fact.fact_id::text=ref->>'id' AND fact.revision::text=ref->>'revision' AND NOT fact.forgotten)))
        RETURNING local_day")
        .bind(&scope.account_id)
        .bind(role_id)
        .bind(event_day)
        .fetch_all(&mut *tx)
        .await?;
    recall::remove_role_vectors(&mut tx, &scope).await?;
    if let Some(day) = event_day.filter(|_| background) {
        if text.is_some() {
            store::enqueue(
                &mut tx,
                &scope,
                "memory",
                Uuid::new_v4(),
                &json!({"fact_id":fact_id,"revision":revision}),
            )
            .await?;
        }
        affected_days.push(day);
        affected_days.sort_unstable();
        affected_days.dedup();
        for affected in affected_days {
            diary::register(
                &mut tx,
                &scope,
                grant_revision,
                affected.to_jiff(),
                role_time.to_jiff(),
            )
            .await?;
        }
    }
    tx.commit().await?;
    Ok(success(
        json!({"revision": revision, "forgotten": text.is_none()}),
    ))
}

pub(crate) async fn card_seeds(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view"]).await?;
    let data = crate::postgres::query_scalar(
        "SELECT jsonb_build_object('profile_revision',role.profile_revision,
             'media_revision',role.media_revision,'asset_id',role.avatar_asset_id,
             'base_values',coalesce(dev.base_values,role.profile->'base_values'),
             'initial_memories',coalesce((SELECT jsonb_agg(jsonb_build_object(
                 'title',fact.body->>'title',
                 'content',coalesce(fact.body->>'player_confirmed_correction',fact.body->>'content'),
                 'tags',coalesce(fact.body->'tags','[]'::jsonb),'confidence',coalesce(nullif(fact.body->'confidence','null'::jsonb),'0.7'::jsonb))
                 ORDER BY (fact.body->>'seed_order')::integer NULLS LAST,fact.created_at,fact.fact_id)
                 FROM game_fact fact WHERE fact.account_id=role.account_id
                    AND fact.role_id=role.role_id AND fact.kind='seed' AND NOT fact.forgotten),'[]'::jsonb))
         FROM game_role role LEFT JOIN game_role_developer dev USING(account_id,role_id)
         WHERE role.account_id=$1 AND role.role_id=$2 AND role.archived_at IS NULL",
    )
    .bind(&user.account_id)
    .bind(role)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "role_not_found"))?;
    Ok(success(data))
}
