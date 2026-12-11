use crate::postgres::{PgPool, Row};
use jiff_sqlx::ToSqlx;
use serde_json::Value;
use uuid::Uuid;

const SCHEMA_VERSION: i32 = 4;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("PostgreSQL 操作失败")]
    Database(#[from] crate::postgres::Error),
    #[error("玩法数据库结构版本不受支持")]
    Schema,
    #[error("同一请求号对应了不同内容")]
    Conflict,
}

impl StoreError {
    pub fn code(&self) -> std::borrow::Cow<'_, str> {
        match self {
            Self::Database(error) => error
                .as_database_error()
                .and_then(|database| database.code())
                .unwrap_or("database_io".into()),
            Self::Schema => "schema_version".into(),
            Self::Conflict => "request_conflict".into(),
        }
    }
}

pub async fn initialize(pool: &PgPool) -> Result<(), StoreError> {
    let mut transaction = pool.begin().await?;
    crate::postgres::query("SELECT pg_advisory_xact_lock(196278016)")
        .execute(&mut *transaction)
        .await?;
    let initialized: bool =
        crate::postgres::query_scalar("SELECT to_regclass('game_schema') IS NOT NULL")
            .fetch_one(&mut *transaction)
            .await?;
    if !initialized {
        crate::postgres::raw_sql(include_str!("schema.sql"))
            .execute(&mut *transaction)
            .await?;
    }
    let version: i32 = crate::postgres::query_scalar("SELECT version FROM game_schema")
        .fetch_one(&mut *transaction)
        .await?;
    if version != SCHEMA_VERSION {
        return Err(StoreError::Schema);
    }
    crate::postgres::raw_sql(include_str!("search_schema.sql"))
        .execute(&mut *transaction)
        .await?;
    crate::postgres::raw_sql(include_str!("changes_schema.sql"))
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(())
}

pub async fn ready(pool: &PgPool) -> Result<(), StoreError> {
    let version: i32 = crate::postgres::query_scalar(
        "SELECT version FROM game_schema WHERE to_regclass('game_recall_vector') IS NOT NULL
            AND to_regclass('game_account_recall') IS NOT NULL
            AND to_regclass('game_timeline_version') IS NOT NULL
            AND to_regclass('game_shared_role') IS NOT NULL
            AND to_regclass('game_role_reference') IS NOT NULL
            AND to_regclass('game_device_task') IS NOT NULL
            AND to_regclass('game_deleted_role') IS NOT NULL
            AND to_regclass('game_sticker') IS NOT NULL
            AND to_regclass('game_sticker_revision') IS NOT NULL
            AND to_regclass('game_sticker_release') IS NOT NULL
            AND to_regclass('game_message_attachment') IS NOT NULL
            AND to_regclass('game_recall_outcome') IS NOT NULL
            AND to_regclass('game_role_card_import') IS NOT NULL
            AND to_regclass('game_sticker_account_digest') IS NOT NULL
            AND to_regclass('game_sticker_role_digest') IS NOT NULL
            AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game_role'::regclass
                        AND tgname='t2_game_intimacy_irreversible' AND tgenabled<>'D')
            AND (SELECT count(*) FROM pg_attribute WHERE attrelid='game_role'::regclass AND NOT attisdropped
                 AND attname IN ('allow_intimate_relationship','boundary_version','sharing_enabled','capability_revision'))=4
            AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='game_message'::regclass
                        AND conname='game_message_reply_complete')",
    )
    .fetch_one(pool)
    .await?;
    if version != SCHEMA_VERSION {
        return Err(StoreError::Schema);
    }
    Ok(())
}

/// Delivery-only jobs have no timeline or stored result dependencies. Their
/// request identifiers are issued by the transaction creating the notification.
pub async fn prune_terminal_push_jobs(pool: &PgPool) -> Result<u64, StoreError> {
    Ok(crate::postgres::query(
        "WITH expired AS (
             SELECT job_id FROM game_job WHERE kind='push' AND state IN ('succeeded','failed')
               AND reconcile_until IS NULL AND finished_at < now() - interval '30 days'
             ORDER BY finished_at,job_id LIMIT 128 FOR UPDATE SKIP LOCKED
         ) DELETE FROM game_job job USING expired WHERE job.job_id=expired.job_id",
    )
    .execute(pool)
    .await?
    .rows_affected())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JobScope {
    pub account_id: String,
    pub role_id: Uuid,
}

#[derive(Debug)]
pub struct Job {
    pub job_id: Uuid,
    pub scope: JobScope,
    pub kind: String,
    pub request_id: Uuid,
    pub turn_request_id: Option<Uuid>,
    pub payload: Value,
    pub grant_revision: i32,
    pub lease_id: Uuid,
    pub lease_count: i32,
    pub created_at: jiff::Timestamp,
    pub queued_ms: i64,
    pub model_dispatched: bool,
    pub reconciling: bool,
}

