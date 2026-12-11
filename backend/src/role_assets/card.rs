use std::{collections::BTreeMap, io::Cursor};

use image::{
    imageops::{self, FilterType},
    DynamicImage, Rgb, RgbImage,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, value::RawValue, Map, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use t2_rules::role_profile::{
    CARD_NAME_LIMIT, CARD_PROFILE_METADATA, MEMORY_LIMIT, MEMORY_TITLE_LIMIT, PROFILE_SUMMARY_LIMIT,
    PROFILE_TEXT,
};

use crate::{
    composite_onto_rgb_background, decode_oriented_image, encode_jpeg, inspect_image_header,
    DomainResult, T2Error,
};

use super::{
    field_text, invalid,
    media::PreparedMedia,
    project_rows,
    roles::{
        ensure_config, fetch_role, insert_role, require_role_idle, role_base, save_card_profile,
        BASE_VALUES, DIMENSIONS,
    },
    tags, trim_limit, RoleAssets, CARD_TAG_LIMIT, MEMORY_CONTENT_LIMIT, MEMORY_TAG_LIMIT,
    ROLE_SHORT_TEXT_LIMIT,
};

pub const CARD_FILE_LIMIT: usize = 22 * 1024 * 1024;
pub const CARD_REQUEST_LIMIT: usize = 24 * 1024 * 1024;
pub(super) const FORMAT: &str = "tango-for-two.role-card";

fn allowed<'a>(value: &'a Value, keys: &[&str]) -> DomainResult<&'a Map<String, Value>> {
    value
        .as_object()
        .filter(|map| map.keys().all(|key| keys.contains(&key.as_str())))
        .ok_or_else(|| invalid("unsupported card fields"))
}

fn bounded_number(value: Option<&Value>, default: f64, min: f64) -> DomainResult<f64> {
    match value {
        None => Ok(default),
        Some(value) => value
            .as_f64()
            .filter(|v| (min..=1.0).contains(v))
            .ok_or_else(|| invalid("invalid card number")),
    }
}

pub(super) struct Card {
    pub(super) value: Value,
    pub(super) id: Uuid,
    pub(super) base: [f64; 6],
    portrait: Option<CardPortrait>,
}

impl Card {
    pub(super) fn shared_profile(&self) -> Value {
        let mut profile = self.value["profile"].clone();
        for key in CARD_PROFILE_METADATA {
            profile[key] = self.value[key].clone();
        }
        profile
    }
}

struct CardPortrait {
    original: Vec<u8>,
    mime: &'static str,
    pixels: DynamicImage,
}

