//! Capability facts available to the native account without querying a model.
use jiff::Timestamp;
use rusqlite::Connection;
use serde_json::{json, Value};
use t2_core::{
    life,
    storage::model_gateway::{load_account_usage, resolve_model_route},
    DomainResult, T2Error,
};

pub(super) fn cost_reference(
    db: &Connection,
    owner: &str,
    role_id: i64,
    now: Timestamp,
) -> DomainResult<Value> {
    let life = life::life_intensity_status(db, owner, role_id, now)?;
    let interest = life::interest_status(db, owner, role_id)?["enabled"] == true;
    let sharing = life::sharing_status(db, owner, role_id)?;
    let recall = life::deep_recall_status(db, owner, role_id)?["enabled"] == true;
    let sharing_state = if sharing["effective"] == true {
        "enabled"
    } else if sharing["enabled"] == true {
        "waiting_permission"
    } else {
        "disabled"
    };
    let cycle = load_account_usage(db)?.map(|cached| cached.report.cycle);
    let daily = life["limit"].as_u64();
    let mut life_reference = reference(db, "life", "enabled", "day")?;
    life_reference["daily_opportunities"] = json!(daily);
    let mut interest_reference = life_reference.clone();
    interest_reference["state"] = json!(enabled_state(interest));
    interest_reference["included_in"] = json!("life");
    Ok(json!({
        "role_id": role_id,
        "lineage_id": life["lineage_id"],
        "cycle": { "grant": cycle.filter(|cycle| cycle.configured).map(|cycle| cycle.grant) },
        "saved": { "intensity": life["intensity"], "interest": interest },
        "nodes": {
            "life": life_reference,
            "interest": interest_reference,
            "sharing": reference(db, "contact", sharing_state, "call")?,
            "recall": reference(db, "deep_recall", enabled_state(recall), "call")?
        },
        "basis": "本机角色尚无可归属的消耗样本。",
        "notes": []
    }))
}

fn enabled_state(enabled: bool) -> &'static str {
    if enabled {
        "enabled"
    } else {
        "disabled"
    }
}

fn reference(db: &Connection, purpose: &str, state: &str, unit: &str) -> DomainResult<Value> {
    let route = match resolve_model_route(db, purpose) {
        Ok(route) => Some(route),
        Err(T2Error::Validation(_)) => None,
        Err(error) => return Err(error),
    };
    let missing = if route.is_some() {
        "native_cost_data_unavailable"
    } else {
        "current_route_unavailable"
    };
    Ok(json!({
        "state": state,
        "source": "unavailable", "method": "unavailable", "sample_count": 0,
        "model": route.as_ref().map(|route| route.model.as_str()).filter(|model| !model.is_empty()),
        "billing_source": route.as_ref().map(|route| route.source),
        "platform_fallback": route.as_ref().is_some_and(|route| route.allows_platform_fallback),
        "credits": null, "tokens": null, "cycle_percent": null, "unit": unit, "missing": [missing]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_reads_only_the_owned_roles_saved_capabilities() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("../../../backend/src/storage/schema.sql"))
            .unwrap();
        db.execute_batch(
            "INSERT INTO role_character(owner_user_id,role_id,role_name,base_valence,base_arousal,
                base_control,base_trust,base_distance,base_boundary,valence,arousal,control,
                trust,distance,boundary,created_at,updated_at)
             VALUES ('owner',12345678901234,'验证角色',0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,
                CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
             INSERT INTO chat_chapter(id,user_id,role_id,lineage_id,title,status,active_marker,created_at,updated_at)
             VALUES (1,'owner',12345678901234,'lineage','第一章','active','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);",
        )
        .unwrap();
        let role = 12_345_678_901_234;
        let now = Timestamp::now();
        let tx = db.transaction().unwrap();
        let state = json!({"lineage_id":"lineage","enabled":true});
        life::save_life_intensity(
            &tx,
            "owner",
            role,
            &json!({"lineage_id":"lineage","intensity":"rich"}),
            now,
        )
        .unwrap();
        life::save_interest_preference(&tx, "owner", role, &state).unwrap();
        life::save_sharing(&tx, "owner", role, &state).unwrap();
        life::save_deep_recall(&tx, "owner", role, &state).unwrap();

        let result = cost_reference(&tx, "owner", role, now).unwrap();
        assert_eq!(result["role_id"], role);
        assert_eq!(result["saved"], json!({"intensity":"rich","interest":true}));
        assert_eq!(result["nodes"]["life"]["daily_opportunities"], 12);
        assert_eq!(result["nodes"]["interest"]["included_in"], "life");
        assert_eq!(result["nodes"]["sharing"]["state"], "waiting_permission");
        assert_eq!(result["nodes"]["recall"]["state"], "enabled");
        assert!(result["nodes"]["life"]["credits"].is_null());
        assert!(cost_reference(&tx, "other-account", role, now).is_err());
    }
}
