use rusqlite::{params, Connection};
use serde_json::{Map, Value};

use super::{ensure_config, patch_text, profile_column};
use t2_rules::role_profile::{PROFILE_SUMMARY_LIMIT, PROFILE_TEXT};
use crate::{
    role_assets::{field_text, trim_limit},
    DomainResult,
};

pub(super) fn patch_profile(
    tx: &Connection,
    owner: &str,
    role: i64,
    object: &Map<String, Value>,
) -> DomainResult<()> {
    let summaries = object.get("summaries").and_then(Value::as_object);
    for (key, limit) in PROFILE_TEXT {
        let column = profile_column(key);
        let profile = object.get(column).or_else(|| object.get(key));
        let summary = summaries.and_then(|obj| obj.get(key));
        let next = profile
            .map(|value| field_text(value, limit, false))
            .transpose()?;
        if let Some(text) = &next {
            patch_text(tx, owner, role, column, Some(text))?;
        }
        if next.is_some() || summary.is_some() {
            let summary = summary
                .map(|value| field_text(value, PROFILE_SUMMARY_LIMIT, false))
                .transpose()?
                .filter(|value| !value.is_empty());
            let fallback = trim_limit(next.as_deref().unwrap_or(""), PROFILE_SUMMARY_LIMIT);
            patch_text(
                tx,
                owner,
                role,
                &format!("{key}_summary"),
                Some(summary.as_deref().unwrap_or(&fallback)),
            )?;
        }
    }
    Ok(())
}

pub(in crate::role_assets) fn save_card_profile(
    tx: &Connection,
    owner: &str,
    role: i64,
    card: &Value,
    base: [f64; 6],
) -> DomainResult<()> {
    ensure_config(tx, owner, role)?;
    tx.execute(
        "UPDATE role_character SET role_name=?3,tags=?4,profile_revision=profile_revision+1,
         base_valence=?5,base_arousal=?6,base_control=?7,base_trust=?8,base_distance=?9,base_boundary=?10,
         updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE owner_user_id=?1 AND role_id=?2",
        params![owner,role,card["name"].as_str(),card["tags"].to_string(),base[0],base[1],base[2],base[3],base[4],base[5]],
    )?;
    for key in ["role_name_en", "source_work", "interaction_mode"] {
        patch_text(tx, owner, role, key, card[key].as_str())?;
    }
    for (key, _) in PROFILE_TEXT {
        let column = profile_column(key);
        patch_text(tx, owner, role, column, card["profile"][key].as_str())?;
        patch_text(
            tx,
            owner,
            role,
            &format!("{key}_summary"),
            card["summaries"][key].as_str(),
        )?;
    }
    Ok(())
}