fn parse(raw: &[u8]) -> DomainResult<Card> {
    if raw.len() > CARD_FILE_LIMIT {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    let raw: &RawValue = serde_json::from_slice(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(raw))
        .map_err(|_| invalid("invalid card JSON"))?;
    let value = crate::contracts::unique_json::parse_unique(raw, 0)
        .map_err(|_| invalid("invalid card JSON"))?;
    normalize(value)
}

pub(super) fn normalize(mut value: Value) -> DomainResult<Card> {
    let object = allowed(
        &value,
        &[
            "format",
            "version",
            "card_id",
            "name",
            "role_name_en",
            "source_work",
            "interaction_mode",
            "profile",
            "summaries",
            "base_values",
            "tags",
            "initial_memories",
            "portrait",
        ],
    )?;
    if value["format"] != FORMAT
        || value["version"].as_u64() != Some(1)
        || !matches!(value["interaction_mode"].as_str(), Some("remote" | "scene"))
    {
        return Err(invalid("invalid card format or version"));
    }
    let id = value["card_id"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| invalid("invalid card identity"))?;
    let name = field_text(&value["name"], CARD_NAME_LIMIT, true)?;
    let optional_text = |key, limit| {
        object
            .get(key)
            .map(|v| field_text(v, limit, false))
            .transpose()
            .map(Option::unwrap_or_default)
    };
    let role_name_en = optional_text("role_name_en", ROLE_SHORT_TEXT_LIMIT)?;
    let source_work = optional_text("source_work", ROLE_SHORT_TEXT_LIMIT)?;
    let keys = PROFILE_TEXT.map(|(key, _)| key);
    let profile = allowed(&value["profile"], &keys)?;
    if profile.len() != keys.len() {
        return Err(invalid("incomplete card profile"));
    }
    let summaries = object
        .get("summaries")
        .map(|v| allowed(v, &keys))
        .transpose()?;
    let mut normalized_profile = Map::new();
    let mut normalized_summaries = Map::new();
    for (key, limit) in PROFILE_TEXT {
        let text = field_text(&profile[key], limit, false)?;
        let summary = summaries
            .and_then(|map| map.get(key))
            .map(|v| field_text(v, PROFILE_SUMMARY_LIMIT, false))
            .transpose()?
            .unwrap_or_else(|| trim_limit(&text, 120));
        normalized_profile.insert(key.into(), json!(text));
        normalized_summaries.insert(key.into(), json!(summary));
    }
    let bases = object
        .get("base_values")
        .map(|v| allowed(v, &DIMENSIONS))
        .transpose()?;
    let mut base = BASE_VALUES;
    let mut base_json = BTreeMap::new();
    for (index, key) in DIMENSIONS.iter().enumerate() {
        base[index] = bounded_number(
            bases.and_then(|map| map.get(*key)),
            base[index],
            if index == 0 { -1.0 } else { 0.0 },
        )?;
        base_json.insert(*key, base[index]);
    }
    let card_tags = object
        .get("tags")
        .map(|v| tags(v, CARD_TAG_LIMIT))
        .transpose()?
        .unwrap_or_default();
    let mut memories = Vec::new();
    if let Some(value) = object.get("initial_memories") {
        for memory in value
            .as_array()
            .filter(|v| v.len() <= MEMORY_LIMIT)
            .ok_or_else(|| invalid("invalid initial memories"))?
        {
            let fields = allowed(memory, &["title", "content", "tags", "confidence"])?;
            let title = fields
                .get("title")
                .map(|v| field_text(v, MEMORY_TITLE_LIMIT, false))
                .transpose()?
                .unwrap_or_default();
            memories.push(
                json!({"title":title,"content":field_text(&memory["content"],MEMORY_CONTENT_LIMIT,true)?,
                "tags":fields.get("tags").map(|v|tags(v,MEMORY_TAG_LIMIT)).transpose()?.unwrap_or_default(),
                "confidence":bounded_number(fields.get("confidence"),0.7,0.0)?}),
            );
        }
    }
    let portrait = if value["portrait"].is_null() {
        None
    } else {
        let portrait = allowed(&value["portrait"], &["mime_type", "data_base64"])?;
        if portrait.len() != 2 {
            return Err(invalid("invalid portrait fields"));
        }
        let encoded = portrait["data_base64"]
            .as_str()
            .ok_or_else(|| invalid("invalid portrait encoding"))?;
        if encoded.len() > (crate::MAX_IMAGE_BYTES.div_ceil(3) * 4) {
            return Err(T2Error::LocalPayloadTooLarge);
        }
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|_| invalid("invalid portrait encoding"))?;
        let (format, _, _) = inspect_image_header(&bytes)?;
        let mime = match format {
            image::ImageFormat::Png => "image/png",
            image::ImageFormat::WebP => "image/webp",
            image::ImageFormat::Jpeg => "image/jpeg",
            _ => return Err(invalid("unsupported card portrait")),
        };
        if portrait["mime_type"] != mime {
            return Err(invalid("portrait MIME mismatch"));
        }
        let animated = match format {
            image::ImageFormat::Png => image::codecs::png::PngDecoder::new(Cursor::new(&bytes))
                .and_then(|decoder| decoder.is_apng()),
            image::ImageFormat::WebP => image::codecs::webp::WebPDecoder::new(Cursor::new(&bytes))
                .map(|decoder| decoder.has_animation()),
            _ => Ok(false),
        }
        .map_err(|_| invalid("invalid portrait encoding"))?;
        if animated {
            return Err(invalid("animated card portrait"));
        }
        let pixels =
            decode_oriented_image(&bytes, format).map_err(|_| invalid("invalid portrait"))?;
        let pixels = DynamicImage::ImageRgb8(composite_onto_rgb_background(&pixels));
        Some(CardPortrait {
            original: bytes,
            mime,
            pixels,
        })
    };
    value["card_id"] = json!(id.to_string());
    value["name"] = json!(name);
    value["source_work"] = json!(source_work);
    value["role_name_en"] = json!(role_name_en);
    value["profile"] = json!(normalized_profile);
    value["summaries"] = json!(normalized_summaries);
    value["base_values"] = json!(base_json);
    value["initial_memories"] = json!(memories);
    value["tags"] = json!(card_tags);
    if portrait.is_none() {
        value["portrait"] = Value::Null;
    }
    Ok(Card {
        value,
        id,
        base,
        portrait,
    })
}

