//! Read-only account activity projections, plus the narrow device metadata sync.
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    api::{identity, success, ApiError, App},
    postgres::{self, Row},
};

const PAGE: i64 = 100;

fn apply_avatar_receipts(items: &mut [Value], receipts: &[Value]) {
    let by_id: HashMap<_, _> = receipts
        .iter()
        .filter_map(|receipt| {
            Some((
                (receipt["role"].as_str()?, receipt["id"].as_str()?),
                receipt,
            ))
        })
        .collect();
    for item in items.iter_mut().filter(|item| {
        item["key"]
            .as_str()
            .is_some_and(|key| key.starts_with("avatar:"))
    }) {
        let Some(receipt) = item["role"]
            .as_str()
            .zip(item["id"].as_str())
            .and_then(|key| by_id.get(&key))
            .copied()
        else {
            continue;
        };
        item["dispatch"] = receipt["dispatch"].clone();
        item["fee"] = receipt["fee"].clone();
        if item["state"] == "cancelled" {
            if item["finished_ms"].is_null() {
                item["finished_ms"] = receipt["cancelled_at_ms"].clone();
            }
            let dispatch = match receipt["dispatch"].as_str() {
                Some("not_sent") => Some(false),
                Some("sent") => Some(true),
                _ => None,
            };
            if dispatch.is_some() {
                item["detail"] = json!(t2_rules::model_receipt::avatar_cancel_phase(dispatch));
            }
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DeviceTask {
    source_key: String,
    kind: String,
    state: String,
    created_ms: i64,
    finished_ms: Option<i64>,
    progress: Option<u8>,
    role: Option<Uuid>,
}

impl DeviceTask {
    fn valid(&self) -> bool {
        t2_rules::content::is_sha256_digest(&self.source_key)
            && matches!(
                self.kind.as_str(),
                "workshop" | "avatar" | "embedding" | "chat_reply" | "relationship"
            )
            && matches!(
                self.state.as_str(),
                "queued" | "working" | "cancelling" | "succeeded" | "failed" | "cancelled"
            )
            && self.created_ms >= 0
            && self
                .finished_ms
                .is_none_or(|finished| finished >= self.created_ms)
            && self.progress.is_none_or(|progress| progress <= 100)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Upload {
    device_scope: Uuid,
    tasks: Vec<DeviceTask>,
}

pub(crate) async fn publish(
    State(app): State<App>,
    headers: HeaderMap,
    Json(upload): Json<Upload>,
) -> Result<Json<Value>, ApiError> {
    let (_, user) = identity(&app, &headers, &["tasks.view"]).await?;
    if upload.device_scope.is_nil()
        || upload.tasks.len() > PAGE as usize
        || upload.tasks.iter().any(|task| !task.valid())
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_task_metadata"));
    }

    let mut tx = app.pool.begin().await?;
    for task in upload.tasks {
        if let Some(role) = task.role {
            let exists: Option<Uuid> = postgres::query_scalar(
                "SELECT role_id FROM game_role WHERE account_id=$1 AND role_id=$2 FOR SHARE",
            )
            .bind(&user.account_id)
            .bind(role)
            .fetch_optional(&mut *tx)
            .await?;
            if exists.is_none() { continue; }
        }
        let metadata = serde_json::to_value(&task)
            .map_err(|_| ApiError(StatusCode::BAD_REQUEST, "invalid_task_metadata"))?;
        postgres::query(
            "INSERT INTO game_device_task(account_id,device_scope,source_key,kind,metadata)
             VALUES($1,$2,$3,$4,$5)
             ON CONFLICT (account_id,device_scope,source_key) DO UPDATE SET metadata=excluded.metadata
             WHERE game_device_task.kind=excluded.kind AND game_device_task.metadata IS DISTINCT FROM excluded.metadata",
        ).bind(&user.account_id).bind(upload.device_scope).bind(&task.source_key).bind(&task.kind)
         .bind(metadata).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(success(json!({})))
}

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    after: Option<String>,
    device_scope: Option<Uuid>,
}

pub(crate) async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Query(input): Query<ListQuery>,
) -> Result<Json<Value>, ApiError> {
    let (token, user) = identity(&app, &headers, &["tasks.view"]).await?;
    let after = input.after.as_deref().unwrap_or("");
    if after.len() > 128 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_task_cursor"));
    }
    // A source cannot contribute more than PAGE + 1 rows to the merged page.
    let rows = postgres::query(
        r#"WITH devices AS (
            SELECT ('device:'||device_scope::text||':'||source_key) COLLATE "C" AS key, metadata
              FROM game_device_task WHERE account_id=$1 AND device_scope IS DISTINCT FROM $2
                AND ('device:'||device_scope::text||':'||source_key) COLLATE "C">$3
              ORDER BY key LIMIT $4
        ), avatars AS (
            SELECT ('avatar:'||request_id::text) COLLATE "C" AS key,
                   request_id,role_id,state,detail,created_at,finished_at
              FROM game_shared_avatar WHERE account_id=$1
                AND ('avatar:'||request_id::text) COLLATE "C">$3
              ORDER BY key LIMIT $4
        ), jobs AS (
            SELECT ('game:'||job_id::text) COLLATE "C" AS key,
                   job_id,kind,role_id,payload,state,created_at,finished_at
              FROM game_job WHERE account_id=$1 AND kind <> 'push'
                AND ('game:'||job_id::text) COLLATE "C">$3
              ORDER BY key LIMIT $4
        ), activity AS (
            SELECT key, metadata AS data FROM devices
            UNION ALL
            SELECT key, jsonb_build_object(
                'kind','avatar','role',role_id,'id',replace(request_id::text,'-',''),
                'state',CASE state WHEN 'pending' THEN 'queued' WHEN 'running' THEN 'working'
                   WHEN 'saving' THEN 'working' WHEN 'uncertain' THEN 'failed' ELSE state END,
                'detail',coalesce(detail,state),'created_ms',(extract(epoch FROM created_at)*1000)::bigint,
                'finished_ms',(extract(epoch FROM finished_at)*1000)::bigint)
              FROM avatars
            UNION ALL
            SELECT key, jsonb_build_object(
                'kind',CASE kind WHEN 'chat' THEN 'chat_reply' WHEN 'memory' THEN 'embedding' ELSE kind END,
                'role',role_id,'id',job_id,
                'diary_date',CASE WHEN kind='diary' THEN payload->>'local_day' END,
                'state',CASE state WHEN 'leased' THEN 'working' WHEN 'uncertain' THEN 'failed' ELSE state END,
                'detail',state,'created_ms',(extract(epoch FROM created_at)*1000)::bigint,
                'finished_ms',(extract(epoch FROM finished_at)*1000)::bigint)
              FROM jobs
        )
        SELECT key,data FROM activity ORDER BY key COLLATE "C" LIMIT $4"#,
    ).bind(&user.account_id).bind(input.device_scope).bind(after).bind(PAGE+1)
     .fetch_all(&app.pool).await?;
    let mut items = Vec::new();
    let mut cursor = None;
    let more = rows.len() > PAGE as usize;
    for row in rows.into_iter().take(PAGE as usize) {
        let key: String = row.try_get("key")?;
        let mut data: Value = row.try_get("data")?;
        cursor = Some(key.clone());
        data["key"] = json!(key);
        items.push(data);
    }
    if user
        .permissions
        .iter()
        .any(|permission| permission == "roles.view")
    {
        let keys: Vec<_> = items
            .iter()
            .filter(|item| {
                item["key"]
                    .as_str()
                    .is_some_and(|key| key.starts_with("avatar:"))
            })
            .map(|item| json!({"role":item["role"],"id":item["id"]}))
            .collect();
        if !keys.is_empty() {
            if let Ok(receipts) = app.platform.avatar_receipts(token, &keys).await {
                apply_avatar_receipts(&mut items, &receipts);
            }
        }
    }
    Ok(success(
        json!({"tasks":items,"next":if more {cursor} else {None}}),
    ))
}

#[cfg(test)]
mod receipt_properties {
    use super::*;

    #[test]
    fn avatar_evidence_belongs_to_the_same_role_and_request_regardless_of_list_order() {
        let roles = ["first", "second"];
        let requests = ["older", "newer"];
        let mut tasks = Vec::new();
        let mut receipts = Vec::new();
        for role in roles {
            for id in requests {
                let sent = (role == "first") == (id == "older");
                tasks.push(json!({"key":format!("avatar:{id}"),"role":role,"id":id,
                                  "state":"cancelled","finished_ms":null}));
                receipts.push(json!({"role":role,"id":id,"dispatch":if sent {"sent"} else {"not_sent"},
                                     "fee":if sent {json!(null)} else {json!("0.00000000")},
                                     "cancelled_at_ms":if sent {220} else {110}}));
            }
        }
        // Device history and a cloud avatar without an authoritative receipt remain untouched.
        let device = json!({"key":"device:test:earlier","id":"older","role":"first","state":"cancelled"});
        let missing = json!({"key":"avatar:missing","id":"missing","role":"first","state":"working"});
        tasks.extend([device.clone(), missing.clone()]);
        for step in 0..receipts.len() {
            receipts.rotate_left(1);
            for backwards in [false, true] {
                let mut items = tasks.clone();
                if backwards {
                    items.reverse();
                }
                apply_avatar_receipts(&mut items, &receipts);
                for item in &items {
                    if item["key"] == device["key"] { assert_eq!(item,&device); continue; }
                    if item["key"] == missing["key"] { assert_eq!(item,&missing); continue; }
                    let sent = (item["role"]=="first") == (item["id"]=="older");
                    assert_eq!(item["dispatch"], if sent {"sent"} else {"not_sent"}, "rotation {step}");
                    assert_eq!(item["detail"], if sent {"cancel_sent"} else {"cancel_unsent"});
                    assert_eq!(item["fee"], if sent {Value::Null} else {json!("0.00000000")});
                    assert_eq!(item["finished_ms"], if sent {220} else {110});
                }
            }
        }
    }
}
