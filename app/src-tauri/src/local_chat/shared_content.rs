//! Native views of the authoritative shared life and memory state.
use jiff::civil::{Date, DateTime};
use reqwest::Method;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use t2_core::{
    life::{current_slot, CalendarSource::Shared},
    role_assets::shared,
    DomainResult, T2Error,
};
use uuid::Uuid;

use super::{shared_game, ChatAccount};

fn invalid() -> T2Error {
    T2Error::Validation("无效的共享资料请求".into())
}

fn role(chat: &ChatAccount, input: &Value) -> DomainResult<(i64, Uuid, Value)> {
    let id = input["role_id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or_else(invalid)?;
    let snapshot = chat.read(|db| shared::cached_role(db, chat.owner(), id))?;
    let remote = serde_json::from_value(snapshot["role_id"].clone())?;
    Ok((id, remote, snapshot))
}

async fn read(chat: &ChatAccount, local: i64, path: &str, revision: i64) -> DomainResult<Value> {
    match shared_game::request::<Value>(chat, Method::GET, path, None).await {
        Ok(row) => {
            let revision = row["revision"].as_i64().unwrap_or(revision);
            chat.write(|db| {
                let current = shared::cached_role(db, chat.owner(), local)?;
                if current["timeline_version"].as_i64().is_some_and(|value| value > revision) {
                    return Ok(());
                }
                db.execute(
                    "INSERT INTO shared_content_cache(owner_user_id,role_id,resource,revision,snapshot)
                     VALUES (?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,role_id,resource) DO UPDATE
                     SET revision=excluded.revision,snapshot=excluded.snapshot
                     WHERE shared_content_cache.revision<=excluded.revision",
                    params![chat.owner(), local, path, revision, serde_json::to_string(&row)?],
                )?;
                Ok(())
            })?;
            cached(chat, local, path)
        }
        Err(T2Error::LocalStorage(shared_game::UNAVAILABLE)) => cached(chat, local, path),
        Err(error) => Err(error),
    }
}

fn cached(chat: &ChatAccount, local: i64, path: &str) -> DomainResult<Value> {
    let row: Option<String> = chat.read(|db| {
        Ok(db.query_row(
            "SELECT snapshot FROM shared_content_cache WHERE owner_user_id=?1 AND role_id=?2 AND resource=?3",
            params![chat.owner(), local, path], |row| row.get(0),
        ).optional()?)
    })?;
    let row = row.ok_or(T2Error::LocalStorage(shared_game::UNAVAILABLE))?;
    Ok(serde_json::from_str(&row)?)
}

pub(super) async fn capability(
    chat: &ChatAccount,
    operation: &str,
    input: &Value,
) -> DomainResult<Value> {
    let (local, remote, snapshot) = role(chat, input)?;
    match operation {
        "contact_preferences" | "save_contact_preferences" => {
            let resource = format!("roles/{remote}/contact");
            let profile: Value = if operation == "save_contact_preferences" {
                let mut body = json!({
                    "contact_enabled":input["enabled"],"contact_frequency":input["frequency"],
                    "quiet_hours_enabled":input["quiet_hours_enabled"],
                    "quiet_start":input["quiet_hours_start"],"quiet_end":input["quiet_hours_end"],
                });
                for key in [
                    "allow_intimate_relationship",
                    "expected_lineage_id",
                    "expected_boundary_version",
                    "expected_profile_revision",
                ] {
                    if let Some(value) = input.get(key) {
                        body[key] = value.clone();
                    }
                }
                shared_game::request(chat, Method::PUT, &resource, Some(&body)).await?
            } else {
                match shared_game::request(chat, Method::GET, &resource, None).await {
                    Ok(profile)=>profile,
                    Err(T2Error::LocalStorage(shared_game::UNAVAILABLE)) if snapshot["boundary_version"].is_number()=>{
                        let mut profile=snapshot["profile"].clone();
                        profile["profile_revision"]=snapshot["profile_revision"].clone();
                        profile["relationship"]=json!({"allow_intimate_relationship":snapshot["allow_intimate_relationship"],
                            "lineage_id":remote,"boundary_version":snapshot["boundary_version"]});
                        profile
                    }
                    Err(error)=>return Err(error),
                }
            };
            Ok(json!({
                "role_id":local, "enabled":profile["contact_enabled"] == true,
                "relationship":profile["relationship"],"profile_revision":profile["profile_revision"],
                "frequency":profile["contact_frequency"].as_str().unwrap_or("standard"),
                "quiet_hours_enabled":profile["quiet_hours_enabled"] != false,
                "quiet_hours_start":profile["quiet_start"].as_str().unwrap_or("23:00"),
                "quiet_hours_end":profile["quiet_end"].as_str().unwrap_or("07:00"),
            }))
        }
        "deep_recall_status" | "save_deep_recall" | "interest_status" | "save_interest"
        | "sharing_status" | "save_sharing" => {
            let capability = match operation {
                "deep_recall_status" | "save_deep_recall" => "context",
                "interest_status" | "save_interest" => "interest",
                _ => "sharing",
            };
            let resource = format!("roles/{remote}/{capability}");
            let mut data: Value = if operation.starts_with("save_") {
                if input["lineage_id"] != json!(remote) {
                    return Err(T2Error::LocalRoleConflict);
                }
                let mut body =
                    json!({"lineage_id":remote,"expected_revision":input["expected_revision"]});
                body[if capability == "context" {
                    "enhanced"
                } else {
                    "enabled"
                }] = input["enabled"].clone();
                shared_game::request(chat, Method::PUT, &resource, Some(&body)).await?
            } else {
                shared_game::request(chat, Method::GET, &resource, None).await?
            };
            if capability == "context" {
                data["enabled"] = data["enhanced"].clone();
            }
            data["shared"] = json!(true);
            Ok(data)
        }
        _ => Err(invalid()),
    }
}

fn day(input: &Value) -> DomainResult<Date> {
    input
        .as_str()
        .and_then(|value| value.parse().ok())
        .ok_or_else(invalid)
}

fn month(input: &Value) -> DomainResult<Date> {
    let month = input.as_str().ok_or_else(invalid)?;
    let first: Date = format!("{month}-01").parse().map_err(|_| invalid())?;
    if first.strftime("%Y-%m").to_string() != month {
        return Err(invalid());
    }
    Ok(first)
}

fn calendar_entries(row: Value) -> Vec<Value> {
    let Value::Array(mut entries) = row else {
        return Vec::new();
    };
    for entry in &mut entries {
        if let Value::Object(fields) = entry {
            fields.insert("calendar_ref".to_owned(), fields.get("entry_key").cloned().unwrap_or(Value::Null));
        }
    }
    entries
}

fn daily(row: &Value, role: i64, active: bool, revision: i64) -> DomainResult<Value> {
    let date = day(&row["day"])?;
    let today = day(&row["today"])?;
    let time: DateTime = serde_json::from_value(row["local_time"].clone())?;
    let blocks = row["blocks"].as_array();
    let current = blocks.filter(|_| date == today)
        .and_then(|blocks| current_slot(blocks, time.time()));
    let state = if blocks.is_some() {
        "ready"
    } else if active {
        "pending"
    } else {
        "unavailable"
    };
    let source = if active { "shared" } else { "shared_paused" };
    Ok(
        json!({"role_id":role,"schedule_date":date,"timezone_name":row["timezone"],"status":state,
        "generation_version":revision,"attempt_count":0,"next_retry_at":null,"failure_class":null,
        "failure_reason":null,"error_code":null,"provenance":{"provider":null,"model":null,"prompt_version":""},
        "source":source,"generated_at":null,"current_index":current,"current":current.map(|id| &row["blocks"][id]),
        "blocks":blocks.cloned().unwrap_or_default()}),
    )
}

pub(super) async fn schedule(
    chat: &ChatAccount,
    operation: &str,
    input: &Value,
) -> DomainResult<Value> {
    let (local, remote, snapshot) = role(chat, input)?;
    let active = snapshot["background_enabled"] == true;
    let revision = snapshot["timeline_version"].as_i64().unwrap_or(0);
    let base = format!("roles/{remote}");
    if operation == "shared_background" {
        if snapshot["archived_at"].is_string() {
            return Err(T2Error::LocalRoleConflict);
        }
        let enabled = input["enabled"].as_bool().ok_or_else(invalid)?;
        if enabled != active {
            let revision = snapshot["grant_revision"].as_i64().ok_or_else(invalid)? + 1;
            let _: Value = shared_game::request(
                chat,
                Method::PUT,
                &format!("{base}/grant"),
                Some(&json!({"revision":revision,"enabled":true,"background":enabled})),
            )
            .await?;
            shared_game::sync(chat).await?;
        }
        return Ok(json!({"enabled":enabled}));
    }
    let plan = format!("{base}/plans");
    if matches!(operation, "schedule_today" | "schedule_ensure") {
        let row = read(chat, local, &plan, revision).await?;
        return daily(&row, local, active, revision);
    }
    if operation == "schedule_day" {
        let selection = day(&input["date"])?;
        let mut row = read(
            chat,
            local,
            &format!(
                "{plan}?month={}&day={selection}",
                selection.strftime("%Y-%m")
            ),
            revision,
        )
        .await?;
        let entries = calendar_entries(row["entries"].take());
        let entries: Vec<_> = Shared.entries_on(&entries, selection).collect();
        return Ok(
            json!({"role_id":local,"date":selection,"timezone_name":row["timezone"],"entries":entries,
            "schedule":daily(&row, local, active, revision)?}),
        );
    }
    let first = month(&input["month"])?;
    let mut row = read(
        chat,
        local,
        &format!("{plan}?month={}", first.strftime("%Y-%m")),
        revision,
    )
    .await?;
    let has_calendar = row["entries"].is_array();
    let entries = calendar_entries(row["entries"].take());
    let today = day(&row["today"])?;
    let days = Shared.month_days(&entries, first);
    let phase = Shared.entries_on(&entries, today).find(|entry| entry["entry_kind"] == "life_phase");
    let state = if has_calendar {
        "ready"
    } else if active {
        "pending"
    } else {
        "unavailable"
    };
    Ok(
        json!({"role_id":local,"month":row["month"],"today":today,"timezone_name":row["timezone"],"status":state,
        "generation_version":revision,"current_phase":phase,"days":days}),
    )
}

fn reference(
    db: &Transaction<'_>,
    owner: &str,
    role: i64,
    kind: &str,
    remote: &str,
    revision: i64,
) -> DomainResult<i64> {
    let id = db
        .prepare_cached(
            "SELECT id FROM shared_content_reference WHERE owner_user_id=?1 AND role_id=?2
         AND kind=?3 AND remote_key=?4 AND revision>=?5",
        )?
        .query_row(params![owner, role, kind, remote, revision], |row| {
            row.get(0)
        })
        .optional()?;
    if let Some(id) = id {
        return Ok(id);
    }
    Ok(db
        .prepare_cached(
            "INSERT INTO shared_content_reference(owner_user_id,role_id,kind,remote_key,revision)
         VALUES(?1,?2,?3,?4,?5) ON CONFLICT(owner_user_id,role_id,kind,remote_key)
         DO UPDATE SET revision=excluded.revision RETURNING id",
        )?
        .query_row(params![owner, role, kind, remote, revision], |row| {
            row.get(0)
        })?)
}

fn lookup(chat: &ChatAccount, id: i64, kind: &str) -> DomainResult<(i64, String, i64)> {
    chat.read(|db| {
        db.query_row(
            "SELECT role_id,remote_key,revision FROM shared_content_reference
             WHERE owner_user_id=?1 AND id=?2 AND kind=?3",
            params![chat.owner(), id, kind],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| T2Error::NotFound("shared content".into()))
    })
}

fn item_list<'a>(row: &'a Value, key: &str) -> DomainResult<&'a [Value]> {
    row[key].as_array().map(Vec::as_slice).ok_or_else(invalid)
}

