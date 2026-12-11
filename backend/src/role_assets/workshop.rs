//! Commit a confirmed workshop draft as one account-scoped transaction.
use jiff::Timestamp;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use t2_rules::role_profile::{MEMORY_LIMIT, ROLE_SHORT_TEXT_LIMIT};

use super::{
    card::{self, FORMAT},
    field_text, invalid,
    media::{PreparedMedia, MEDIA_URL_PREFIX, STICKER_LIMIT},
    missing,
    roles::{insert_role, normalize_role_name_en, save_card_profile, DEFAULT_DELTAS, DIMENSIONS},
    RoleAssets,
};
use crate::{DomainResult, T2Error};

use crate::workshop::CREATION_SCOPE as SCOPE;

impl RoleAssets<'_> {
    pub fn finish_workshop_avatar(
        &self,
        claim: &crate::runtime::lease::Claim,
        role_id: i64,
        original: &[u8],
    ) -> DomainResult<Value> {
        use crate::workshop::avatar::{self, Outcome};
        let pair = crate::domain::image_processing::process_role_image_pair(original)?;
        let original = PreparedMedia::image(original, false)?;
        let portrait = PreparedMedia::image(&pair.portrait_jpeg, false)?;
        let avatar_image = PreparedMedia::image(&pair.avatar_jpeg, false)?;
        let avatar_url = avatar_image.url();
        let portrait_url = portrait.url();
        let result = json!({"avatar_url":avatar_url,"portrait_url":portrait_url,
            "original_url":original.url(),"original_asset_id":original.digest});
        let owner = self.owner();
        let (saved, previous_media) = self.db.write(self.gate, self.stamp, |tx| {
            let previous_media = self.role_image_keys(tx, role_id)?;
            let saved = avatar::settle(tx, owner, claim, role_id, Timestamp::now(), |tx| {
                for media in [&original, &portrait, &avatar_image] {
                    self.persist_media(tx, media)?;
                }
                super::media::link_role_original(tx, owner, role_id, &original.digest)?;
                super::roles::ensure_config(tx, owner, role_id)?;
                super::media::update_role_image_pair(tx, owner, role_id, Some(&portrait_url), Some(&avatar_url))?;
                Ok(Outcome::Succeeded { avatar_url: &avatar_url, result: &result })
            })?;
            Ok((saved, previous_media))
        })?;
        self.prune_media(&previous_media);
        Ok(saved)
    }

    pub fn upload_workshop_reference(&self, bytes: &[u8]) -> DomainResult<Value> {
        if bytes.len() > STICKER_LIMIT {
            return Err(T2Error::LocalPayloadTooLarge);
        }
        let media = PreparedMedia::image(bytes, false)?;
        self.db.write(self.gate, self.stamp, |tx| {
            self.persist_media(tx, &media)?;
            tx.execute(
                "UPDATE upload_asset SET purpose='local_workshop_reference'
                 WHERE owner_user_id=?1 AND storage_key=?2",
                params![self.owner(), media.digest],
            )?;
            Ok(json!({"reference":{"url":media.url(),"mime_type":media.mime,"source":"manual_upload"}}))
        })
    }

    pub fn create_workshop_role(&self, payload: &Value) -> DomainResult<Value> {
        let owner = self.owner();
        let token = field_text(&payload["creation_token"], 128, true)?;
        let hash = format!("{:x}", Sha256::digest(format!("{SCOPE}:{owner}:{token}")));
        let receipt = &hash[..32];

        self.db.write(self.gate, self.stamp, |tx| {
            let prior: Option<String> = tx.query_row(
                "SELECT result_json FROM workshop_task WHERE owner_user_id=?1 AND task_id=?2 AND queue_scope=?3",
                params![owner, receipt, SCOPE], |row| row.get(0),
            ).optional()?;
            if let Some(prior) = prior {
                let result: Value = serde_json::from_str(&prior)?;
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM role_character WHERE owner_user_id=?1 AND role_id=?2)",
                    params![owner, result["character_id"].as_i64()], |row| row.get(0),
                )?;
                return if exists { Ok(result) } else { Err(missing()) };
            }
            let card = normalize_draft(payload)?;
            let (role, lineage) = insert_role(tx, owner, &card.id, card.value["name"].as_str().unwrap_or_default(), card.base)?;
            save_card_profile(tx, owner, role, &card.value, card.base)?;
            if let Some(references) = payload.get("appearance_references") {
                let references = references.as_array().filter(|rows| rows.len() <= 3)
                    .ok_or_else(|| invalid("invalid appearance references"))?;
                let mut urls = Vec::new();
                for item in references {
                    let url = item["url"].as_str().ok_or_else(|| invalid("invalid reference URL"))?;
                    let digest = url.strip_prefix(MEDIA_URL_PREFIX)
                        .ok_or_else(|| invalid("invalid reference URL"))?;
                    let exists: bool = tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM upload_asset WHERE owner_user_id=?1
                         AND storage_key=?2 AND purpose='local_workshop_reference')",
                        params![owner, digest], |row| row.get(0),
                    )?;
                    if !exists { return Err(missing()); }
                    if !urls.contains(&url) { urls.push(url); }
                }
                let evidence: Vec<_> = urls.iter().map(|url| json!({
                    "url":url,"origin":"user_confirmed","status":"accepted","evidence_version":1
                })).collect();
                tx.execute("UPDATE role_config SET visual_reference_urls=?3,visual_reference_evidence=?4
                    WHERE owner_user_id=?1 AND role_id=?2",
                    params![owner, role, serde_json::to_string(&urls)?, serde_json::to_string(&evidence)?])?;
            }
            tx.execute("UPDATE role_character SET origin_type='workshop' WHERE owner_user_id=?1 AND role_id=?2", params![owner, role])?;
            tx.execute("UPDATE bond SET allow_intimate_relationship=?3 WHERE user_id=?1 AND character_id=?2",
                params![owner, role, payload["allow_intimate_relationship"] == true])?;
            card::store_seed_memories(tx, owner, role, &lineage, &card.value["initial_memories"])?;
            if let Some(items) = payload.get("event_deltas") {
                let mut events = std::collections::HashSet::new();
                for item in items.as_array().ok_or_else(|| invalid("invalid event deltas"))? {
                    let event = item["delta_type"].as_str().ok_or_else(|| invalid("missing event type"))?;
                    if !events.insert(event) || !DEFAULT_DELTAS.iter().any(|(key, _)| *key == event) {
                        return Err(invalid("invalid or duplicate event type"));
                    }
                    let mut values = [0.; 6];
                    for (index, key) in DIMENSIONS.iter().enumerate() {
                        values[index] = item[*key].as_f64().filter(|v| (-1.0..=1.0).contains(v))
                            .ok_or_else(|| invalid("invalid event delta"))?;
                    }
                    tx.execute("UPDATE character_delta SET delta_valence=?4,delta_arousal=?5,delta_control=?6,
                        delta_trust=?7,delta_distance=?8,delta_boundary=?9 WHERE owner_user_id=?1 AND role_id=?2 AND event_type=?3",
                        params![owner,role,event,values[0],values[1],values[2],values[3],values[4],values[5]])?;
                }
            }
            if let Some(stickers) = payload.get("user_sticker_ids") {
                let stickers = stickers.as_array().filter(|rows| rows.len() <= 12)
                    .ok_or_else(|| invalid("invalid sticker selection"))?;
                let mut ids = std::collections::HashSet::new();
                for (order, id) in stickers.iter().enumerate() {
                    let id = id.as_i64().filter(|id| *id > 0 && ids.insert(*id))
                        .ok_or_else(|| invalid("invalid sticker ID"))?;
                    if tx.execute("INSERT INTO role_sticker(owner_user_id,role_id,asset_url,label,source_type,source_url,
                        mime_type,content_sha256,size_bytes,display_order,created_at,updated_at)
                        SELECT owner_user_id,?2,asset_url,label,'user_selected_workshop','',mime_type,content_sha256,
                        size_bytes,?4,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM user_sticker WHERE owner_user_id=?1 AND id=?3",
                        params![owner,role,id,order])? != 1 {
                        return Err(T2Error::LocalRoleConflict);
                    }
                }
            }
            let avatar_task = if payload["generate_avatar"] == true {
                Some(crate::workshop::avatar::create(tx, owner, role, Timestamp::now())?)
            } else {
                None
            };
            let result = json!({"character_id":role,"name":card.value["name"],
                "avatar_task":avatar_task});
            tx.execute("INSERT INTO workshop_task(task_id,owner_user_id,queue_scope,kind,state,phase,
                payload_version,request_json,shards_json,shared_json,result_json,warnings_json,
                started_at_ms,finished_at_ms,attempt_count,created_at,updated_at)
                VALUES (?1,?2,?3,'creation','succeeded','',1,'{}','[]','{}',?4,'[]',?5,?5,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![receipt,owner,SCOPE,result.to_string(),Timestamp::now().as_millisecond()])?;
            Ok(result)
        })
    }
}

