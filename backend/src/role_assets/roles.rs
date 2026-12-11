use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    field_text, invalid, missing, positive, project_rows, role_exists, tags, trim_limit, RoleAssets,
};
use crate::{DomainResult, T2Error};

mod profile;
use profile::patch_profile;
pub(super) use profile::save_card_profile;

pub(super) fn profile_column(key: &str) -> &str {
    match key {
        "background" => "role_background",
        "appearance" => "role_appearance",
        _ => key,
    }
}

pub(super) use t2_rules::role_affect::{BASE_VALUES, DEFAULT_DELTAS, DIMENSIONS};

const DETAIL: &str = "SELECT json_object(
    'role_id',c.role_id,'role_name',c.role_name,'archived_at',c.archived_at,'profile_revision',c.profile_revision,
    'base_point',json_object('valence',c.base_valence,'arousal',c.base_arousal,
        'control',c.base_control,'trust',c.base_trust,'distance',c.base_distance,'boundary',c.base_boundary),
    'event_deltas',json((SELECT json_group_array(json_object(
        'delta_type',d.event_type,'valence',d.delta_valence,'arousal',d.delta_arousal,
        'control',d.delta_control,'trust',d.delta_trust,'distance',d.delta_distance,'boundary',d.delta_boundary
    ) ORDER BY d.id) FROM character_delta d WHERE d.owner_user_id=c.owner_user_id AND d.role_id=c.role_id)),
    'origin_type',c.origin_type,'template_key',c.template_key,'template_version',c.template_version,
    'companion_name',coalesce(p.companion_name,''),'role_name_en',coalesce(p.role_name_en,''),
    'role_timezone',CASE WHEN json_type(s.snapshot,'$.role_timezone') IS NOT NULL
         THEN json_extract(s.snapshot,'$.role_timezone') ELSE p.role_timezone_name END,
    'portrait_url',p.portrait_url,'avatar_url',p.avatar_url,
    'original_url',case when o.storage_key is null then null else 't2-local-media:' || o.storage_key end,
    'original_asset_id',o.storage_key,'media_revision',coalesce(p.media_revision,0),
    'source_work',coalesce(p.source_work,''),'visual_reference_urls',json(coalesce(p.visual_reference_urls,'[]')),
    'visual_reference_evidence',json(coalesce(p.visual_reference_evidence,'[]')),
    'tags',json(coalesce(c.tags,'[]')),'role_background',coalesce(p.role_background,''),
    'role_appearance',coalesce(p.role_appearance,''),'background',coalesce(p.role_background,''),
    'appearance',coalesce(p.role_appearance,''),'speech_pattern',coalesce(p.speech_pattern,''),
    'world_setting',coalesce(p.world_setting,''),'extra_rules',coalesce(p.extra_rules,''),
    'interaction_mode',p.interaction_mode, 'summaries',json_object('background',coalesce(p.background_summary,''),
    'appearance',coalesce(p.appearance_summary,''),'speech_pattern',coalesce(p.speech_pattern_summary,''),
    'world_setting',coalesce(p.world_setting_summary,''),'extra_rules',coalesce(p.extra_rules_summary,'')))
    FROM role_character c LEFT JOIN role_config p USING(owner_user_id,role_id)
    LEFT JOIN role_media_original o USING(owner_user_id,role_id)
    LEFT JOIN shared_role_cache s USING(owner_user_id,role_id)
    WHERE c.owner_user_id=?1 AND c.role_id=?2";

pub(super) fn fetch_role(conn: &Connection, owner: &str, role_id: i64) -> DomainResult<Value> {
    let mut data = project_rows(conn, DETAIL, params![owner, role_id])?
        .get(0)
        .cloned()
        .ok_or_else(missing)?;
    let mode = interaction_mode(&data);
    data["interaction_mode"] = json!(mode);
    Ok(data)
}

pub(super) fn interaction_mode(config: &Value) -> &'static str {
    match config["interaction_mode"].as_str() {
        Some("remote") => "remote",
        Some("scene") => "scene",
        _ if [
            "双方通过远程文字交流，不描写线下见面、身体接触或共同身处一个场景。",
            "文字与思绪",
            "不必为了见面",
            "从一开始就是这样",
        ]
        .iter()
        .any(|marker| {
            config["extra_rules"]
                .as_str()
                .unwrap_or("")
                .contains(marker)
        }) =>
        {
            "remote"
        }
        _ => "scene",
    }
}

