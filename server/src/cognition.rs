use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::{
    api::{identity, success, valid_text, ApiError, App},
    postgres::{self, PgConnection, Row},
    store::JobScope,
};

const SECTIONS: &[&str] = &[
    "user_model",
    "shared_history",
    "relationship_model",
    "role_adaptations",
];
const NOT_FOUND: ApiError = ApiError(StatusCode::NOT_FOUND, "role_not_found");
const CONFLICT: ApiError = ApiError(StatusCode::CONFLICT, "cognition_changed");
const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "invalid_cognition_action");

fn safe_summary(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty() && value.chars().count() <= 240 && valid_text(value)).then_some(value)
}

pub(crate) async fn record(
    db: &mut PgConnection,
    scope: &JobScope,
    fact: Uuid,
    revision: i32,
    items: &Value,
) -> Result<(), postgres::Error> {
    let Some(items) = items.as_array() else {
        return Ok(());
    };
    for item in items.iter().take(4) {
        let Some(section) = item["section"]
            .as_str()
            .filter(|section| SECTIONS.contains(section))
        else {
            continue;
        };
        // The key is a short concept label, not the supplied value.
        let Some(key) = item["key"].as_str().filter(|key| {
            !key.is_empty()
                && key.len() <= 48
                && key
                    .bytes()
                    .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'_')
        }) else {
            continue;
        };
        let Some(summary) = item["summary"].as_str().and_then(safe_summary) else {
            continue;
        };
        let Some(private) = item["hypothesis"].as_bool() else {
            continue;
        };
        let item_id = Uuid::new_v5(
            &fact,
            format!("{section}:{key}:{private}:{revision}").as_bytes(),
        );
        postgres::query(
            "INSERT INTO game_cognition_observation(account_id,role_id,fact_id,source_revision,item_id,section,item_key,summary,private)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (account_id,role_id,item_id) DO NOTHING",
        )
        .bind(&scope.account_id).bind(scope.role_id).bind(fact).bind(revision)
        .bind(item_id).bind(section).bind(key).bind(summary).bind(private)
        .execute(&mut *db).await?;
    }
    Ok(())
}

struct Actions {
    audit: Vec<Value>,
    visible: HashMap<(String, String), Value>,
    private_handled: HashSet<String>,
    suppressed: HashSet<(String, String)>,
}

async fn actions(db: &mut PgConnection, scope: &JobScope) -> Result<Actions, postgres::Error> {
    let items: Vec<Value> = postgres::query_scalar(
        "SELECT jsonb_build_object('revision',a.revision,'action_id',a.action_id,'action_type',a.kind,
            'section',a.section,'key',a.item_key,'summary',a.summary,'reverts_action_id',a.reverts,
            'observed_at',extract(epoch FROM a.observed_at),'can_undo',a.kind<>'undo' AND reverted.action_id IS NULL)
         FROM game_cognition_action a LEFT JOIN game_cognition_action reverted ON reverted.reverts=a.action_id
         WHERE a.account_id=$1 AND a.role_id=$2 ORDER BY a.revision DESC",
    ).bind(&scope.account_id).bind(scope.role_id).fetch_all(db).await?;
    let mut visible = HashMap::new();
    let mut private_handled = HashSet::new();
    let mut suppressed = HashSet::new();
    for action in items.iter().filter(|item| item["can_undo"] == true) {
        let section = action["section"].as_str().unwrap_or_default().to_owned();
        let key = action["key"].as_str().unwrap_or_default().to_owned();
        if action["action_type"] == "confirm_hypothesis" {
            private_handled.insert(key.clone());
        }
        if suppressed.insert((section.clone(), key.clone())) && action["action_type"] != "forget" {
            visible.insert(
                (section, key),
                json!({"id":action["action_id"],"key":action["key"],"summary":action["summary"]}),
            );
        }
    }
    let audit = items
        .into_iter()
        .take(40)
        .map(|mut item| {
            item["summary"] = json!(match item["action_type"].as_str() {
                Some("correct") => "更正了角色的了解",
                Some("forget") => "让角色忘记一项了解",
                Some("confirm_hypothesis") => "确认了一项猜测",
                _ => "撤销了一次变更",
            });
            item
        })
        .collect();
    Ok(Actions {
        audit,
        visible,
        private_handled,
        suppressed,
    })
}