pub(super) fn normalize_draft(payload: &Value) -> DomainResult<card::Card> {
    let source = field_text(&payload["source_work"], ROLE_SHORT_TEXT_LIMIT, true)?;
    let profile = payload["profile"]
        .as_object()
        .ok_or_else(|| invalid("missing profile"))?;
    let mut fields = Map::new();
    for key in [
        "background",
        "speech_pattern",
        "world_setting",
        "extra_rules",
    ] {
        let value = profile
            .get(key)
            .filter(|value| value.as_str().is_some_and(|s| !s.trim().is_empty()))
            .ok_or_else(|| invalid("incomplete profile"))?;
        fields.insert(key.into(), value.clone());
    }
    fields.insert("appearance".into(), json!(""));
    for key in [
        "allow_intimate_relationship",
        "generate_avatar",
        "immersion",
    ] {
        if payload.get(key).is_some_and(|value| !value.is_boolean()) {
            return Err(invalid("invalid workshop option"));
        }
    }
    for key in ["sticker_references"] {
        if payload
            .get(key)
            .is_some_and(|value| !value.as_array().is_some_and(Vec::is_empty))
        {
            return Err(invalid("unsupported workshop reference"));
        }
    }
    let memories = payload["selected_memories"]
        .as_array()
        .filter(|rows| rows.len() <= MEMORY_LIMIT)
        .ok_or_else(|| invalid("invalid memory selection"))?;
    let mut seeds = Vec::with_capacity(memories.len());
    for item in memories {
        let title = item["display_title"].as_str().unwrap_or_default();
        seeds.push(json!({
            "title": title.chars().take(128).collect::<String>(),
            "content": item["content"],
            "tags": item.get("tags").cloned().unwrap_or_else(|| json!([])),
            "confidence": item.get("confidence").cloned().unwrap_or_else(|| json!(0.7)),
        }));
    }
    let mut card = json!({
        "format":FORMAT, "version":1, "card_id":Uuid::new_v4(), "name":payload["name"],
        "source_work":source, "interaction_mode":if payload["immersion"] == false {"scene"} else {"remote"},
        "profile":fields, "initial_memories":seeds
    });
    if let Some(name) = payload.get("role_name_en") {
        card["role_name_en"] = json!(normalize_role_name_en(&field_text(
            name,
            super::ROLE_SHORT_TEXT_LIMIT,
            false
        )?));
    }
    for (from, to) in [
        ("base_values", "base_values"),
        ("seed_tags", "tags"),
        ("summaries", "summaries"),
    ] {
        if let Some(value) = payload.get(from) {
            card[to] = value.clone();
        }
    }
    card::normalize(card)
}