fn render_card_media(image: &DynamicImage) -> DomainResult<(Vec<u8>, Vec<u8>)> {
    let contained = image.resize(480, 680, FilterType::Lanczos3).to_rgb8();
    let mut portrait = RgbImage::from_pixel(480, 680, Rgb([245, 244, 241]));
    imageops::replace(
        &mut portrait,
        &contained,
        i64::from((480 - contained.width()) / 2),
        i64::from((680 - contained.height()) / 2),
    );
    let avatar = image
        .resize_to_fill(480, 480, FilterType::Lanczos3)
        .to_rgb8();
    Ok((encode_jpeg(&portrait, 92)?, encode_jpeg(&avatar, 92)?))
}

fn target(tx: &Connection, owner: &str, card: &Uuid) -> DomainResult<Option<i64>> {
    Ok(tx
        .query_row(
            "SELECT role_id FROM role_character WHERE owner_user_id=?1 AND card_id=?2",
            params![owner, card.to_string()],
            |r| r.get(0),
        )
        .optional()?)
}

fn revision(tx: &Connection, owner: &str, role: i64, detail: &Value) -> DomainResult<String> {
    let state: (i64, String) = tx.query_row(
        "SELECT id,updated_at FROM role_character WHERE owner_user_id=?1 AND role_id=?2",
        params![owner, role],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(
            state,
            detail,
            role_base(tx, owner, role)?
        ))?)
    ))
}

fn overwrite_allowed(
    tx: &Connection,
    owner: &str,
    role: i64,
    detail: &Value,
    card: &Card,
) -> DomainResult<Option<&'static str>> {
    if !detail["archived_at"].is_null() {
        return Ok(Some("这位角色当前不可编辑，可另存一份"));
    }
    if detail["interaction_mode"] != card.value["interaction_mode"] {
        return Ok(Some("交流方式不同，可另存一份"));
    }
    match require_role_idle(tx, owner, role) {
        Ok(()) => Ok(None),
        Err(T2Error::LocalRoleConflict) => Ok(Some("角色正忙，请稍后再试")),
        Err(error) => Err(error),
    }
}