async fn projection(
    db: &mut PgConnection,
    scope: &JobScope,
    revision: i64,
) -> Result<Value, postgres::Error> {
    let mut actions = actions(db, scope).await?;
    let observations = postgres::query(
        "SELECT DISTINCT ON (o.section,o.item_key,o.private) o.item_id,o.section,o.item_key,o.summary,o.private
         FROM game_cognition_observation o JOIN game_fact fact USING(account_id,role_id,fact_id)
         WHERE o.account_id=$1 AND o.role_id=$2 AND NOT fact.forgotten AND fact.revision=o.source_revision
         ORDER BY o.section,o.item_key,o.private,fact.created_at DESC,o.item_id",
    ).bind(&scope.account_id).bind(scope.role_id).fetch_all(db).await?;
    let mut hypotheses = Vec::new();
    for row in observations {
        let section: String = row.try_get("section")?;
        let key: String = row.try_get("item_key")?;
        let item = json!({"id": row.try_get::<Uuid,_>("item_id")?, "key":key,
                          "summary":row.try_get::<String,_>("summary")?});
        if row.try_get::<bool, _>("private")? {
            if !actions.private_handled.contains(&key) && hypotheses.len() < 16 {
                // Hypothesis keys are unique across sections when presented to the player.
                if actions.private_handled.insert(key) {
                    hypotheses.push(item);
                }
            }
        } else if !actions.suppressed.contains(&(section.clone(), key.clone())) {
            actions.visible.insert((section, key), item);
        }
    }
    let mut sections = serde_json::Map::new();
    for section in SECTIONS {
        let mut items: Vec<_> = actions
            .visible
            .iter()
            .filter(|((group, _), _)| group == section)
            .map(|(_, item)| item)
            .collect();
        items.sort_by(|left, right| left["key"].as_str().cmp(&right["key"].as_str()));
        items.truncate(16);
        sections.insert((*section).into(), json!(items));
    }
    Ok(
        json!({"revision":revision,"sections":sections,"private_hypotheses":hypotheses,
              "audit":actions.audit,"belief_history":[]}),
    )
}

async fn revision(db: &mut PgConnection, scope: &JobScope) -> Result<i64, ApiError> {
    postgres::query_scalar(
        "SELECT facts_epoch FROM game_role WHERE account_id=$1 AND role_id=$2 AND archived_at IS NULL FOR UPDATE",
    ).bind(&scope.account_id).bind(scope.role_id).fetch_optional(db).await?.ok_or(NOT_FOUND)
}

pub(crate) async fn context(
    db: &mut PgConnection,
    scope: &JobScope,
    revision: i64,
) -> Result<Value, postgres::Error> {
    Ok(projection(db, scope, revision).await?["sections"].clone())
}

pub(crate) async fn read(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.view", "roles.view"]).await?;
    let scope = JobScope {
        account_id: user.account_id,
        role_id,
    };
    let mut tx = app.pool.begin().await?;
    let epoch = revision(&mut tx, &scope).await?;
    let view = projection(&mut tx, &scope, epoch).await?;
    tx.commit().await?;
    Ok(success(view))
}

#[derive(Deserialize)]
pub(crate) struct Change {
    expected_revision: i64,
    operation: String,
    section: Option<String>,
    target_section: Option<String>,
    key: Option<String>,
    summary: Option<String>,
    action_id: Option<Uuid>,
}

pub(crate) async fn change(
    State(app): State<App>,
    headers: HeaderMap,
    Path(role_id): Path<Uuid>,
    Json(input): Json<Change>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["capabilities.manage", "roles.manage"]).await?;
    let scope = JobScope {
        account_id: user.account_id,
        role_id,
    };
    let mut tx = app.pool.begin().await?;
    let epoch = revision(&mut tx, &scope).await?;
    if input.expected_revision != epoch {
        return Err(CONFLICT);
    }
    let view = projection(&mut tx, &scope, epoch).await?;
    let op = input.operation.as_str();
    let (section, key, reverts) = if op == "undo" {
        let target = input.action_id.ok_or(INVALID)?;
        let (section, key): (String, String) = postgres::query_as(
            "SELECT a.section,a.item_key FROM game_cognition_action a
             WHERE a.account_id=$1 AND a.role_id=$2 AND a.action_id=$3 AND a.kind<>'undo'
             AND NOT EXISTS(SELECT 1 FROM game_cognition_action r WHERE r.reverts=a.action_id)",
        )
        .bind(&scope.account_id)
        .bind(role_id)
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(CONFLICT)?;
        (section, key, Some(target))
    } else {
        let key = input.key.ok_or(INVALID)?;
        let (section, offered) = if op == "confirm_hypothesis" {
            (
                input.target_section.ok_or(INVALID)?,
                &view["private_hypotheses"],
            )
        } else if matches!(op, "correct" | "forget") {
            let section = input.section.ok_or(INVALID)?;
            let offered = &view["sections"][&section];
            (section, offered)
        } else {
            return Err(INVALID);
        };
        if !SECTIONS.contains(&section.as_str())
            || !offered
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["key"] == key))
        {
            return Err(CONFLICT);
        }
        (section, key, None)
    };
    let summary = if matches!(op, "correct" | "confirm_hypothesis") {
        Some(
            input
                .summary
                .as_deref()
                .and_then(safe_summary)
                .ok_or(INVALID)?,
        )
    } else {
        None
    };
    postgres::query(
        "INSERT INTO game_cognition_action(account_id,role_id,action_id,kind,section,item_key,summary,reverts)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    ).bind(&scope.account_id).bind(role_id).bind(Uuid::new_v4()).bind(op)
     .bind(section).bind(key).bind(summary).bind(reverts).execute(&mut *tx).await?;
    let epoch = bump(&mut tx, &scope).await?;
    let view = projection(&mut tx, &scope, epoch).await?;
    tx.commit().await?;
    Ok(success(view))
}

pub(crate) async fn bump(db: &mut PgConnection, scope: &JobScope) -> Result<i64, postgres::Error> {
    postgres::query_scalar(
        "UPDATE game_role SET facts_epoch=facts_epoch+1 WHERE account_id=$1 AND role_id=$2 RETURNING facts_epoch",
    ).bind(&scope.account_id).bind(scope.role_id).fetch_one(db).await
}
