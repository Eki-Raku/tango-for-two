use serde_json::{json, Value};

use crate::{
    postgres::PgConnection,
    store::{JobScope, StoreError},
};

pub(super) async fn previous(
    db: &mut PgConnection,
    scope: &JobScope,
    goal: &str,
) -> Result<Value, StoreError> {
    Ok(crate::postgres::query_scalar(
        "SELECT jsonb_build_object('id',fact_id,'revision',revision,'stage',body->'interest_progress')
         FROM game_fact WHERE account_id=$1 AND role_id=$2 AND kind='life' AND NOT forgotten
            AND body->>'interest'=$3 AND jsonb_typeof(body->'interest_progress')='object'
         ORDER BY created_at DESC,fact_id DESC LIMIT 1",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .bind(goal)
    .fetch_optional(db)
    .await?
    .unwrap_or(Value::Null))
}

pub(super) fn advance(previous: &Value, result: &Value) -> Option<Value> {
    let prior = &previous["stage"];
    if prior["status"] == "completed" {
        return None;
    }
    let step = prior["number"].as_u64().unwrap_or(0).checked_add(1)?;
    let outcome = super::bounded(&result["result"], 600)?;
    let review = super::bounded(&result["review"], 400)?;
    let completed = result["completed"].as_bool()?;
    let next = if completed {
        None
    } else {
        Some(super::bounded(&result["next_step"], 250)?)
    };
    Some(
        json!({"number":step,"status":if completed {"completed"} else {"active"},
        "result":outcome,"review":review,"next_step":next}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_is_numbered_by_committed_progress_and_review_is_required() {
        let first = advance(
            &Value::Null,
            &json!({"result":"配好培养土","review":"暂时过湿",
            "completed":false,"next_step":"待干一些后浇水"}),
        )
        .unwrap();
        assert_eq!(first["number"], 1);
        let previous = json!({"stage":first});
        assert!(advance(&previous, &json!({"result":"浇水","completed":true})).is_none());
        let second = advance(
            &previous,
            &json!({"result":"盆栽已稳定","review":"土壤透气",
            "completed":true}),
        )
        .unwrap();
        assert_eq!(second["number"], 2);
        assert_eq!(second["status"], "completed");
        assert!(second["next_step"].is_null());
        assert!(advance(&json!({"stage":second}), &json!({"result":"第三步"})).is_none());
    }
}
