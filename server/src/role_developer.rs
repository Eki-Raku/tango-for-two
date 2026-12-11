use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    postgres::{self, PgConnection, Row},
    store::JobScope,
};

use t2_rules::role_affect::{BASE_VALUES as BASE, DEFAULT_DELTAS, DIMENSIONS as DIMS};

const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "invalid_developer_adjustment");
const CONFLICT: ApiError = ApiError(StatusCode::CONFLICT, "developer_settings_changed");

fn baseline(profile: &Value) -> Value {
    Value::Object(
        DIMS.into_iter()
            .zip(BASE)
            .map(|(key, default)| {
                (
                    key.to_owned(),
                    json!(profile["base_values"][key].as_f64().unwrap_or(default)),
                )
            })
            .collect(),
    )
}

fn default_events() -> Value {
    json!(DEFAULT_DELTAS.map(|(event, points)| {
        let mut row: Map<String, Value> = DIMS
            .into_iter()
            .zip(points)
            .map(|(key, value)| (key.into(), json!(value)))
            .collect();
        row.insert("delta_type".into(), json!(event));
        row
    }))
}

fn valid_point(input: &Value, delta: bool, partial: bool) -> bool {
    input.as_object().is_some_and(|point| {
        (partial && !point.is_empty() || point.len() == DIMS.len())
            && point.iter().all(|(key, value)| {
                let min = if delta {
                    -0.5
                } else if key == "valence" {
                    -1.0
                } else {
                    0.0
                };
                let max = if delta { 0.5 } else { 1.0 };
                DIMS.contains(&key.as_str())
                    && value
                        .as_f64()
                        .is_some_and(|value| (min..=max).contains(&value))
            })
    })
}

fn valid_deltas(value: &Value) -> bool {
    value.as_array().is_some_and(|items| {
        let mut seen = HashSet::new();
        items.len() == DEFAULT_DELTAS.len()
            && items.iter().all(|item| {
                let Some(event) = item["delta_type"].as_str() else {
                    return false;
                };
                let Some(mut point) = item.as_object().cloned() else {
                    return false;
                };
                point.remove("delta_type");
                DEFAULT_DELTAS.iter().any(|(key, _)| *key == event)
                    && seen.insert(event)
                    && valid_point(&Value::Object(point), true, false)
            })
    })
}

#[derive(Default)]
struct Settings {
    revision: i64,
    base: Option<Value>,
    deltas: Option<Value>,
    relation: Option<Value>,
}

impl Settings {
    async fn load(db: &mut PgConnection, scope: &JobScope) -> Result<Self, postgres::Error> {
        let row = postgres::query(
            "SELECT revision,base_values,event_deltas,relation_override FROM game_role_developer
             WHERE account_id=$1 AND role_id=$2",
        )
        .bind(&scope.account_id)
        .bind(scope.role_id)
        .fetch_optional(db)
        .await?;
        let Some(row) = row else {
            return Ok(Self::default());
        };
        Ok(Self {
            revision: row.try_get("revision")?,
            base: row.try_get("base_values")?,
            deltas: row.try_get("event_deltas")?,
            relation: row.try_get("relation_override")?,
        })
    }

    fn effective_relation(&self, profile: &Value) -> Value {
        let mut value = self.base.clone().unwrap_or_else(|| baseline(profile));
        if let Some(overrides) = self.relation.as_ref().and_then(Value::as_object) {
            for (key, point) in overrides {
                value[key] = point.clone()
            }
        }
        value
    }
}

pub(crate) async fn context(
    db: &mut PgConnection,
    scope: &JobScope,
    profile: &Value,
) -> Result<Option<Value>, postgres::Error> {
    let settings = Settings::load(db, scope).await?;
    Ok((settings.revision > 0).then(|| {
        let relation = settings.effective_relation(profile);
        let deltas: Vec<_> = settings
            .deltas
            .as_ref()
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|item| {
                DIMS.iter()
                    .any(|dim| item[dim].as_f64().is_some_and(|value| value != 0.0))
            })
            .collect();
        json!({"基础人格":settings.base.unwrap_or_else(||baseline(profile)),
               "当前关系数值":relation,"对应事件的反应增量":deltas})
    }))
}

pub(crate) async fn read(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, section)): Path<(Uuid, String)>,
) -> Result<Json<Value>, ApiError> {
    update_settings(app, headers, role, &section, None).await
}

pub(crate) async fn write(
    State(app): State<App>,
    headers: HeaderMap,
    Path((role, section)): Path<(Uuid, String)>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    update_settings(app, headers, role, &section, Some(input)).await
}

async fn update_settings(
    app: App,
    headers: HeaderMap,
    role: Uuid,
    section: &str,
    input: Option<Value>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["roles.view", "relationship.debug.manage"]).await?;
    let scope = JobScope {
        account_id: user.account_id,
        role_id: role,
    };
    let personality = match section {
        "personality" => true,
        "relationship" => false,
        _ => return Err(INVALID),
    };
    let mut tx = app.pool.begin().await?;
    let profile: Value = postgres::query_scalar(
        "SELECT profile FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
    ).bind(&scope.account_id).bind(role).fetch_optional(&mut *tx).await?
     .ok_or(ApiError(StatusCode::NOT_FOUND,"role_not_found"))?;
    let mut settings = Settings::load(&mut tx, &scope).await?;
    if let Some(input) = input {
        if input["revision"]
            .as_str()
            .and_then(|value| value.parse().ok())
            != Some(settings.revision)
        {
            return Err(CONFLICT);
        }
        if personality {
            match (input.get("base_point"), input.get("event_deltas")) {
                (Some(base), None) if valid_point(base, false, false) => {
                    settings.base = Some(base.clone())
                }
                (None, Some(events)) if valid_deltas(events) => {
                    settings.deltas = Some(events.clone())
                }
                _ => return Err(INVALID),
            }
        } else {
            let values = &input["values"];
            if !valid_point(values, false, true) {
                return Err(INVALID);
            }
            let stored = settings.relation.get_or_insert_with(|| json!({}));
            for (key, value) in values.as_object().unwrap() {
                stored[key] = value.clone()
            }
        }
        settings.revision += 1;
        postgres::query(
            "INSERT INTO game_role_developer(account_id,role_id,revision,base_values,event_deltas,relation_override)
             VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(account_id,role_id) DO UPDATE SET
             revision=excluded.revision,base_values=excluded.base_values,event_deltas=excluded.event_deltas,
             relation_override=excluded.relation_override",
        ).bind(&scope.account_id).bind(role).bind(settings.revision)
         .bind(&settings.base).bind(&settings.deltas).bind(&settings.relation).execute(&mut *tx).await?;
        crate::cognition::bump(&mut tx, &scope).await?;
    }
    let answer = if personality {
        json!({"debug_revision":settings.revision.to_string(),"event_deltas":settings.deltas.unwrap_or_else(default_events),
               "base_point":settings.base.unwrap_or_else(||baseline(&profile))})
    } else {
        json!({"revision":settings.revision.to_string(),"values":settings.effective_relation(&profile)})
    };
    tx.commit().await?;
    Ok(success(answer))
}