fn card_header(card: &Card, include_preview: bool) -> DomainResult<Value> {
    let preview = card
        .portrait
        .as_ref()
        .filter(|_| include_preview)
        .map(|image| {
            let pixels = image
                .pixels
                .resize(320, 320, FilterType::Lanczos3)
                .to_rgb8();
            encode_jpeg(&pixels, 92)
                .map(|bytes| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
        })
        .transpose()?;
    Ok(json!({"card_id":card.id,"name":card.value["name"],"source_work":card.value["source_work"],
        "interaction_mode":card.value["interaction_mode"],"initial_memory_count":card.value["initial_memories"].as_array().unwrap().len(),
        "portrait_present":card.portrait.is_some(),"portrait_preview":preview}))
}

pub fn prepare_shared_card(
    raw: &[u8],
    action: &str,
) -> DomainResult<(Value, Value, Option<Value>)> {
    let card = parse(raw)?;
    let header = card_header(&card, action == "preview")?;
    let mut memories = card.value["initial_memories"].clone();
    for (index, memory) in memories.as_array_mut().into_iter().flatten().enumerate() {
        memory["source_id"] = json!(format!("card-seed-{index}"));
    }
    let media = card
        .portrait
        .as_ref()
        .filter(|_| !matches!(action, "preview" | "skip"))
        .map(|image| {
            let (portrait, thumbnail) = render_card_media(&image.pixels)?;
            Ok::<_, T2Error>(json!({"original":STANDARD.encode(&image.original),
            "portrait":STANDARD.encode(portrait),"thumbnail":STANDARD.encode(thumbnail)}))
        })
        .transpose()?;
    Ok((
        header,
        json!({"name":card.value["name"],"profile":card.shared_profile(),"initial_memories":memories}),
        media,
    ))
}

impl RoleAssets<'_> {
    pub fn preview_card(&self, raw: &[u8]) -> DomainResult<Value> {
        let card = parse(raw)?;
        let mut header = card_header(&card, true)?;
        self.db.read(self.gate,self.stamp,|conn|{
            let owner=self.owner();
            let mut existing=Value::Null;
            let mut change=None;
            let mut reason=None;
            if let Some(role)=target(conn,owner,&card.id)? {
                let detail=fetch_role(conn,owner,role)?;
                change=Some(revision(conn,owner,role,&detail)?);
                reason=overwrite_allowed(conn,owner,role,&detail,&card)?;
                existing=json!({"role_id":role,"role_name":detail["role_name"]});
            }
            header["existing_role"] = existing;
            header["can_overwrite"] = json!(change.is_some() && reason.is_none());
            header["overwrite_reason"] = json!(reason);
            header["target_revision"] = json!(change);
            Ok(header)
        })
    }

    pub fn import_card(
        &self,
        raw: &[u8],
        action: &str,
        target_revision: Option<&str>,
    ) -> DomainResult<Value> {
        if !matches!(action, "create" | "copy" | "overwrite" | "skip") {
            return Err(invalid("invalid import action"));
        }
        let card = parse(raw)?;
        let portrait = card.portrait.as_ref().filter(|_| action != "skip");
        let pair = portrait
            .map(|image| render_card_media(&image.pixels))
            .transpose()?;
        let media = portrait
            .zip(pair.as_ref())
            .map(|(original, (portrait, avatar))| {
                (
                    PreparedMedia::from_verified_image(&original.original, original.mime),
                    PreparedMedia::from_verified_image(portrait, "image/jpeg"),
                    PreparedMedia::from_verified_image(avatar, "image/jpeg"),
                )
            });
        let owner = self.owner();
        let (result, previous_media) = self.db.write(self.gate, self.stamp, |tx| {
            let existing = target(tx, owner, &card.id)?;
            let mut result_card = card.id;
            let mut use_avatar = true;
            let (role, lineage) = match action {
                "overwrite" | "skip" => {
                    let role = existing.ok_or(T2Error::LocalRoleConflict)?;
                    let detail = fetch_role(tx, owner, role)?;
                    if Some(revision(tx, owner, role, &detail)?.as_str()) != target_revision {
                        return Err(T2Error::LocalRoleConflict);
                    }
                    if action == "skip" {
                        return Ok((json!({"role_id":role,"card_id":result_card,"action":action}), Vec::new()));
                    }
                    if overwrite_allowed(tx, owner, role, &detail, &card)?.is_some() {
                        return Err(T2Error::LocalRoleConflict);
                    }
                    use_avatar = detail["avatar_url"].is_null();
                    (role, None)
                }
                "create" if existing.is_some() => return Err(T2Error::LocalRoleConflict),
                _ => {
                    if action == "copy" {
                        result_card = Uuid::new_v4();
                    }
                    let (role, lineage) = insert_role(
                        tx,
                        owner,
                        &result_card,
                        card.value["name"].as_str().unwrap(),
                        card.base,
                    )?;
                    (role, Some(lineage))
                }
            };
            let previous_media = if media.is_some() { self.role_image_keys(tx, role)? } else { Vec::new() };
            ensure_config(tx, owner, role)?;
            save_card_profile(tx, owner, role, &card.value, card.base)?;
            if let Some(lineage) = lineage {
                store_seed_memories(tx, owner, role, &lineage, &card.value["initial_memories"])?;
            }
            if let Some((original, portrait, avatar)) = &media {
                self.persist_media(tx, original)?;
                super::media::link_role_original(tx, owner, role, &original.digest)?;
                self.persist_media(tx, portrait)?;
                let avatar = if use_avatar {
                    self.persist_media(tx, avatar)?;
                    Some(avatar.url())
                } else {
                    None
                };
                tx.execute(
                    "UPDATE role_config SET portrait_url=?3,avatar_url=coalesce(?4,avatar_url),
                    media_revision=media_revision+1 WHERE owner_user_id=?1 AND role_id=?2",
                    params![owner, role, portrait.url(), avatar],
                )?;
            }
            Ok((json!({"role_id":role,"card_id":result_card,"action":action}), previous_media))
        })?;
        self.prune_media(&previous_media);
        Ok(result)
    }

    pub fn export_card(&self, role: i64) -> DomainResult<Value> {
        self.export_card_with_seeds(role, None)
    }

    pub fn export_shared_card(&self, role: i64, seeds: &Value) -> DomainResult<Value> {
        self.export_card_with_seeds(role, Some(seeds))
    }

    fn export_card_with_seeds(&self, role: i64, shared: Option<&Value>) -> DomainResult<Value> {
        let value=self.db.read(self.gate,self.stamp,|conn|{
            let owner=self.owner();
            let detail=fetch_role(conn,owner,role)?;
            let stored_id:String=conn.query_row("SELECT card_id FROM role_character WHERE owner_user_id=?1 AND role_id=?2",
                params![owner,role],|r|r.get(0))?;
            let id=Uuid::parse_str(&stored_id).map_err(|_|invalid("invalid stored card identity"))?;
            let profile=PROFILE_TEXT.iter().map(|(key,_)|(key.to_string(),detail[*key].clone())).collect::<Map<_,_>>();
            let mut summaries=detail["summaries"].clone();
            for (key,_) in PROFILE_TEXT {
                if summaries[key].as_str().unwrap_or("").is_empty() {
                    summaries[key]=json!(trim_limit(detail[key].as_str().unwrap_or(""),120));
                }
            }
            let base=role_base(conn,owner,role)?;
            let values = shared.map(|seeds| &seeds["base_values"]).filter(|value| value.is_object())
                .cloned().unwrap_or_else(|| json!(DIMENSIONS.into_iter().zip(base).collect::<BTreeMap<_,_>>()));
            let memories=if let Some(seeds) = shared {
                let cached = super::shared::cached_role(conn, owner, role)?;
                if cached["profile_revision"] != seeds["profile_revision"]
                    || cached["media_revision"] != seeds["media_revision"]
                    || cached["avatar_asset_id"] != seeds["asset_id"] {
                    return Err(T2Error::LocalRoleConflict);
                }
                seeds["initial_memories"].clone()
            } else {
                read_seed_memories(conn,owner,role)?
            };
            let portrait=detail["portrait_url"].as_str().filter(|url|url.starts_with(super::media::MEDIA_URL_PREFIX))
                .map(|url|self.read_media_in(conn,url)).transpose()?;
            Ok(json!({"format":FORMAT,"version":1,"card_id":id.to_string(),"name":detail["role_name"],
                "source_work":detail["source_work"],"role_name_en":detail["role_name_en"],
                "interaction_mode":detail["interaction_mode"],"profile":profile,"summaries":summaries,"base_values":values,
                "tags":detail["tags"],"initial_memories":memories,"portrait":portrait.map(|(mime,bytes)|json!({"mime_type":mime,"data_base64":STANDARD.encode(bytes)}))}))
        })?;
        Ok(normalize(value)?.value)
    }
}