pub(super) fn require_role_idle(conn: &Connection, owner: &str, role: i64) -> DomainResult<()> {
    let busy: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM avatar_generation_task WHERE owner_user_id=?1 AND role_id=?2
                       AND state IN ('pending','running'))",
        params![owner, role],
        |row| row.get(0),
    )?;
    if busy {
        return Err(T2Error::LocalRoleConflict);
    }
    Ok(())
}

pub(super) fn role_base(conn: &Connection, owner: &str, role: i64) -> DomainResult<[f64; 6]> {
    conn.query_row(
        "SELECT base_valence,base_arousal,base_control,base_trust,base_distance,base_boundary
          FROM role_character WHERE owner_user_id=?1 AND role_id=?2",
        params![owner, role],
        |r| {
            Ok([
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ])
        },
    )
    .optional()?
    .ok_or_else(missing)
}

pub(super) fn insert_role(
    conn: &Connection,
    owner: &str,
    id: &Uuid,
    name: &str,
    base: [f64; 6],
) -> DomainResult<(i64, String)> {
    let mut role = None;
    for _ in 0..20 {
        let candidate =
            100_000_000_000_000 + (Uuid::new_v4().as_u128() % 900_000_000_000_000) as i64;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM role_character WHERE owner_user_id=?1 AND role_id=?2)",
            params![owner, candidate],
            |r| r.get(0),
        )?;
        if !exists {
            role = Some(candidate);
            break;
        }
    }
    let role = role.ok_or(T2Error::LocalStorage("role identity allocation failed"))?;
    conn.execute(
        "INSERT INTO role_character(owner_user_id,role_id,card_id,role_name,tags,base_valence,base_arousal,
          base_control,base_trust,base_distance,base_boundary,valence,arousal,control,trust,distance,boundary,
          created_at,updated_at) VALUES (?1,?2,?3,?4,'[]',?5,?6,?7,?8,?9,?10,?5,?6,?7,?8,?9,?10,
          CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner,role,id.to_string(),name,base[0],base[1],base[2],base[3],base[4],base[5]],
    )?;
    let lineage = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO world_lineage(lineage_id,user_id,role_id,kind,created_at,updated_at)
         VALUES (?1,?2,?3,'world',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![lineage, owner, role],
    )?;
    conn.execute(
        "INSERT INTO chat_chapter(user_id,role_id,lineage_id,title,status,active_marker,created_at,updated_at)
         VALUES (?1,?2,?3,'初次对话','active','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner,role,lineage],
    )?;
    let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.0;
    conn.execute(
        "INSERT INTO relationship_state(owner_user_id,role_id,lineage_id,valence,arousal,control,trust,distance,boundary,
          last_update_timestamp,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner,role,lineage,base[0],base[1],base[2],base[3],base[4],base[5],now],
    )?;
    conn.execute(
        "INSERT INTO bond(user_id,character_id,lineage_id,valence,arousal,control,trust,distance,boundary,
             stage,total_messages,first_met_at,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'stranger',0,?10,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner,role,lineage,base[0],base[1],base[2],base[3],base[4],base[5],now],
    )?;
    for (event, delta) in DEFAULT_DELTAS {
        conn.execute(
            "INSERT INTO character_delta(owner_user_id,role_id,event_type,
              delta_valence,delta_arousal,delta_control,delta_trust,delta_distance,delta_boundary,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![owner,role,event,delta[0],delta[1],delta[2],delta[3],delta[4],delta[5]],
        )?;
    }
    Ok((role, lineage))
}

pub(super) fn ensure_config(conn: &Connection, owner: &str, role: i64) -> DomainResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO role_config(owner_user_id,role_id,created_at,updated_at)
         VALUES (?1,?2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![owner, role],
    )?;
    Ok(())
}

pub(super) fn patch_text(
    conn: &Connection,
    owner: &str,
    role: i64,
    column: &str,
    value: Option<&str>,
) -> DomainResult<()> {
    // column is chosen from static schema names only.
    conn.execute(
        &format!("UPDATE role_config SET {column}=?3,updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND role_id=?2"),
        params![owner,role,value],
    )?;
    Ok(())
}