fn diary_context(row: &Value) -> Value {
    json!({"local_date":row["today"],"timezone_name":row["timezone"],"invalidated_dates":[]})
}

fn diary_entry(
    db: &Transaction<'_>,
    owner: &str,
    role: i64,
    row: &Value,
    version: i64,
) -> DomainResult<Value> {
    let date = day(&row["day"])?;
    let id = reference(db, owner, role, "diary", &date.to_string(), version)?;
    Ok(
        json!({"id":id,"role_id":role,"memory_type":"diary","content":row["body"],
        "metadata":{"shared":true,"diary_date":date},"memory_key":date,"created_at":row["day"]}),
    )
}

fn fact_metadata(fact: &Value) -> Value {
    let mut metadata = json!({"shared": true});
    if let Some(kind @ ("chat" | "life" | "seed")) = fact["kind"].as_str() {
        metadata["fact_kind"] = json!(kind);
    }
    if day(&fact["day"]).is_ok() {
        metadata["local_day"] = fact["day"].clone();
    }
    metadata
}

fn fact_entry(db: &Transaction<'_>, owner: &str, role: i64, fact: &Value) -> DomainResult<Value> {
    let remote: Uuid = serde_json::from_value(fact["fact_id"].clone())?;
    let version = fact["revision"]
        .as_i64()
        .filter(|revision| *revision > 0)
        .ok_or_else(invalid)?;
    let id = reference(db, owner, role, "memory", &remote.to_string(), version)?;
    let body = &fact["body"];
    let correction = body["player_confirmed_correction"].as_str();
    let content = correction
        .or_else(|| body["content"].as_str())
        .or_else(|| body["player"].as_str())
        .or_else(|| body["experience"].as_str())
        .or_else(|| fact["summary"].as_str())
        .unwrap_or_default();
    let title = body["title"]
        .as_str()
        .filter(|title| !title.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| content.trim().chars().take(80).collect::<String>());
    Ok(
        json!({"id":id,"role_id":role,"memory_type":"long_term","content":content,"title":title,
        "tags":body["tags"].as_array().map(Vec::as_slice).unwrap_or_default(),
        "current_revision_id":version.to_string(),"summary":correction.or_else(||fact["summary"].as_str()),
        "presentation":{"view":"current","reason":"current","correction_authority_active":correction.is_some()},
        "metadata":fact_metadata(fact),"created_at":fact["created_at"]}),
    )
}

