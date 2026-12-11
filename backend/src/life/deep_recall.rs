use rusqlite::{Connection, Transaction};
use serde_json::{json, Value};

use super::schedule::scope;
use crate::{DomainResult, T2Error};

pub fn deep_recall_status(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let active = scope(db, owner, role)?;
    let lineage = active
        .lineage
        .as_deref()
        .ok_or(T2Error::LocalRoleConflict)?;
    let stored = super::read_preference(db, owner, &format!("deep-recall:{role}:{lineage}"))?;
    let revision = stored["revision"].as_str().unwrap_or("");
    Ok(
        json!({"enabled":stored["enabled"]==true && !revision.is_empty(),
        "lineage_id":lineage,"revision":revision,"last_outcome":stored["last_outcome"]}),
    )
}

pub fn save_deep_recall(
    tx: &Transaction<'_>,
    owner: &str,
    role: i64,
    payload: &Value,
) -> DomainResult<Value> {
    let state = deep_recall_status(tx, owner, role)?;
    if payload["lineage_id"] != state["lineage_id"] {
        return Err(T2Error::LocalRoleConflict);
    }
    let enabled = payload["enabled"]
        .as_bool()
        .ok_or_else(|| T2Error::Validation("invalid recall preference".into()))?;
    if state["enabled"] != enabled {
        let lineage = state["lineage_id"]
            .as_str()
            .ok_or(T2Error::LocalRoleConflict)?;
        let value = json!({"enabled":enabled,"lineage_id":lineage,"revision":uuid::Uuid::new_v4().to_string()});
        super::write_preference(tx, owner, &format!("deep-recall:{role}:{lineage}"), &value)?;
    }
    deep_recall_status(tx, owner, role)
}
