use jiff::Timestamp;
use rusqlite::Connection;
use serde_json::{json, Value};

use super::{generation, load_work, read, Kind, TaskFailure, Work};
use crate::{DomainResult, T2Error};

pub fn recover_memory_candidates(
    db: &Connection,
    owner: &str,
    id: &str,
    response: &Value,
    now: Timestamp,
) -> DomainResult<Value> {
    let (view, work) = recovery_record(db, owner, id, now)?;
    if work.kind != Kind::Memory || view["state"] != "failed" || work.request["single"] == true {
        return Ok(Value::Null);
    }
    let candidates =
        generation::parse_shard_response(Kind::Memory, "memory", &work.request, response)?;
    if candidates["memory_candidates"]
        .as_array()
        .is_none_or(Vec::is_empty)
    {
        return Ok(Value::Null);
    }
    Ok(candidates)
}

pub fn recovery(db: &Connection, owner: &str, id: &str, now: Timestamp) -> DomainResult<Value> {
    let (view, work) = recovery_record(db, owner, id, now)?;
    let request = &work.request;
    let mut chain = Vec::new();
    let mut parent = request["source_profile_task_id"].as_str();
    let mut child_started = view["started_at_ms"].as_i64().unwrap_or_default();
    let mut seen = std::collections::HashSet::from([id.to_owned()]);
    let mut incomplete = false;
    if work.kind == Kind::Profile && request["regenerate_field"].is_string() {
        incomplete = parent.is_none();
        while let Some(parent_id) = parent {
            if chain.len() == 20 || !seen.insert(parent_id.to_owned()) {
                incomplete = true;
                break;
            }
            let record = match recovery_record(db, owner, parent_id, now) {
                Ok(record) => record,
                Err(T2Error::NotFound(_)) => {
                    incomplete = true;
                    break;
                }
                Err(error) => return Err(error),
            };
            let finished = record.0["finished_at_ms"].as_i64();
            let started = record.0["started_at_ms"].as_i64().unwrap_or_default();
            if record.1.kind != Kind::Profile
                || !matches!(
                    record.0["state"].as_str(),
                    Some("succeeded" | "failed" | "cancelled")
                )
                || !finished.is_some_and(|finish| (started..=child_started).contains(&finish))
                || (request["immersion"] != false) != (record.1.request["immersion"] != false)
                || ["name", "source_work"].iter().any(|key| {
                    request[*key].as_str().map(str::trim)
                        != record.1.request[*key].as_str().map(str::trim)
                })
            {
                incomplete = true;
                break;
            }
            child_started = started;
            chain.push(record);
            let previous = &chain.last().expect("record just inserted").1.request;
            parent = previous["regenerate_field"]
                .is_string()
                .then(|| previous["source_profile_task_id"].as_str())
                .flatten();
            incomplete = previous["regenerate_field"].is_string() && parent.is_none();
        }
    }

    let mut profile = Value::Null;
    let mut profile_id = Value::Null;
    for (entry, input) in chain
        .iter()
        .rev()
        .map(|(entry, input)| (entry, input))
        .chain(std::iter::once((&view, &work)))
    {
        let field = input.request["regenerate_field"].as_str();
        if field.is_none() || profile.is_null() {
            let fallback = Work {
                kind: Kind::Profile,
                request: Value::Null,
                shards: input.shards.clone(),
                outputs: if field.is_none() {
                    input.outputs.clone()
                } else {
                    Value::Null
                },
                skip_search: false,
            };
            profile = generation::result(&fallback)?["data"].clone();
            profile["warnings"] = json!([]);
        }
        if let Some(field) = field {
            let context = &input.request["regeneration_context"];
            let data = &entry["result"]["data"];
            let complete = entry["state"] == "succeeded"
                && data["field"] == field
                && data["field_outcome"]["state"] == "succeeded";
            if let Some(background) = context["background"].as_str() {
                set_recovery_field(&mut profile, "background", background);
            }
            if complete {
                set_recovery_field(
                    &mut profile,
                    field,
                    data["value"].as_str().unwrap_or_default(),
                );
                profile["summaries_by_field"][field] = json!([data["summary"]]);
                profile["field_outcomes"][field] = data["field_outcome"].clone();
            } else if let Some(value) = context["field_value"].as_str() {
                set_recovery_field(&mut profile, field, value);
            }
        } else if input.kind == Kind::Memory {
            for field in generation::FIELDS {
                if let Some(value) = input.request["profile"][field].as_str() {
                    set_recovery_field(&mut profile, field, value);
                }
            }
        }
        if input.kind == Kind::Profile
            && !matches!(
                entry["state"].as_str(),
                Some("pending" | "running" | "cancelling")
            )
        {
            profile_id = entry["task_id"].clone();
        }
    }
    if generation::FIELDS.iter().all(|field| {
        profile["candidates_by_field"][*field]
            .as_array()
            .is_none_or(Vec::is_empty)
    }) {
        profile = Value::Null;
        profile_id = Value::Null;
    } else if incomplete {
        profile["warnings"] = json!([{"code":"RECOVERY_CHAIN_INCOMPLETE","message":"部分历史设定无法恢复，请核对缺失字段后继续。"}]);
    }
    let data = &view["result"]["data"];
    let memories = if work.kind == Kind::Memory
        && view["state"] == "succeeded"
        && data["memory_candidates"].is_array()
    {
        json!({"memory_candidates": data["memory_candidates"], "seed_tags": data["seed_tags"]})
    } else {
        Value::Null
    };
    let failure = TaskFailure::from_error(&view["error"]);
    let mut result = json!({
        "task_id": id, "kind": view["kind"], "state": view["state"],
        "input": {"name":request["name"].as_str().unwrap_or_default().trim(),
                  "sourceWork":request["source_work"].as_str().unwrap_or_default().trim(),
                  "immersion":request["immersion"] != false},
        "regenerate_field": request["regenerate_field"], "source_profile_task_id": profile_id,
        "profile":profile, "memories":memories, "skip_search":work.skip_search,
        "error_code":failure.code.unwrap_or_default(),
        "can_restore_candidates":work.kind == Kind::Memory && view["state"] == "failed"
            && request["single"] != true && !profile.is_null(),
    });
    if view["state"] == "failed" {
        if let Some(detail) = failure.detail() {
            result["error_detail"] = json!(detail);
        }
        if let Some(diagnostic) = failure.diagnostic {
            result["error_diagnostic"] = diagnostic;
        }
    }
    if let Some(context) = request["regeneration_context"].as_object() {
        result["regeneration_context"] = json!({
            "background":context["background"], "field_value":context["field_value"], "revision":context["revision"]
        });
    }
    Ok(result)
}

fn recovery_record(
    db: &Connection,
    owner: &str,
    id: &str,
    now: Timestamp,
) -> DomainResult<(Value, Work)> {
    let view = read(db, owner, id, now)?;
    let work = load_work(db, owner, id, None)?;
    Ok((view, work))
}

fn set_recovery_field(profile: &mut Value, field: &str, text: &str) {
    let candidates = if text.trim().is_empty() {
        vec![]
    } else {
        vec![text]
    };
    let summaries: Vec<String> = candidates
        .iter()
        .map(|value| value.chars().take(120).collect())
        .collect();
    profile["candidates_by_field"][field] = json!(candidates);
    profile["summaries_by_field"][field] = json!(summaries);
    profile["field_outcomes"][field] = if !candidates.is_empty() {
        json!({"state":"succeeded","reason_code":"","reason_message":"","retryable":false})
    } else {
        Value::Null
    };
}
