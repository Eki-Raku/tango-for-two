use crate::postgres::{PgConnection, PgPool, PgRow, Row};
use jiff::civil::Date;
use jiff_sqlx::ToSqlx;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use t2_rules::search::{cjk_unigram_tokenize, l2_norm, CosineQuery};

use crate::{
    planning,
    platform::Platform,
    store::{Job, JobScope, StoreError},
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RecallMode {
    #[default]
    Hybrid,
    FullText,
    Semantic,
}

impl RecallMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Hybrid => "hybrid",
            Self::FullText => "full_text",
            Self::Semantic => "semantic",
        }
    }

    fn uses_vector(self, query: &Query, sources: &[Source]) -> bool {
        !sources.is_empty()
            && !query.terms.is_empty()
            && match self {
                Self::FullText => false,
                Self::Hybrid => query.day.is_none(),
                Self::Semantic => true,
            }
    }
}

pub async fn account_mode(pool: &PgPool, account_id: &str) -> Result<RecallMode, StoreError> {
    let mode: Option<String> =
        crate::postgres::query_scalar("SELECT mode FROM game_account_recall WHERE account_id=$1")
            .bind(account_id)
            .fetch_optional(pool)
            .await?;
    match mode.as_deref() {
        None | Some("hybrid") => Ok(RecallMode::Hybrid),
        Some("full_text") => Ok(RecallMode::FullText),
        Some("semantic") => Ok(RecallMode::Semantic),
        _ => Err(StoreError::Schema),
    }
}