pub(super) fn store_seed_memories(
    tx: &Connection,
    owner: &str,
    role: i64,
    lineage: &str,
    memories: &Value,
) -> DomainResult<()> {
    let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.;
    for (index, memory) in memories.as_array().unwrap().iter().enumerate() {
        let revision = Uuid::new_v4().to_string();
        let tags = memory["tags"].to_string();
        tx.execute("INSERT INTO memory_record(user_id,role_id,lineage_id,memory_type,memory_key,memory_kind,perspective,
            validity_status,current_revision_no,current_revision_id,valid_from,title,summary,content,topics,tags,importance,
            confidence,emotional_intensity,recurrence_count,access_count,occurred_at,is_archived,is_seed,created_at,updated_at)
            VALUES (?1,?2,?3,'long_term',?4,'role_self','role','active',1,?5,?6,?7,?7,?8,?9,?9,.7,?10,0,0,0,?6,0,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![owner,role,lineage,format!("card_{role}_{index}"),revision,now,memory["title"].as_str(),
                memory["content"].as_str(),tags,memory["confidence"].as_f64()])?;
        let record = tx.last_insert_rowid();
        tx.execute("INSERT INTO memory_revision (revision_id,owner_user_id,role_id,lineage_id,memory_record_id,revision_no,
            operation,validity_status,memory_kind,perspective,title,summary,content,topics,tags,importance,confidence,
            emotional_intensity,occurred_at,recorded_at,valid_from,created_at,updated_at)
            VALUES (?1,?2,?3,?4,?5,1,'create','active','role_self','role',?6,?6,?7,?8,?8,.7,?9,0,?10,?10,?10,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![revision,owner,role,lineage,record,memory["title"].as_str(),memory["content"].as_str(),
                tags,memory["confidence"].as_f64(),now])?;
    }
    Ok(())
}