impl Job {
    pub fn turn_request_id(&self) -> Uuid {
        self.turn_request_id.unwrap_or(self.request_id)
    }
}

const MAX_ATTEMPTS: i32 = 32;
const MAX_JOB_AGE_SECONDS: i32 = 15 * 60;

pub async fn enqueue(
    connection: &mut crate::postgres::PgConnection,
    scope: &JobScope,
    kind: &str,
    request_id: Uuid,
    payload: &Value,
) -> Result<Uuid, StoreError> {
    let candidate = Uuid::new_v4();
    let inserted = crate::postgres::query_scalar(
        "INSERT INTO game_job (job_id, account_id, role_id, kind, request_id, payload, payload_hash, grant_revision, turn_request_id)
         SELECT $1, $2, $3, $4, $5, $6, sha256(convert_to($6::jsonb::text,'UTF8')), grant_revision,
                CASE WHEN $4='chat' THEN coalesce(($6::jsonb->>'turn_request_id')::uuid, $5) END FROM game_role
         WHERE account_id = $2 AND role_id = $3 AND archived_at IS NULL
         ON CONFLICT (account_id, role_id, kind, request_id) DO NOTHING
         RETURNING job_id",
    )
    .bind(candidate)
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(kind)
    .bind(request_id)
    .bind(payload)
    .fetch_optional(&mut *connection)
    .await?;
    if let Some(job_id) = inserted {
        return Ok(job_id);
    }

    let existing = crate::postgres::query(
        "SELECT job_id, payload_hash = sha256(convert_to($5::jsonb::text,'UTF8')) AS same_input FROM game_job
         WHERE account_id = $1 AND role_id = $2 AND kind = $3 AND request_id = $4",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(kind)
    .bind(request_id)
    .bind(payload)
    .fetch_one(&mut *connection)
    .await?;
    if !existing.try_get::<bool, _>("same_input")? {
        return Err(StoreError::Conflict);
    }
    Ok(existing.try_get("job_id")?)
}

pub async fn claim(
    pool: &PgPool,
    kinds: &[&str],
    lease_seconds: i32,
    lease_id: Uuid,
) -> Result<Option<Job>, StoreError> {
    let mut tx = pool.begin().await?;
    crate::postgres::query(
        "WITH exhausted AS (
            SELECT job_id FROM game_job
            WHERE kind=ANY($1)
              AND ((reconcile_until IS NULL AND (state='queued' OR (state='leased' AND lease_until<=now()))
                    AND (lease_count >= $2 OR coalesce(CASE WHEN kind='contact' THEN
                         to_timestamp((payload->>'expires_at')::bigint) END,created_at + make_interval(secs => $3::int)) <= now()))
                OR (reconcile_until <= now() AND (state='uncertain' OR state='leased' AND lease_until<=now())))
            ORDER BY created_at, job_id LIMIT 64 FOR UPDATE SKIP LOCKED
         )
         UPDATE game_job AS job SET
            state=CASE WHEN kind='contact' THEN 'succeeded'
                       WHEN model_dispatched_at IS NOT NULL OR kind='push' THEN 'uncertain' ELSE 'failed' END,
            result=CASE WHEN kind='contact' THEN jsonb_build_object('contact','expired')
                   ELSE jsonb_build_object('reason',CASE WHEN reconcile_until IS NOT NULL THEN 'receipt_unknown'
                        WHEN lease_count >= $2 THEN 'attempt_limit' ELSE 'job_expired' END) END,
            reconcile_until=CASE WHEN kind<>'contact' AND model_dispatched_at IS NOT NULL AND reconcile_until IS NULL
                THEN now() + interval '15 minutes' END,
            model_payload=CASE WHEN kind<>'contact' AND model_dispatched_at IS NOT NULL AND reconcile_until IS NULL THEN model_payload END,
            payload=CASE WHEN kind<>'contact' AND model_dispatched_at IS NOT NULL AND reconcile_until IS NULL THEN payload
                         ELSE compact_game_job_input(payload) END,
            run_after=now() + interval '5 seconds',
            lease_id=NULL, lease_until=NULL, finished_at=now()
         FROM exhausted WHERE job.job_id=exhausted.job_id",
    )
    .bind(kinds)
    .bind(MAX_ATTEMPTS)
    .bind(MAX_JOB_AGE_SECONDS)
    .execute(&mut *tx)
    .await?;
    let row = crate::postgres::query(
        "WITH due AS (
             SELECT pending.job_id FROM game_job pending
             WHERE kind = ANY($1)
               AND ((reconcile_until IS NULL AND lease_count < $4
                    AND coalesce(CASE WHEN kind='contact' THEN to_timestamp((payload->>'expires_at')::bigint) END,
                        created_at + make_interval(secs => $5::int)) > now()
                    AND ((state = 'queued' AND run_after <= now()) OR (state = 'leased' AND lease_until <= now())))
                  OR (reconcile_until > now()
                    AND ((state = 'uncertain' AND run_after <= now()) OR (state = 'leased' AND lease_until <= now()))))
               AND pending.device_chat_session IS NULL
               AND (pending.kind <> 'chat' OR pending.reconcile_until IS NOT NULL OR NOT EXISTS (
                    SELECT 1 FROM game_job earlier
                    WHERE earlier.account_id = pending.account_id AND earlier.role_id = pending.role_id
                    AND earlier.kind = 'chat' AND earlier.state IN ('queued', 'leased')
                    AND earlier.reconcile_until IS NULL
                    AND (earlier.created_at, earlier.job_id) < (pending.created_at, pending.job_id)
               ))
             ORDER BY run_after, job_id LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE game_job AS job
         SET state = 'leased', lease_id = $2, last_claimed_at=now(),
             lease_until = now() + make_interval(secs => $3::integer), lease_count = lease_count + 1
         FROM due WHERE job.job_id = due.job_id
         RETURNING job.job_id, account_id, role_id, kind, request_id, turn_request_id, payload, grant_revision, lease_count,
            model_dispatched_at IS NOT NULL AS model_dispatched, reconcile_until IS NOT NULL AS reconciling,
            created_at, greatest(0,extract(epoch FROM now()-run_after)*1000)::bigint AS queued_ms",
    )
    .bind(kinds)
    .bind(lease_id)
    .bind(lease_seconds)
    .bind(MAX_ATTEMPTS)
    .bind(MAX_JOB_AGE_SECONDS)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    row.map(|row| {
        Ok(Job {
            job_id: row.try_get("job_id")?,
            scope: JobScope {
                account_id: row.try_get("account_id")?,
                role_id: row.try_get("role_id")?,
            },
            kind: row.try_get("kind")?,
            request_id: row.try_get("request_id")?,
            turn_request_id: row.try_get("turn_request_id")?,
            payload: row.try_get("payload")?,
            grant_revision: row.try_get("grant_revision")?,
            lease_id,
            lease_count: row.try_get("lease_count")?,
            created_at: row
                .try_get::<jiff_sqlx::Timestamp, _>("created_at")?
                .to_jiff(),
            queued_ms: row.try_get("queued_ms")?,
            model_dispatched: row.try_get("model_dispatched")?,
            reconciling: row.try_get("reconciling")?,
        })
    })
    .transpose()
}

