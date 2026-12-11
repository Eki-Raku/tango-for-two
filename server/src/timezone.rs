use std::{collections::HashMap, time::Duration};

use serde_json::json;

use crate::{
    api::App,
    platform::{Identity, PlayerClock},
    postgres::{PgConnection, PgExecutor, PgPool},
    runtime::Lane,
    store::{JobScope, StoreError},
};

const BATCH: i64 = 96;

async fn apply<'db>(
    db: impl PgExecutor<'db>,
    accounts: &[String],
    clocks: Vec<Option<&PlayerClock>>,
    scheduled: bool,
    contact: Option<(&JobScope, i32)>,
) -> Result<(), crate::postgres::Error> {
    let clocks: Vec<_> = clocks
        .into_iter()
        .map(|clock| {
            clock.filter(|clock| {
                clock.revision > 0
                    && clock.timezone.len() <= 64
                    && jiff::tz::TimeZone::get(&clock.timezone).is_ok()
            })
        })
        .collect();
    let zones: Vec<_> = clocks
        .iter()
        .map(|clock| clock.map(|clock| clock.timezone.as_str()))
        .collect();
    let versions: Vec<_> = clocks
        .iter()
        .map(|clock| clock.map(|clock| clock.revision))
        .collect();

    // Evaluate the source revision and the current intent under the update lock.
    // A slow authority read cannot rewind a newer clock or change a fixed role.
    crate::postgres::query(
        "UPDATE game_role AS role SET
             player_timezone_checked_at=now(),
             player_timezone_revision=CASE WHEN zone.name IS NOT NULL
                  THEN greatest(role.player_timezone_revision,input.checked_revision) ELSE role.player_timezone_revision END,
             player_timezone=CASE WHEN input.checked_revision>=role.player_timezone_revision
                  THEN coalesce(zone.name,role.player_timezone) ELSE role.player_timezone END,
             timezone=CASE WHEN role.follows_player_timezone AND input.checked_revision>=role.player_timezone_revision
                  THEN coalesce(zone.name,role.timezone) ELSE role.timezone END,
             next_life_at=CASE WHEN role.follows_player_timezone AND input.checked_revision>=role.player_timezone_revision
                  AND zone.name<>role.timezone THEN least(role.next_life_at,now()) ELSE role.next_life_at END
         FROM unnest($1::text[],$2::text[],$3::bigint[]) AS input(account_id,zone_name,checked_revision)
         LEFT JOIN pg_timezone_names AS zone ON zone.name=input.zone_name
         WHERE role.account_id=input.account_id AND role.archived_at IS NULL
           AND CASE WHEN $5::uuid IS NULL THEN role.native_shared
                    ELSE role.role_id=$5 AND role.grant_revision=$6 END
           AND CASE WHEN $4 THEN role.follows_player_timezone AND role.background_enabled
                          AND (role.player_timezone_checked_at IS NULL
                               OR role.player_timezone_checked_at <= now()-interval '30 seconds')
                    ELSE zone.name IS NOT NULL AND input.checked_revision > role.player_timezone_revision END",
    )
    .bind(accounts)
    .bind(zones)
    .bind(versions)
    .bind(scheduled)
    .bind(contact.map(|(scope, _)| scope.role_id))
    .bind(contact.map(|(_, grant)| grant))
    .execute(db)
    .await?;
    Ok(())
}

pub(crate) async fn apply_identity(
    pool: &PgPool,
    identity: &Identity,
) -> Result<(), crate::postgres::Error> {
    // Most page reads already have this clock. Avoid resolving the PostgreSQL
    // timezone catalog or taking write locks unless a live role needs the revision.
    let behind: bool = crate::postgres::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM game_role WHERE account_id=$1 AND native_shared
             AND archived_at IS NULL AND player_timezone_revision<$2)",
    )
    .bind(&identity.account_id)
    .bind(identity.player_clock.revision)
    .fetch_one(pool)
    .await?;
    if !behind {
        return Ok(());
    }
    apply(
        pool,
        std::slice::from_ref(&identity.account_id),
        vec![Some(&identity.player_clock)],
        false,
        None,
    )
    .await
}

pub(crate) async fn apply_contact(
    db: &mut PgConnection,
    scope: &JobScope,
    grant: i32,
    clock: &PlayerClock,
) -> Result<(), StoreError> {
    apply(
        db,
        std::slice::from_ref(&scope.account_id),
        vec![Some(clock)],
        false,
        Some((scope, grant)),
    )
    .await?;
    Ok(())
}

async fn refresh(app: &App) -> Result<(), String> {
    let mut accounts: Vec<String> = crate::postgres::query_scalar(
        "SELECT account_id FROM game_role WHERE native_shared AND follows_player_timezone
           AND background_enabled AND archived_at IS NULL
           AND (player_timezone_checked_at IS NULL OR player_timezone_checked_at <= now()-interval '30 seconds')
         ORDER BY player_timezone_checked_at NULLS FIRST,account_id,role_id LIMIT $1",
    )
    .bind(BATCH)
    .fetch_all(&app.pool)
    .await
    .map_err(|error| StoreError::from(error).code().into_owned())?;
    accounts.sort_unstable();
    accounts.dedup();
    if accounts.is_empty() {
        return Ok(());
    }
    let clocks: HashMap<String, PlayerClock> = app
        .platform
        .player_timezones(&accounts)
        .await
        .map_err(|err| {
            err.status.map_or_else(
                || "authority_unavailable".into(),
                |status| status.as_u16().to_string(),
            )
        })?;
    let values = accounts.iter().map(|account| clocks.get(account)).collect();
    apply(&app.pool, &accounts, values, true, None)
        .await
        .map_err(|error| StoreError::from(error).code().into_owned())
}

pub async fn run(app: App, lane: Lane) {
    let mut pause = Duration::from_secs(10);
    while !app.runtime.is_stopping() {
        let result = tokio::select! {
            _ = app.runtime.stopping() => break,
            result = refresh(&app) => result,
        };
        pause = match result {
            Ok(()) => Duration::from_secs(10),
            Err(err) => {
                eprintln!(
                    "{}",
                    json!({"event":"player_timezones_unavailable","error":err})
                );
                (pause * 2).min(Duration::from_secs(120))
            }
        };
        lane.tick();
        app.runtime.pause(pause).await;
    }
}