impl RoleAssets<'_> {
    pub fn list_roles(&self) -> DomainResult<Value> {
        self.list_roles_for_mode(false)
    }

    pub fn list_shared_roles(&self) -> DomainResult<Value> {
        self.list_roles_for_mode(true)
    }

    fn list_roles_for_mode(&self, shared: bool) -> DomainResult<Value> {
        let shared_filter = if shared {
            "AND c.archived_at IS NULL AND s.role_id IS NOT NULL"
        } else {
            ""
        };
        self.db.read(self.gate, self.stamp, |conn| project_rows(conn,
            &format!("SELECT json_patch(json_object('role_id',c.role_id,'role_name',c.role_name,'archived_at',c.archived_at,
             'origin_type',c.origin_type,'template_key',c.template_key,'template_version',c.template_version,
             'role_name_en',coalesce(p.role_name_en,''),'portrait_url',p.portrait_url,'avatar_url',p.avatar_url,
             'updated_at',c.updated_at,'background_summary',coalesce(p.background_summary,substr(p.role_background,1,200),''),
             'event_delta_count',(SELECT count(DISTINCT event_type) FROM character_delta d
              WHERE d.owner_user_id=c.owner_user_id AND d.role_id=c.role_id)),
             CASE WHEN s.role_id IS NULL THEN '{{}}' ELSE json_object('shared',json('true'),
              'background_enabled',CASE json_type(CASE WHEN json_valid(s.snapshot) THEN s.snapshot END,'$.background_enabled')
               WHEN 'true' THEN json('true') WHEN 'false' THEN json('false') END) END)
             FROM role_character c LEFT JOIN role_config p USING(owner_user_id,role_id)
             LEFT JOIN shared_role_cache s USING(owner_user_id,role_id)
             WHERE c.owner_user_id=?1 {shared_filter}
             ORDER BY c.updated_at DESC,c.role_id"), [self.owner()]))
    }

    pub fn role_config(&self, role_id: i64) -> DomainResult<Value> {
        self.db.read(self.gate, self.stamp, |conn| {
            fetch_role(conn, self.owner(), role_id)
        })
    }

    pub fn save_role(&self, payload: &Value) -> DomainResult<Value> {
        let object = payload
            .as_object()
            .ok_or_else(|| invalid("expected role object"))?;
        let id = object
            .get("role_id")
            .filter(|v| !v.is_null())
            .map(positive)
            .transpose()?;
        let name = field_text(&payload["role_name"], 50, true)?;
        let owner = self.owner();

        self.db.write(self.gate, self.stamp, |tx| {
            let (role_id, mode) = if let Some(role) = id {
                role_exists(tx,owner,role,true)?;
                require_role_idle(tx,owner,role)?;
                let before = fetch_role(tx,owner,role)?;
                let revision = positive(&payload["profile_revision"])?;
                if before["profile_revision"] != revision {
                    return Err(T2Error::LocalRoleConflict);
                }
                let mode = interaction_mode(&before);
                if object.contains_key("interaction_mode") && payload["interaction_mode"].as_str() != Some(mode) {
                    return Err(T2Error::LocalRoleConflict);
                }
                if object.contains_key("base_point") || object.contains_key("event_deltas") {
                    return Err(T2Error::LocalAccountRestricted);
                }
                (role,mode)
            } else {
                field_text(&payload["source_work"],120,true)?;
                let mode = match payload["interaction_mode"].as_str() {
                    Some("remote") => "remote", Some("scene") => "scene",
                    _ => return Err(invalid("invalid interaction mode")),
                };
                if object.contains_key("base_point") || object.contains_key("event_deltas") {
                    return Err(T2Error::LocalAccountRestricted);
                }
                (insert_role(tx,owner,&Uuid::new_v4(),&name,BASE_VALUES)?.0,mode)
            };
            tx.execute(
                "UPDATE role_character SET role_name=?3,profile_revision=profile_revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                 WHERE owner_user_id=?1 AND role_id=?2", params![owner,role_id,name],
            )?;
            if let Some(value) = object.get("tags") {
                let mut items = tags(value,10)?;
                let mut seen = std::collections::HashSet::new();
                items.retain(|item| seen.insert(item.clone()));
                tx.execute("UPDATE role_character SET tags=?3 WHERE owner_user_id=?1 AND role_id=?2",
                           params![owner,role_id,serde_json::to_string(&items)?])?;
            }
            ensure_config(tx,owner,role_id)?;
            patch_text(tx,owner,role_id,"interaction_mode",Some(mode))?;
            for (column, keys) in [
                ("companion_name", &["companion_name","player_name","user_name"][..]),
                ("role_name_en", &["role_name_en","name_en"][..]),
                ("source_work", &["source_work"][..]),
            ] {
                if let Some(value) = keys.iter().find_map(|key| object.get(*key)) {
                    let mut value = field_text(value,120,false)?;
                    if column == "role_name_en" {
                        value = normalize_role_name_en(&value);
                    }
                    patch_text(tx,owner,role_id,column,Some(&value))?;
                }
            }
            if let Some(value) = object.get("role_timezone") {
                let tz = if value.is_null() { None } else {
                    let name = field_text(value,128,true)?;
                    jiff::tz::TimeZone::get(&name).map_err(|_| invalid("invalid timezone"))?;
                    Some(name)
                };
                patch_text(tx,owner,role_id,"role_timezone_name",tz.as_deref())?;
            }
            patch_profile(tx,owner,role_id,object)?;
            fetch_role(tx,owner,role_id)
        })
    }

    pub fn delete_role(&self, role_id: i64) -> DomainResult<Value> {
        let owner = self.owner();
        let previous_media = self.db.write(self.gate, self.stamp, |tx| {
            role_exists(tx, owner, role_id, false)?;
            require_role_idle(tx, owner, role_id)?;
            self.purge_role(tx, role_id)
        })?;
        self.prune_media(&previous_media);
        Ok(Value::Null)
    }

    pub(super) fn purge_role(&self, tx: &Connection, role_id: i64) -> DomainResult<Vec<String>> {
        let owner = self.owner();
        let mut previous_media = self.role_image_keys(tx, role_id)?;
        let mut media = tx.prepare(
            "SELECT asset_url FROM role_sticker WHERE owner_user_id=?1 AND role_id=?2
             UNION SELECT storage_key FROM local_chat_photo WHERE owner_user_id=?1 AND role_id=?2
             UNION SELECT storage_key FROM upload_asset WHERE owner_user_id=?1 AND role_id=?2
             UNION SELECT r.atom FROM role_config c
                 CROSS JOIN json_tree(CASE WHEN json_valid(c.visual_reference_urls) THEN c.visual_reference_urls ELSE NULL END) r
                 WHERE c.owner_user_id=?1 AND c.role_id=?2 AND r.type='text'
             UNION SELECT r.atom FROM chat_history h
                 CROSS JOIN json_tree(CASE WHEN json_valid(h.sticker_metadata) THEN h.sticker_metadata ELSE NULL END) r
                 WHERE h.user_id=?1 AND h.role_id=?2 AND r.key='asset_url' AND r.type='text'",
        )?;
        previous_media.extend(media.query_map(params![owner, role_id], |row| row.get::<_,String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?);
        clear_role_selection(tx, owner, role_id)?;
        // Composite-FK rows cascade. The remaining P0 tables are explicitly
        // tenant-scoped, with model and Credits ledgers outside this inventory.
        for (owner_column, role_column, tables) in [
            (
                "owner_user_id",
                "role_id",
                &[
                    "local_role_task_epoch",
                    "memory_revision",
                    "memory_tombstone",
                    "memory_provenance_audit",
                    "relationship_lifecycle_task",
                    "relationship_lifecycle_audit",
                    "continuity_derivation_edge",
                    "adaptive_persona_profile",
                    "conversation_read_cursor",
                    "t2_memory_vector",
                    "proactive_feedback_audit",
                ][..],
            ),
            (
                "user_id",
                "role_id",
                &[
                    "chat_history",
                    "chat_chapter",
                    "event_pool_event",
                    "role_daily_schedule",
                    "role_calendar_entry",
                    "role_calendar_plan_run",
                    "role_life_activity",
                    "role_life_generation",
                    "local_diary_attempt",
                    "role_life_node",
                    "memory_record",
                    "memory_pipeline_state",
                    "world_lineage",
                    "relationship_event",
                    "embedding_task",
                ][..],
            ),
            (
                "user_id",
                "character_id",
                &["bond", "proactive_event", "message"][..],
            ),
        ] {
            for table in tables {
                tx.execute(
                    &format!(
                        "DELETE FROM {table} WHERE {owner_column}=?1 AND {role_column}=?2"
                    ),
                    params![owner, role_id],
                )?;
            }
        }
        tx.execute(
            "DELETE FROM system_settings WHERE owner_user_id=?1 AND
             (key='proactive_role_preferences:'||?2 OR key LIKE 'sharing:'||?2||':%')",
            params![owner, role_id],
        )?;
        tx.execute(
            "DELETE FROM shared_task_cache WHERE owner_user_id=?1 AND
               (json_extract(item,'$.role_id')=?2 OR json_extract(item,'$.role')=
                 (SELECT card_id FROM role_character WHERE owner_user_id=?1 AND role_id=?2))",
            params![owner, role_id],
        )?;
        tx.execute(
            "DELETE FROM role_character WHERE owner_user_id=?1 AND role_id=?2",
            params![owner, role_id],
        )?;
        Ok(previous_media)
    }

    pub fn set_role_images(
        &self,
        role_id: i64,
        expected: Option<i64>,
        original_asset_id: Option<&str>,
        pair: Option<(&[u8], &[u8])>,
    ) -> DomainResult<Value> {
        let media = pair
            .map(|(portrait, avatar)| -> DomainResult<_> {
                Ok((
                    super::media::PreparedMedia::image(portrait, false)?,
                    super::media::PreparedMedia::image(avatar, false)?,
                ))
            })
            .transpose()?;
        let owner = self.owner();
        let (result, previous_media) = self.db.write(self.gate,self.stamp,|tx| {
            role_exists(tx,owner,role_id,true)?;
            require_role_idle(tx,owner,role_id)?;
            ensure_config(tx,owner,role_id)?;
            let previous: i64 = tx.query_row("SELECT media_revision FROM role_config WHERE owner_user_id=?1 AND role_id=?2",
                params![owner,role_id], |r| r.get(0))?;
            if expected.is_some_and(|value| value != previous) { return Err(T2Error::LocalRoleConflict); }
            let previous_media = self.role_image_keys(tx, role_id)?;
            if let Some(expected_original) = original_asset_id {
                let current: Option<String> = tx.query_row("SELECT storage_key FROM role_media_original WHERE owner_user_id=?1 AND role_id=?2",
                    params![owner,role_id], |row| row.get(0)).optional()?;
                if current.as_deref() != Some(expected_original) { return Err(T2Error::LocalRoleConflict); }
            } else {
                tx.execute("DELETE FROM role_media_original WHERE owner_user_id=?1 AND role_id=?2", params![owner,role_id])?;
            }
            let (portrait,avatar) = if let Some((portrait,avatar)) = &media {
                self.persist_media(tx,portrait)?;
                self.persist_media(tx,avatar)?;
                (Some(portrait.url()),Some(avatar.url()))
            } else { (None,None) };
            super::media::update_role_image_pair(tx, owner, role_id, portrait.as_deref(), avatar.as_deref())?;
            let profile = fetch_role(tx, owner, role_id)?;
            Ok((json!({"role_id":role_id,"portrait_url":portrait,"avatar_url":avatar,
                      "media_revision":previous+1,"original_asset_id":profile["original_asset_id"],
                      "original_url":profile["original_url"]}), previous_media))
        })?;
        self.prune_media(&previous_media);
        Ok(result)
    }
}

pub(super) fn clear_role_selection(tx: &Connection, owner: &str, role_id: i64) -> DomainResult<()> {
    tx.execute(
        "UPDATE user SET role_id=(SELECT role_id FROM role_character WHERE owner_user_id=?1 AND role_id<>?2
                     AND archived_at IS NULL ORDER BY updated_at DESC,role_id LIMIT 1)
         WHERE user_id=?1 AND role_id=?2",params![owner,role_id],
    )?;
    tx.execute(
        "DELETE FROM system_settings WHERE owner_user_id=?1 AND key='local_role_id' AND value=CAST(?2 AS TEXT)",
        params![owner,role_id],
    )?;
    Ok(())
}

pub(super) fn normalize_role_name_en(value: &str) -> String {
    let joined = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let value = joined.trim_matches(|ch| " -_.,，。:：|｜/／".contains(ch));
    if !value.bytes().any(|byte| byte.is_ascii_alphabetic())
        || value
            .chars()
            .any(|ch| matches!(ch,'\u{3040}'..='\u{30ff}'|'\u{3400}'..='\u{9fff}'))
        || (value.len() <= 2 && value.bytes().all(|byte| byte.is_ascii_uppercase()))
    {
        return String::new();
    }
    trim_limit(value, 120)
}