pub async fn release_lease(pool: &PgPool, lease: Uuid) -> Result<(), StoreError> {
    crate::postgres::query(
        "UPDATE game_job SET state=CASE WHEN reconcile_until IS NULL THEN 'queued' ELSE 'uncertain' END,
            lease_id=NULL, lease_until=NULL, run_after=now()
         WHERE lease_id=$1 AND state='leased'",
    )
    .bind(lease)
    .execute(pool)
    .await?;
    Ok(())
}

pub enum Outcome {
    Completed(Value),
    Failed(&'static str),
    Uncertain(&'static str),
    AwaitReceipt,
    Retry,
}

pub async fn mark_dispatch(pool: &PgPool, job: &Job, started: bool) -> Result<bool, StoreError> {
    let updated = crate::postgres::query(
        "UPDATE game_job SET model_dispatched_at=CASE WHEN $3 THEN now() ELSE NULL END
         WHERE job_id=$1 AND lease_id=$2 AND state='leased' AND lease_until>now()
           AND (model_dispatched_at IS NULL) = $3",
    )
    .bind(job.job_id)
    .bind(job.lease_id)
    .bind(started)
    .execute(pool)
    .await?;
    Ok(updated.rows_affected() == 1)
}

pub async fn defer(
    db: &mut crate::postgres::PgConnection,
    job: &Job,
    when: jiff::Timestamp,
    reason: &str,
) -> Result<(), StoreError> {
    crate::postgres::query(
        "UPDATE game_job SET state='queued',run_after=$3,result=jsonb_build_object('waiting_for',$4::text),
                lease_id=NULL,lease_until=NULL,reconcile_until=NULL,finished_at=NULL
         WHERE job_id=$1 AND lease_id=$2 AND state='leased' AND lease_until>now()",
    ).bind(job.job_id).bind(job.lease_id).bind(when.to_sqlx()).bind(reason).execute(db).await?;
    Ok(())
}

pub async fn erase_fact_inputs(
    db: &mut crate::postgres::PgConnection,
    scope: &JobScope,
    facts: &[Uuid],
) -> Result<(), sqlx_core::Error> {
    crate::postgres::query(
        "UPDATE game_job job SET payload=compact_game_job_input(payload), model_payload=NULL,
             state=CASE WHEN state IN ('queued','leased','uncertain') THEN 'failed' ELSE state END,
             result=CASE WHEN state IN ('queued','leased','uncertain')
                          THEN jsonb_build_object('reason','source_changed') ELSE result END,
             lease_id=NULL,lease_until=NULL,reconcile_until=NULL,finished_at=coalesce(finished_at,now())
         WHERE account_id=$1 AND role_id=$2 AND (
            job_id=ANY($3) OR (payload->>'fact_id')::uuid=ANY($3)
            OR EXISTS(SELECT 1 FROM jsonb_array_elements(
                coalesce(model_payload->'context_sources','[]') || coalesce(model_payload->'source_versions','[]')
                || coalesce(payload->'source_versions','[]')) ref WHERE (ref->>'id')::uuid=ANY($3)))",
    ).bind(&scope.account_id).bind(scope.role_id).bind(facts).execute(db).await?;
    Ok(())
}

/// 先锁定有效租约，调用方可在同一事务内写入消息或其他业务事实。
pub async fn finish(
    connection: &mut crate::postgres::PgConnection,
    job: &Job,
    outcome: Outcome,
) -> Result<bool, StoreError> {
    let await_receipt = matches!(outcome, Outcome::AwaitReceipt);
    let (state, result) = match outcome {
        Outcome::Completed(value) => ("succeeded", Some(value)),
        Outcome::Failed(reason) => ("failed", Some(serde_json::json!({ "reason": reason }))),
        Outcome::Uncertain(reason) => ("uncertain", Some(serde_json::json!({ "reason": reason }))),
        Outcome::AwaitReceipt => (
            "uncertain",
            Some(serde_json::json!({ "reason": "checking_receipt" })),
        ),
        Outcome::Retry => ("queued", None),
    };
    let result = crate::postgres::query(
        "UPDATE game_job SET
             state = CASE WHEN $3='queued' AND reconcile_until IS NOT NULL THEN 'uncertain' ELSE $3 END,
             result = CASE WHEN $3='queued' AND reconcile_until IS NOT NULL THEN result ELSE $4 END,
             model_payload = CASE WHEN $3='queued' OR $5 AND model_dispatched_at IS NOT NULL THEN model_payload END,
             payload = CASE WHEN $3='queued' OR $5 AND model_dispatched_at IS NOT NULL THEN payload
                            ELSE compact_game_job_input(payload) END,
             lease_id = NULL, lease_until = NULL,
             reconcile_until = CASE WHEN $5 AND model_dispatched_at IS NOT NULL
                    THEN coalesce(reconcile_until, now() + interval '15 minutes')
                    WHEN $3='queued' THEN reconcile_until ELSE NULL END,
             finished_at = CASE WHEN $3='queued' AND reconcile_until IS NULL THEN NULL ELSE now() END,
             run_after = CASE WHEN reconcile_until IS NOT NULL THEN now() + interval '25 seconds'
                              WHEN $3 IN ('queued','uncertain') THEN now() + interval '5 seconds' ELSE run_after END
         WHERE job_id = $1 AND lease_id = $2 AND state = 'leased' AND lease_until > now()",
    )
    .bind(job.job_id)
    .bind(job.lease_id)
    .bind(state)
    .bind(result)
    .bind(await_receipt)
    .execute(&mut *connection)
    .await?;
    let updated = result.rows_affected() == 1;
    if updated
        && matches!(job.kind.as_str(), "contact" | "life")
        && matches!(state, "succeeded" | "failed")
    {
        crate::postgres::query(
            "UPDATE game_role SET capability_revision=capability_revision+1
            WHERE account_id=$1 AND role_id=$2 AND native_shared",
        )
        .bind(&job.scope.account_id)
        .bind(job.scope.role_id)
        .execute(&mut *connection)
        .await?;
    }
    if updated && job.kind == "chat" && state != "queued" {
        crate::postgres::query(
            "UPDATE game_job SET run_after=least(run_after,now()) WHERE account_id=$1 AND role_id=$2
              AND kind='contact' AND state='queued' AND result->>'waiting_for'='player_reply_pending'",
        ).bind(&job.scope.account_id).bind(job.scope.role_id).execute(connection).await?;
    }
    Ok(updated)
}