pub(super) async fn memory(
    chat: &ChatAccount,
    operation: &str,
    input: &Value,
) -> DomainResult<Value> {
    if operation == "memory_history" {
        role(chat, input)?;
        return Ok(
            json!({"view":"history","items":[],"offset":input["offset"],"limit":input["limit"],
            "has_more":false,"current_count":0,"history_count":0,"as_of":jiff::Timestamp::now().as_second()}),
        );
    }
    let id = input["id"].as_i64().filter(|id| *id > 0);
    if operation == "read_diary_entry" {
        let (local, date, _) = lookup(chat, id.ok_or_else(invalid)?, "diary")?;
        let (_, remote, snapshot) = role(chat, &json!({"role_id":local}))?;
        let date = day(&json!(date))?;
        let version = snapshot["timeline_version"].as_i64().unwrap_or(0);
        let path = format!(
            "roles/{remote}/timeline?diary_month={}",
            date.first_of_month()
        );
        let row = read(chat, local, &path, version).await?;
        let day = date.to_string();
        let entry = item_list(&row, "diaries")?
            .iter()
            .find(|entry| entry["day"] == day)
            .ok_or_else(|| T2Error::NotFound("shared diary".into()))?;
        return chat.write(|db| {
            diary_entry(
                db,
                chat.owner(),
                local,
                entry,
                row["revision"].as_i64().unwrap_or(version),
            )
        });
    }
    let (local, remote, snapshot) = role(chat, input)?;
    let version = snapshot["timeline_version"].as_i64().unwrap_or(0);
    let path = format!("roles/{remote}/timeline");
    if matches!(operation, "correct_memory" | "forget_memory") {
        let id = id.ok_or_else(invalid)?;
        let (owner_role, fact, current) = lookup(chat, id, "memory")?;
        let revision = match input["expected_revision_id"].as_str() {
            Some(expected) => expected.parse::<i64>().map_err(|_| invalid())?,
            None if operation == "forget_memory" => current,
            None => return Err(invalid()),
        };
        if owner_role != local || revision != current {
            return Err(T2Error::LocalRoleConflict);
        }
        let fact = Uuid::parse_str(&fact).map_err(|_| invalid())?;
        let correction = if operation == "correct_memory" {
            Some(
                input["content"]
                    .as_str()
                    .or_else(|| input["summary"].as_str())
                    .ok_or_else(invalid)?,
            )
        } else {
            None
        };
        let result: Value = shared_game::request(
            chat,
            Method::PUT,
            &format!("roles/{remote}/facts/{fact}"),
            Some(&json!({"revision":revision,"correction":correction})),
        )
        .await?;
        shared_game::sync(chat).await?;
        let row = read(chat, local, &path, version).await?;
        if result["forgotten"] == true {
            return Ok(json!({"forgotten":true,"id":id,"role_id":local}));
        }
        let fact = item_list(&row, "facts")?
            .iter()
            .find(|entry| entry["fact_id"] == json!(fact))
            .ok_or(T2Error::LocalRoleConflict)?;
        return chat.write(|db| fact_entry(db, chat.owner(), local, fact));
    }
    if operation == "read_diaries" {
        let first = if input["month"].is_null() {
            let current = read(chat, local, &path, version).await?;
            day(&current["today"])?.first_of_month()
        } else {
            month(&input["month"])?
        };
        let month_path = format!("{path}?diary_month={first}");
        let row = read(chat, local, &month_path, version).await?;
        let today = day(&row["today"])?;
        let diaries = item_list(&row, "diaries")?;
        let latest = diaries.first().and_then(|entry| day(&entry["day"]).ok());
        let selected = if input["date"].is_null() {
            latest.unwrap_or(today)
        } else {
            day(&input["date"])?
        };
        let selected_day = selected.to_string();
        let entry = diaries.iter().find(|entry| entry["day"] == selected_day);
        let revision = row["revision"].as_i64().unwrap_or(version);
        let dates: Vec<_> = diaries.iter().map(|entry| &entry["day"]).collect();
        let (entry, lineage) = match entry {
            Some(entry) => chat.write(|db| {
                Ok((
                    Some(diary_entry(db, chat.owner(), local, entry, revision)?),
                    active_diary_lineage(db, chat.owner(), local)?,
                ))
            })?,
            None => (
                None,
                chat.read(|db| active_diary_lineage(db, chat.owner(), local))?,
            ),
        };
        return Ok(
            json!({"role_id":local,"role_archived":snapshot["archived_at"].is_string(),"shared":true,
            "lineage_id":lineage,"month":first.strftime("%Y-%m").to_string(),"selected_date":selected,
            "entry_dates":dates,"selected_entry":entry,"latest_date":latest,"diary_context":diary_context(&row)}),
        );
    }
    let row = read(chat, local, &path, version).await?;
    chat.write(|db| timeline_view(db, chat.owner(), local, &snapshot, &row, version))
}

