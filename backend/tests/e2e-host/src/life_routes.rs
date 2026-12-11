use super::{blocking, success, ApiError, ApiResult, Host, JsonPayload, RoleScope};
use axum::{
    extract::{rejection::QueryRejection, Query, State},
    http::StatusCode,
};
use serde::Deserialize;
use t2_core::{life, DomainResult, T2Error};

#[derive(Deserialize)]
pub(super) struct CalendarScope {
    role_id: i64,
    month: String,
}

impl CalendarScope {
    fn month_start(&self) -> DomainResult<jiff::civil::Date> {
        jiff::civil::Date::strptime("%Y-%m-%d", &format!("{}-01", self.month))
            .map_err(|_| T2Error::Validation("invalid month".into()))
    }
}

pub(super) async fn calendar(
    State(host): State<Host>,
    query: Result<Query<CalendarScope>, QueryRejection>,
) -> ApiResult {
    let Query(scope) = query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            let month = scope.month_start()?;
            account.db.read(&account.gate, &account.stamp, |conn| {
                life::calendar_month(
                    conn,
                    account.scope.user_id(),
                    scope.role_id,
                    month,
                    jiff::Timestamp::now(),
                )
            })
        })
        .await?,
    ))
}

pub(super) async fn today(
    State(host): State<Host>,
    query: Result<Query<RoleScope>, QueryRejection>,
) -> ApiResult {
    let Query(scope) = query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                life::today_schedule(
                    conn,
                    account.scope.user_id(),
                    scope.role_id,
                    jiff::Timestamp::now(),
                )
            })
        })
        .await?,
    ))
}

pub(super) async fn ensure_calendar(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let scope =
        CalendarScope::deserialize(&input).map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            let month = scope.month_start()?;
            let owner = account.scope.user_id();
            let now = jiff::Timestamp::now();
            account.db.write(&account.gate, &account.stamp, |tx| {
                life::ensure_current_month_calendar(
                    tx,
                    owner,
                    scope.role_id,
                    month,
                    t2_core::runtime::clock::ClockSample::at(now),
                )
            })
        })
        .await?,
    ))
}

#[derive(Deserialize)]
pub(super) struct DayScope {
    role_id: i64,
    date: jiff::civil::Date,
}

pub(super) async fn day(State(host): State<Host>, Query(scope): Query<DayScope>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                life::calendar_day(
                    conn,
                    account.scope.user_id(),
                    scope.role_id,
                    scope.date,
                    jiff::Timestamp::now(),
                )
            })
        })
        .await?,
    ))
}

pub(super) async fn ensure_today(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let role = super::dev_routes::id(&input, "role_id")?;
    Ok(success(
        blocking(host, move |account| {
            account.db.write(&account.gate, &account.stamp, |tx| {
                life::ensure_today_schedule(
                    tx,
                    account.scope.user_id(),
                    role,
                    t2_core::runtime::clock::ClockSample::at(jiff::Timestamp::now()),
                )
            })
        })
        .await?,
    ))
}