fn read_seed_memories(tx: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    // T2-131 owns full temporal suppression matching. Until that engine
    // ships, export no seeds for a role with an unresolved permanent forget
    // marker. This avoids exposing source-free semantic matches through cards.
    let has_tombstone: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM memory_tombstone WHERE owner_user_id=?1 AND role_id=?2)",
        params![owner, role],
        |row| row.get(0),
    )?;
    if has_tombstone {
        return Ok(json!([]));
    }
    project_rows(tx,"SELECT json_object('title',coalesce(r.title,''),'content',r.content,'confidence',r.confidence,
        'tags',json(coalesce((SELECT json_group_array(value) FROM
            (SELECT value FROM json_each(r.tags) WHERE value<>'workshop' LIMIT 8)),'[]')))
        FROM memory_record m JOIN memory_revision r ON r.memory_record_id=m.id AND r.owner_user_id=?1 AND r.role_id=?2
        WHERE m.user_id=?1 AND m.role_id=?2 AND m.is_seed=1 AND m.is_archived=0 AND m.validity_status='active'
          AND (m.memory_key GLOB ('workshop_' || ?2 || '_*') OR m.memory_key GLOB ('card_' || ?2 || '_*'))
          AND r.revision_no=1 AND r.memory_kind='role_self' AND r.perspective='role'
          AND coalesce(json_array_length(r.source_history_ids),0)=0
          AND coalesce(json_array_length(r.source_memory_revision_ids),0)=0
          AND coalesce(json_array_length(r.source_relationship_event_ids),0)=0
          AND coalesce(json_extract(m.metadata_json,'$.forgotten_by_user'),0)=0
          AND coalesce(json_extract(m.metadata_json,'$.continuity_hidden'),0)=0
          AND coalesce(json_extract(m.metadata_json,'$.user_marked_incorrect'),0)=0
          AND coalesce(json_extract(m.metadata_json,'$.superseded_by_correction'),0)=0
        ORDER BY m.id LIMIT 12",params![owner,role])
}