fn active_diary_lineage(db: &Connection, owner: &str, role: i64) -> DomainResult<Option<String>> {
    Ok(db
        .query_row(
            "SELECT lineage_id FROM chat_chapter WHERE user_id=?1 AND role_id=?2
         AND status='active' AND active_marker='active'",
            params![owner, role],
            |record| record.get(0),
        )
        .optional()?
        .flatten())
}

fn timeline_view(
    db: &Transaction<'_>,
    owner: &str,
    local: i64,
    snapshot: &Value,
    row: &Value,
    version: i64,
) -> DomainResult<Value> {
    let facts = item_list(row, "facts")?
        .iter()
        .map(|entry| fact_entry(db, owner, local, entry))
        .collect::<DomainResult<Vec<_>>>()?;
    let revision = row["revision"].as_i64().unwrap_or(version);
    let diaries = item_list(row, "diaries")?
        .iter()
        .map(|entry| diary_entry(db, owner, local, entry, revision))
        .collect::<DomainResult<Vec<_>>>()?;
    Ok(
        json!({"role_archived":snapshot["archived_at"].is_string(),"shared":true,"short_term":[],"long_term":facts,"diary":diaries,
        "diary_context":diary_context(row),"persona":{},"relationship_state":{},
        "memory_view":{"current_count":facts.len(),"history_count":0,"has_more":row["next_fact"].is_string(),"as_of":jiff::Timestamp::now().as_second()},
        "stats":{"short_term_count":0,"long_term_count":facts.len(),"diary_count":diaries.len()}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fact_metadata_includes_supported_kinds_and_valid_days() {
        for kind in ["chat", "life"] {
            assert_eq!(
                fact_metadata(&json!({"kind":kind,"day":"2024-02-29"})),
                json!({"shared":true,"fact_kind":kind,"local_day":"2024-02-29"})
            );
        }
    }

    #[test]
    fn fact_metadata_omits_missing_or_invalid_fields_independently() {
        assert_eq!(fact_metadata(&json!({})), json!({"shared":true}));
        assert_eq!(
            fact_metadata(&json!({"kind":"other","day":"2026-02-29"})),
            json!({"shared":true})
        );
        assert_eq!(
            fact_metadata(&json!({"kind":1,"day":"2026-11-24"})),
            json!({"shared":true,"local_day":"2026-11-24"})
        );
        assert_eq!(
            fact_metadata(&json!({"kind":"chat","day":null})),
            json!({"shared":true,"fact_kind":"chat"})
        );
    }
}

#[cfg(test)]
#[path = "shared_timeline_tests.rs"]
mod timeline_tests;