pub async fn set_account_mode(
    pool: &PgPool,
    account_id: &str,
    mode: RecallMode,
) -> Result<(), StoreError> {
    let mut tx = pool.begin().await?;
    // Establish the default before comparing so concurrent saves serialize and
    // an explicit save of the default does not invalidate active recall.
    crate::postgres::query(
        "INSERT INTO game_account_recall(account_id) VALUES($1) ON CONFLICT DO NOTHING",
    )
    .bind(account_id)
    .execute(&mut *tx)
    .await?;
    let changed = crate::postgres::query(
        "UPDATE game_account_recall SET mode=$2,updated_at=now() WHERE account_id=$1 AND mode<>$2",
    )
    .bind(account_id)
    .bind(mode.as_str())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed != 0 {
        crate::postgres::query(
            "UPDATE game_role SET facts_epoch=facts_epoch+1 WHERE account_id=$1 AND archived_at IS NULL",
        ).bind(account_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub enum Rebuild {
    Queued,
    MissingRole,
    FullText,
}

pub async fn clear_role_vectors(
    pool: &PgPool,
    account_id: &str,
    role_id: uuid::Uuid,
) -> Result<Rebuild, StoreError> {
    let mut tx = pool.begin().await?;
    crate::postgres::query(
        "INSERT INTO game_account_recall(account_id) VALUES($1) ON CONFLICT DO NOTHING",
    )
    .bind(account_id)
    .execute(&mut *tx)
    .await?;
    let mode: String = crate::postgres::query_scalar(
        "SELECT mode FROM game_account_recall WHERE account_id=$1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_one(&mut *tx)
    .await?;
    let active: Option<i64> = crate::postgres::query_scalar(
        "SELECT facts_epoch FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
    ).bind(account_id).bind(role_id).fetch_optional(&mut *tx).await?;
    if active.is_none() {
        return Ok(Rebuild::MissingRole);
    }
    if mode == "full_text" {
        return Ok(Rebuild::FullText);
    }
    crate::postgres::query(
        "UPDATE game_role SET facts_epoch=facts_epoch+1 WHERE account_id=$1 AND role_id=$2",
    )
    .bind(account_id)
    .bind(role_id)
    .execute(&mut *tx)
    .await?;
    remove_role_vectors(
        &mut tx,
        &JobScope {
            account_id: account_id.to_owned(),
            role_id,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(Rebuild::Queued)
}

#[derive(Debug)]
struct Source {
    source_key: String,
    source_revision: String,
    day: Date,
    text: String,
    kind: String,
    source_versions: Value,
    embedding_model: Option<String>,
    embedding: Option<Vec<f32>>,
}

pub struct Retrieved {
    pub outcome: Option<&'static str>,
    pub epoch: i64,
    pub value: Value,
    pub source_versions: Vec<Value>,
}

struct Query {
    text: String,
    exact: Vec<String>,
    terms: BTreeSet<String>,
    day: Option<Date>,
}

fn clip(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

fn query(text: &str, previous: &str, today: Date) -> Query {
    let text = if ["那家", "那本", "那件", "那个", "上次", "刚才"]
        .iter()
        .any(|word| text.contains(word))
    {
        format!("{text} {}", clip(previous, 180))
    } else {
        text.to_owned()
    };
    let exact = text
        .split('《')
        .skip(1)
        .filter_map(|text| text.split_once('》').map(|(name, _)| name.to_owned()))
        .collect();
    let day = text
        .split(|c: char| !c.is_ascii_digit() && c != '-')
        .find_map(|word| Date::strptime("%Y-%m-%d", word).ok())
        .or_else(|| {
            if text.contains("明天") {
                today.tomorrow().ok()
            } else if text.contains("昨天") {
                today.yesterday().ok()
            } else if text.contains("今天") {
                Some(today)
            } else {
                None
            }
        });
    let terms = cjk_unigram_tokenize(&text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|part| !part.is_empty())
        .map(str::to_lowercase)
        .take(128)
        .collect();
    Query {
        text,
        exact,
        terms,
        day,
    }
}

fn lexical(query: &Query, source: &Source) -> i32 {
    if query.day.is_some_and(|day| day != source.day) {
        return 0;
    }
    let lower = source.text.to_lowercase();
    let terms: BTreeSet<_> = cjk_unigram_tokenize(&lower)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect();
    let exact = query
        .exact
        .iter()
        .filter(|title| lower.contains(&title.to_lowercase()))
        .count() as i32;
    let complete =
        i32::from(query.text.chars().count() > 2 && lower.contains(&query.text.to_lowercase()));
    i32::from(query.day.is_some()) * 10
        + exact * 30
        + complete * 12
        + terms.intersection(&query.terms).count().saturating_sub(1) as i32
}

fn ranked(
    query: &Query,
    sources: &[Source],
    vector: Option<(&str, &[f32])>,
    mode: RecallMode,
    limit: usize,
) -> Vec<usize> {
    let mut keyword: Vec<_> = sources
        .iter()
        .enumerate()
        .filter_map(|(index, source)| {
            if mode == RecallMode::Semantic {
                return None;
            }
            let score = lexical(query, source);
            (score > 0).then_some((index, score))
        })
        .collect();
    keyword.sort_by_key(|(index, score)| (std::cmp::Reverse(*score), *index));
    let mut semantic = Vec::new();
    if let Some((model, vector)) = vector.filter(|_| mode.uses_vector(query, sources)) {
        let cosine = CosineQuery::new(vector);
        for (index, source) in sources.iter().enumerate() {
            if source.embedding_model.as_deref() != Some(model) {
                continue;
            }
            if let Some(value) = source.embedding.as_deref() {
                let score = cosine.score(value);
                if score.is_finite() && score > 0.0 {
                    semantic.push((index, score));
                }
            }
        }
    }
    semantic.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    let mut scores = BTreeMap::new();
    for list in [
        keyword.iter().map(|(i, _)| *i).collect::<Vec<_>>(),
        semantic.iter().map(|(i, _)| *i).collect(),
    ] {
        for (position, index) in list.into_iter().take(32).enumerate() {
            *scores.entry(index).or_insert(0.0) += 1.0f64 / (60.0 + position as f64 + 1.0);
        }
    }
    let mut combined: Vec<_> = scores.into_iter().collect();
    combined.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    combined
        .into_iter()
        .take(limit)
        .map(|(index, _)| index)
        .collect()
}

async fn sources(
    pool: &PgPool,
    scope: &JobScope,
    today: Date,
    day: Option<Date>,
    enhanced: bool,
    mode: RecallMode,
) -> Result<Vec<Source>, crate::postgres::Error> {
    let mut sources = crate::postgres::query(
        "WITH candidates AS (
            SELECT fact.fact_id::text AS source_key, fact.revision::text || ':' || md5(source.text) AS source_revision,
                   fact.local_day AS day, source.text, fact.kind,
                   jsonb_build_array(jsonb_build_object('id',fact.fact_id,'revision',fact.revision)) AS source_versions
            FROM game_fact fact LEFT JOIN game_memory memory ON memory.account_id=fact.account_id
                AND memory.role_id=fact.role_id AND memory.fact_id=fact.fact_id AND memory.source_revision=fact.revision
            CROSS JOIN LATERAL (SELECT left(coalesce(fact.body->>'player_confirmed_correction',
                   fact.body->>'content', fact.body->>'image_description', memory.summary,
                   fact.body->>'experience', fact.body::text), 2000) AS text) source
            WHERE fact.account_id=$1 AND fact.role_id=$2 AND NOT fact.forgotten AND fact.local_day <= $3
              AND (fact.kind='seed' OR $4::date IS NULL OR fact.local_day=$4)
            UNION ALL
            SELECT 'diary:' || diary.local_day::text, md5(diary.body || diary.source_versions::text), diary.local_day,
                   left(diary.body, 2000), 'diary', diary.source_versions
            FROM game_diary diary WHERE $5 AND diary.account_id=$1 AND diary.role_id=$2
              AND diary.local_day BETWEEN ($3::date - 14) AND $3
              AND ($4::date IS NULL OR diary.local_day=$4)
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(diary.source_versions) reference
                  WHERE NOT EXISTS (SELECT 1 FROM game_fact source WHERE source.account_id=diary.account_id
                    AND source.role_id=diary.role_id AND source.fact_id::text=reference->>'id'
                    AND source.revision::text=reference->>'revision' AND NOT source.forgotten))
         )
         SELECT candidates.* FROM candidates
         ORDER BY (candidates.kind='seed') DESC, candidates.day DESC, candidates.source_key LIMIT 200",
    ).bind(&scope.account_id).bind(scope.role_id).bind(today.to_sqlx()).bind(day.map(ToSqlx::to_sqlx)).bind(enhanced)
        .try_map(|row: PgRow| Ok(Source {
            source_key: row.try_get("source_key")?,
            source_revision: row.try_get("source_revision")?,
            day: row.try_get::<jiff_sqlx::Date, _>("day")?.to_jiff(),
            text: row.try_get("text")?,
            kind: row.try_get("kind")?,
            source_versions: row.try_get("source_versions")?,
            embedding_model: None,
            embedding: None,
        })).fetch_all(pool).await?;
    if mode != RecallMode::FullText && !sources.is_empty() {
        let keys: Vec<_> = sources
            .iter()
            .map(|source| source.source_key.clone())
            .collect();
        let revisions: Vec<_> = sources
            .iter()
            .map(|source| source.source_revision.clone())
            .collect();
        let cached: Vec<(String, String, Vec<f32>)> = crate::postgres::query_as(
            "SELECT vector.source_key,vector.embedding_model,vector.embedding
             FROM game_recall_vector vector
             JOIN unnest($3::text[],$4::text[]) source(key,revision)
               ON vector.source_key=source.key AND vector.source_revision=source.revision
             WHERE vector.account_id=$1 AND vector.role_id=$2",
        )
        .bind(&scope.account_id)
        .bind(scope.role_id)
        .bind(&keys)
        .bind(&revisions)
        .fetch_all(pool)
        .await?;
        let mut cached: BTreeMap<_, _> = cached
            .into_iter()
            .map(|(key, model, vector)| (key, (model, vector)))
            .collect();
        for source in &mut sources {
            if let Some((model, vector)) = cached.remove(&source.source_key) {
                source.embedding_model = Some(model);
                source.embedding = Some(vector);
            }
        }
    }
    Ok(sources)
}

enum VectorLookup {
    Found(String, Vec<f32>),
    Failed(&'static str),
}

fn vector_request(query: &str, sources: &[Source]) -> (Vec<String>, Vec<usize>) {
    let mut input = vec![clip(query.trim(), 1000)];
    let mut remaining = 32768 - input[0].len();
    let mut indices = Vec::new();
    for (index, source) in sources
        .iter()
        .enumerate()
        .filter(|(_, s)| s.embedding.is_none())
        .take(7)
    {
        let text = source.text.trim();
        if !text.is_empty() && text.len() <= remaining {
            remaining -= text.len();
            input.push(text.to_owned());
            indices.push(index);
        }
    }
    (input, indices)
}

#[derive(Deserialize)]
struct VectorBatch {
    model: String,
    vectors: Vec<Vec<f32>>,
}

impl VectorBatch {
    fn read(result: Value, count: usize) -> Option<Self> {
        let batch: Self = serde_json::from_value(result).ok()?;
        let dimension = batch.vectors.first()?.len();
        if batch.model.trim().is_empty()
            || batch.vectors.len() != count
            || !(1..=8192).contains(&dimension)
            || !batch.vectors.iter().all(|vector| {
                let norm = l2_norm(vector);
                vector.len() == dimension && norm.is_finite() && norm > 0.0
            })
        {
            return None;
        }
        Some(batch)
    }
}

async fn search_vector(
    pool: &PgPool,
    platform: &Platform,
    job: &Job,
    query: &str,
    sources: &mut [Source],
    epoch: i64,
) -> Result<VectorLookup, StoreError> {
    let (input, pending) = vector_request(query, sources);
    let Ok(receipt) = platform.recall_vectors(job, &input).await else {
        return Ok(VectorLookup::Failed("model_failed"));
    };
    if receipt.failure_reason.as_deref() == Some("budget_paused") {
        return Ok(VectorLookup::Failed("budget_paused"));
    }
    let Some(result) = receipt
        .result
        .filter(|_| receipt.status == crate::platform::ReceiptStatus::Succeeded)
    else {
        return Ok(VectorLookup::Failed("model_failed"));
    };
    let Some(VectorBatch { model, vectors }) = VectorBatch::read(result, input.len()) else {
        return Ok(VectorLookup::Failed("model_failed"));
    };
    let mut vectors = vectors.into_iter();
    let query_vector = vectors.next().expect("validated batch includes the query vector");
    let mut tx = pool.begin().await?;
    let active: Option<i64> = crate::postgres::query_scalar(
        "SELECT facts_epoch FROM game_role WHERE account_id=$1 AND role_id=$2 AND facts_epoch=$3 AND archived_at IS NULL FOR SHARE",
    ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(epoch).fetch_optional(&mut *tx).await?;
    if active.is_none() {
        return Ok(VectorLookup::Failed("model_failed"));
    }
    if sources.iter().any(|source| {
        source
            .embedding_model
            .as_deref()
            .is_some_and(|previous| previous != model)
    }) {
        crate::postgres::query(
            "DELETE FROM game_recall_vector WHERE account_id=$1 AND role_id=$2 AND embedding_model<>$3",
        ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(&model).execute(&mut *tx).await?;
    }
    for (index, vector) in pending.into_iter().zip(vectors) {
        let source = &mut sources[index];
        crate::postgres::query(
            "INSERT INTO game_recall_vector (account_id,role_id,source_key,source_revision,embedding_model,embedding)
             SELECT $1,$2,$3,$4,$5,$6 FROM game_role WHERE account_id=$1 AND role_id=$2
                 AND facts_epoch=$7 AND archived_at IS NULL FOR SHARE
             ON CONFLICT (account_id,role_id,source_key) DO UPDATE SET
               source_revision=EXCLUDED.source_revision, embedding_model=EXCLUDED.embedding_model, embedding=EXCLUDED.embedding",
        ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(&source.source_key)
            .bind(&source.source_revision).bind(&model).bind(&vector).bind(epoch).execute(&mut *tx).await?;
        source.embedding_model = Some(model.to_owned());
        source.embedding = Some(vector);
    }
    tx.commit().await?;
    Ok(VectorLookup::Found(model, query_vector))
}

pub async fn collect(
    pool: &PgPool,
    platform: &Platform,
    job: &Job,
    mode: RecallMode,
) -> Result<Option<Retrieved>, StoreError> {
    let role: Option<(i64, bool, jiff_sqlx::DateTime, bool)> = crate::postgres::query_as(
        "SELECT role.facts_epoch, coalesce(role.profile->'enhanced_context'='true'::jsonb,false),
                now() AT TIME ZONE role.timezone, task.model_payload IS NOT NULL
         FROM game_role role JOIN game_job task USING (account_id,role_id)
         LEFT JOIN game_account_recall recall ON recall.account_id=role.account_id
         WHERE role.account_id=$1 AND role.role_id=$2 AND role.grant_revision=$3 AND role.archived_at IS NULL
            AND task.job_id=$4 AND task.lease_id=$5 AND task.lease_until>now()
            AND coalesce(recall.mode,'hybrid')=$6",
    ).bind(&job.scope.account_id).bind(job.scope.role_id).bind(job.grant_revision).bind(job.job_id).bind(job.lease_id).bind(mode.as_str())
        .fetch_optional(pool).await?;
    let Some((epoch, enhanced, now, false)) = role else {
        return Ok(None);
    };
    let today = now.to_jiff().date();
    let history: Vec<Value> = crate::postgres::query_scalar(
        "SELECT message.segments FROM game_message message
         LEFT JOIN game_job source ON source.account_id=message.account_id AND source.role_id=message.role_id
             AND source.turn_request_id=message.request_id AND source.kind='chat' AND source.state='succeeded'
         LEFT JOIN game_fact fact ON fact.account_id=source.account_id AND fact.role_id=source.role_id AND fact.fact_id=source.job_id
         WHERE message.account_id=$1 AND message.role_id=$2 AND message.speaker='player'
           AND coalesce(NOT fact.forgotten AND fact.revision=1,true)
           AND ($3::uuid IS NULL OR message.cursor <= (SELECT cursor FROM game_message current
             WHERE current.account_id=$1 AND current.role_id=$2 AND current.request_id=$3 AND current.speaker='player'))
         ORDER BY message.cursor DESC LIMIT 2",
    ).bind(&job.scope.account_id).bind(job.scope.role_id)
        .bind((job.kind == "chat").then(|| job.turn_request_id())).fetch_all(pool).await?;
    let text = |index: usize| history.get(index).map(crate::worker::format_segments).unwrap_or_default();
    let current = if job.kind == "chat" {
        text(0)
    } else {
        format!(
            "{} {}",
            job.payload["experience"]
                .as_str()
                .or_else(|| job.payload["block"]["activity"].as_str())
                .unwrap_or_default(),
            text(0)
        )
    };
    let query = query(&clip(&current, 1000), &text(1), today);
    let mut sources = sources(pool, &job.scope, today, query.day, enhanced, mode).await?;
    let (vector, vector_failure) = if mode.uses_vector(&query, &sources) {
        match search_vector(pool, platform, job, &query.text, &mut sources, epoch).await {
            Ok(VectorLookup::Found(model, values)) => (Some((model, values)), None),
            Ok(VectorLookup::Failed(reason)) => (None, Some(reason)),
            Err(error) => {
                if let StoreError::Database(error) = &error {
                    crate::metrics::database_error(error);
                }
                (None, Some("model_failed"))
            }
        }
    } else {
        (None, None)
    };
    let selected = ranked(
        &query,
        &sources,
        vector
            .as_ref()
            .map(|(model, values)| (model.as_str(), values.as_slice())),
        mode,
        if enhanced { 8 } else { 4 },
    );
    let mut source_versions = Vec::new();
    let evidence: Vec<_> = selected.into_iter().map(|index| {
        let source = &sources[index];
        for version in source.source_versions.as_array().into_iter().flatten() {
            if !source_versions.contains(version) {
                source_versions.push(version.clone());
            }
        }
        json!({"source":source.source_key,"type":source.kind,"day":source.day,"revision":source.source_revision,
            "text":clip(&source.text, if enhanced {900} else {450})})
    }).collect();
    let day_plan = match query.day.filter(|day| *day <= today) {
        Some(day) => planning::day_plan(pool, &job.scope, day).await?,
        None => None,
    };
    let outcome = (enhanced && job.kind == "chat").then(|| {
        if !evidence.is_empty() || day_plan.is_some() {
            "ready"
        } else {
            vector_failure.unwrap_or("no_material")
        }
    });
    Ok(Some(Retrieved {
        outcome,
        epoch,
        value: json!({"evidence":evidence,"visible_day_plan":day_plan}),
        source_versions,
    }))
}

pub async fn corrections(
    db: &mut PgConnection,
    scope: &JobScope,
) -> Result<Vec<(String, Value)>, crate::postgres::Error> {
    crate::postgres::query_as(
        "SELECT left(body->>'player_confirmed_correction', 650),
                jsonb_build_object('id',fact_id,'revision',revision) FROM game_fact
         WHERE account_id=$1 AND role_id=$2 AND NOT forgotten AND body ? 'player_confirmed_correction'
         ORDER BY created_at DESC, fact_id LIMIT 8",
    ).bind(&scope.account_id).bind(scope.role_id).fetch_all(db).await
}

pub async fn remove_role_vectors(
    db: &mut PgConnection,
    scope: &JobScope,
) -> Result<(), crate::postgres::Error> {
    crate::postgres::query("DELETE FROM game_recall_vector WHERE account_id=$1 AND role_id=$2")
        .bind(&scope.account_id)
        .bind(scope.role_id)
        .execute(db)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(text: &str, day: Date, values: [f32; 2]) -> Source {
        Source {
            source_key: text.into(),
            source_revision: "1".into(),
            day,
            text: text.into(),
            kind: "life".into(),
            source_versions: json!([]),
            embedding_model: Some("model".into()),
            embedding: Some(values.to_vec()),
        }
    }

    #[test]
    fn embedding_request_preserves_source_indices_and_utf8_byte_budget() {
        let day = Date::constant(2026, 1, 2);
        for pattern in 0u16..512 {
            for text in ["x", "雪", "🦊"] {
                let sources: Vec<_> = (0..9)
                    .map(|i| {
                        let mut source = item(&text.repeat(2000 - i), day, [1.0, 0.0]);
                        if pattern & (1 << i) == 0 {
                            source.embedding = None;
                        }
                        source
                    })
                    .collect();
                let (inputs, indices) = vector_request(&text.repeat(1200), &sources);
                assert_eq!(inputs[0], text.repeat(1000));
                assert!(inputs.iter().map(String::len).sum::<usize>() <= 32768);
                assert_eq!(inputs.len(), indices.len() + 1);
                let mut remaining = 32768 - inputs[0].len();
                let expected: Vec<_> = (0..9)
                    .filter(|i| pattern & (1 << i) == 0)
                    .take(7)
                    .filter(|i| {
                        let size = sources[*i].text.len();
                        if size > remaining {
                            return false;
                        }
                        remaining -= size;
                        true
                    })
                    .collect();
                assert_eq!(indices, expected);
                for (input, i) in inputs.iter().skip(1).zip(indices) {
                    assert_eq!(input, &sources[i].text);
                }
            }
        }
    }

    #[test]
    fn only_rankable_batches_with_matching_count_and_dimensions_are_cached() {
        for count in 1..=8 {
            for dimension in [0, 1, 8, 8192, 8193] {
                let good = vec![vec![1.0f32; dimension]; count];
                let body = json!({"model":"model", "vectors":good});
                assert_eq!(
                    VectorBatch::read(body.clone(), count).is_some(),
                    (1..=8192).contains(&dimension)
                );
                assert!(VectorBatch::read(body, count + 1).is_none());
            }
            for invalid in [0.0f32, 1e-38, 1e38] {
                for position in 0..count {
                    let mut vectors = vec![vec![1.0f32]; count];
                    vectors[position][0] = invalid;
                    assert!(
                        VectorBatch::read(json!({"model":"m","vectors":vectors}), count).is_none()
                    );
                }
            }
        }
        for input in [
            json!({"model":" ", "vectors":[[1]]}),
            json!({"model":"m","vectors":[]}),
            json!({"model":"m", "vectors":[[1],[1,2]]}),
        ] {
            assert!(VectorBatch::read(input, 2).is_none());
        }
    }

    #[test]
    fn books_dates_and_references_take_distinct_paths() {
        let today = Date::new(2026, 12, 31).unwrap();
        let sources = [
            item("陪她到书店选《蓝色的黄昏》", today, [0.0, 1.0]),
            item("在文具铺挑了水彩本", today.yesterday().unwrap(), [1.0, 0.0]),
        ];
        let exact = query("你上次推荐的那本《蓝色的黄昏》", "前一场去书店", today);
        assert!(exact.text.contains("前一场去书店"));
        assert_eq!(ranked(&exact, &sources, None, RecallMode::Hybrid, 1), [0]);
        assert_eq!(
            ranked(
                &query("画材店", "", today),
                &sources,
                Some(("model", &[1.0, 0.0])),
                RecallMode::Hybrid,
                1
            ),
            [1]
        );
        assert_eq!(
            ranked(
                &query("昨天有约吗", "", today),
                &sources,
                Some(("model", &[0.0, 1.0])),
                RecallMode::Hybrid,
                1
            ),
            [1]
        );
    }

    #[test]
    fn fusion_prefers_a_source_supported_by_both_rankings() {
        let today = Date::new(2026, 12, 31).unwrap();
        let query = query("云杉书店的晚间约定", "", today);
        let sources = [
            item("今晚在家整理盆栽", today, [0.0, 1.0]),
            item("云杉书店的晚间约定，标题来自店铺公告", today, [0.0, 1.0]),
            item("和她说好晚间去云杉书店翻画册", today, [0.8, 0.2]),
            item("在咖啡馆讨论了晚上如何碰面", today, [1.0, 0.0]),
        ];
        let recent_first = 0;
        let keywords_first = ranked(&query, &sources, None, RecallMode::Hybrid, 1)[0];
        let semantics_first = 3;
        let alternating_first_pair = [keywords_first, semantics_first];
        assert_eq!(keywords_first, 1);
        assert_ne!(recent_first, 2);
        assert!(!alternating_first_pair.contains(&2));
        assert_eq!(
            ranked(
                &query,
                &sources,
                Some(("model", &[1.0, 0.0])),
                RecallMode::Hybrid,
                1
            ),
            [2]
        );
    }
    #[test]
    fn modes_distinguish_keyword_and_vector_evidence() {
        let today = Date::new(2026, 12, 31).unwrap();
        let search = query("orchid", "", today);
        let sources = [
            item("orchid", today, [0.0, 1.0]),
            item("unrelated", today, [1.0, 0.0]),
        ];
        let vector = Some(("model", &[1.0, 0.0][..]));
        assert!(!RecallMode::FullText.uses_vector(&search, &sources));
        assert_eq!(
            ranked(&search, &sources, vector, RecallMode::FullText, 2),
            [0]
        );
        assert!(ranked(&search, &sources, None, RecallMode::Semantic, 2).is_empty());
        assert_eq!(
            ranked(&search, &sources, vector, RecallMode::Semantic, 2),
            [1]
        );
        assert_eq!(
            ranked(&search, &sources, vector, RecallMode::Hybrid, 2),
            [0, 1]
        );
        assert_eq!(ranked(&search, &sources, None, RecallMode::Hybrid, 2), [0]);

        let dated = query("今天 orchid", "", today);
        assert!(RecallMode::Semantic.uses_vector(&dated, &sources));
        assert!(!RecallMode::Hybrid.uses_vector(&dated, &sources));
        assert_eq!(
            ranked(&dated, &sources, vector, RecallMode::Semantic, 2),
            [1]
        );
    }
}
