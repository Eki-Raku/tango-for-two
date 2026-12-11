use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::{hash, state, CONFLICT};
use crate::{
    role_assets::{invalid, RoleAssets},
    DomainResult,
};

impl RoleAssets<'_> {
    pub fn relationship_cognition(&self, role: i64) -> DomainResult<Value> {
        let owner = self.owner();
        self.db.read(self.gate, self.stamp, |db| {
            cognition_payload(db, owner, role)
        })
    }

    pub fn cognition_history(&self, role: i64, limit: i64) -> DomainResult<Value> {
        let owner = self.owner();
        self.db.read(self.gate, self.stamp, |db| {
            let (_, current) = state(db, owner, role)?;
            Ok(json!({"role_id":role,"items":belief_history(db, owner, role, &current, limit)?}))
        })
    }

    pub fn enable_intimacy(&self, role: i64, body: &Value) -> DomainResult<Value> {
        let owner = self.owner();
        if body["allow_intimate_relationship"] != true
            || [
                "stage",
                "relationship_track",
                "relationship_summary",
                "relationship_boundary_version",
            ]
            .iter()
            .any(|field| body.get(field).is_some())
        {
            return Err(invalid("invalid intimacy consent"));
        }
        self.db.write(self.gate,self.stamp,|tx| {
            let (_, current) = state(tx,owner,role)?;
            let lineage = current["lineage"].as_str().ok_or(CONFLICT)?;
            let boundary = current["boundary"].as_i64().unwrap_or_default();
            if !current["archived"].is_null() || body["expected_lineage_id"].as_str()!=Some(lineage)
                || body["expected_boundary_version"].as_i64()!=Some(boundary) {
                return Err(CONFLICT);
            }
            tx.execute(
                "INSERT INTO bond(user_id,character_id,lineage_id,valence,arousal,control,trust,distance,boundary,
                  stage,relationship_track,allow_intimate_relationship,relationship_boundary_version,total_messages,
                  first_met_at,last_active_at,created_at,updated_at)
                 SELECT owner_user_id,role_id,?3,valence,arousal,control,trust,distance,boundary,'stranger',
                    'companion',1,1,0,unixepoch('now','subsec'),unixepoch('now','subsec'),CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
                 FROM role_character WHERE owner_user_id=?1 AND role_id=?2
                 ON CONFLICT(user_id,character_id,lineage_id) DO UPDATE SET allow_intimate_relationship=1,
                    relationship_boundary_version=relationship_boundary_version+1,updated_at=CURRENT_TIMESTAMP
                    WHERE allow_intimate_relationship=0",
                params![owner,role,lineage],
            )?;
            Ok(())
        })?;
        self.relationship_overview(role, true)
    }

    pub fn relationship_debug(&self, role: i64) -> DomainResult<Value> {
        let owner = self.owner();
        self.db.read(self.gate,self.stamp,|db| {
            let (_, current) = state(db,owner,role)?;
            let lineage = current["lineage"].as_str().ok_or(CONFLICT)?;
            let (values, updated) = db.query_row(
                "SELECT coalesce(s.valence,b.valence,r.valence),coalesce(s.arousal,b.arousal,r.arousal),
                    coalesce(s.control,b.control,r.control),coalesce(s.trust,b.trust,r.trust),
                    coalesce(s.distance,b.distance,r.distance),coalesce(s.boundary,b.boundary,r.boundary),
                    coalesce(s.last_update_timestamp,b.last_updated_at)
                 FROM role_character r
                 LEFT JOIN relationship_state s ON s.owner_user_id=r.owner_user_id AND s.role_id=r.role_id AND s.lineage_id=?3
                 LEFT JOIN bond b ON b.user_id=r.owner_user_id AND b.character_id=r.role_id AND b.lineage_id=?3
                 WHERE r.owner_user_id=?1 AND r.role_id=?2",
                params![owner,role,lineage], |r| Ok((json!({
                    "valence":r.get::<_,f64>(0)?,"arousal":r.get::<_,f64>(1)?,"control":r.get::<_,f64>(2)?,
                    "trust":r.get::<_,f64>(3)?,"distance":r.get::<_,f64>(4)?,"boundary":r.get::<_,f64>(5)?,
                }),r.get::<_,Option<f64>>(6)?)),
            )?;
            let revision = hash(&json!([owner,role,current["chapter"],lineage,updated,values]).to_string());
            Ok(json!({"revision":revision,"values":values}))
        })
    }

    pub fn relationship_overview(&self, role: i64, policy: bool) -> DomainResult<Value> {
        let owner = self.owner();
        self.db.read(self.gate,self.stamp,|db| {
            let (_, current) = state(db,owner,role)?;
            let lineage = current["lineage"].as_str();
            let bond = db.query_row(
                "SELECT coalesce(b.valence,r.valence),coalesce(b.arousal,r.arousal),coalesce(b.control,r.control),
                    coalesce(b.trust,r.trust),coalesce(b.distance,r.distance),coalesce(b.boundary,r.boundary),
                    coalesce(b.stage,'stranger'),coalesce(b.relationship_track,'companion'),
                    coalesce(b.allow_intimate_relationship,0),coalesce(b.total_messages,0),b.first_met_at,
                    b.last_active_at,b.last_updated_at,b.id
                 FROM role_character r LEFT JOIN bond b ON b.user_id=r.owner_user_id AND b.character_id=r.role_id
                   AND b.lineage_id IS ?3 WHERE r.owner_user_id=?1 AND r.role_id=?2",
                params![owner,role,lineage], |row| Ok(json!({
                    "valence":row.get::<_,f64>(0)?,"arousal":row.get::<_,f64>(1)?,"control":row.get::<_,f64>(2)?,
                    "trust":row.get::<_,f64>(3)?,"distance":row.get::<_,f64>(4)?,"boundary":row.get::<_,f64>(5)?,
                    "stage":row.get::<_,String>(6)?,"relationship_track":row.get::<_,String>(7)?,
                    "allow_intimate_relationship":row.get::<_,bool>(8)?,"total_messages":row.get::<_,i64>(9)?,
                    "first_met_at":row.get::<_,Option<f64>>(10)?,"last_active_at":row.get::<_,Option<f64>>(11)?,
                    "last_updated_at":row.get::<_,Option<f64>>(12)?,"has_bond":row.get::<_,Option<i64>>(13)?.is_some(),
                })))?;
            if !policy {
                let mut aggregate = bond;
                if let Some(fields) = aggregate.as_object_mut() { fields.remove("has_bond"); }
                return Ok(aggregate);
            }
            let source = if bond["has_bond"] == true { "bond" } else { "fallback" };
            let romantic = bond["relationship_track"] == "romantic" && bond["allow_intimate_relationship"] == true;
            let summary: Option<String> = db.query_row(
                "SELECT relationship_summary FROM adaptive_persona_profile
                 WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id IS ?3",
                params![owner,role,lineage], |row| row.get(0),
            ).optional()?.flatten();
            let summary = summary.filter(|text| !text.trim().is_empty()
                && (romantic || !crate::storage::memory_recall::asserts_romantic_relationship(text)));
            let has_summary = summary.is_some();
            Ok(json!({"role_id":role,"allow_intimate_relationship":bond["allow_intimate_relationship"],
                "intimacy_setting_locked":!current["archived"].is_null() || bond["allow_intimate_relationship"] == true,
                "lineage_id":lineage,"boundary_version":current["boundary"].as_i64().unwrap_or_default(),
                "relationship_policy":{"stage":bond["stage"],"relationship_track":{"type":bond["relationship_track"],
                    "source":source,"locked":false,"warnings":[]},"source":source,
                    "allow_intimate_relationship":bond["allow_intimate_relationship"],
                    "expression_boundary":{"allow_romantic_expression":romantic},"memory_depth":{},
                    "proactive_boundary":{},"event_plan_event_types":[],"warnings":[]},
                "relationship_summary":{"text":summary.unwrap_or_default(),
                    "source":if has_summary {"adaptive_persona"}else{"conservative_fallback"},
                    "is_fallback":!has_summary,"warnings":[]},
                "relationship_cognition":public_cognition(db,owner,role,lineage,romantic)?,
                "relationship_health":{"status":if source=="bond"{"ok"}else{"fallback"},"blockers":[],"warnings":[]}
            }))
        })
    }
}

pub(crate) fn public_cognition(
    db: &Connection,
    owner: &str,
    role: i64,
    lineage: Option<&str>,
    romantic: bool,
) -> DomainResult<Value> {
    let mut sections =
        json!({"user_model":[],"shared_history":[],"relationship_model":[],"role_adaptations":[]});
    let mut query = db.prepare(
        "SELECT belief_id,stable_key,summary FROM relationship_belief_revision AS belief
         WHERE owner_user_id=?1 AND role_id=?2 AND (authority_scope='account_role' OR lineage_id=?3)
           AND status='active' AND active_marker='active' AND confidence>=0.6
           AND visibility IN ('user_visible','confirmed_shared') AND valid_from<=unixepoch('now','subsec')
           AND (valid_to IS NULL OR valid_to>unixepoch('now','subsec'))
           AND (authority_scope='account_role' OR NOT EXISTS(
               SELECT 1 FROM relationship_belief_revision AS authority
               WHERE authority.owner_user_id=belief.owner_user_id AND authority.role_id=belief.role_id
                 AND authority.stable_key=belief.stable_key AND authority.scope_key='account_role'
                 AND (authority.active_marker IN ('active','forgotten') OR (authority.operation='user_forget' AND authority.revision_no=(
                     SELECT max(latest.revision_no) FROM relationship_belief_revision AS latest
                     WHERE latest.owner_user_id=authority.owner_user_id AND latest.role_id=authority.role_id
                       AND latest.stable_key=authority.stable_key AND latest.scope_key='account_role'
                 )))
           ))
         ORDER BY (authority_scope='account_role') DESC,valid_from DESC,id DESC",
    )?;
    let mut rows = query.query(params![owner, role, lineage])?;
    let mut seen = std::collections::HashSet::new();
    while let Some(row) = rows.next()? {
        let stable: String = row.get(1)?;
        let Some((section, key)) = stable.split_once('.') else {
            continue;
        };
        let Some(items) = sections.get_mut(section).and_then(Value::as_array_mut) else {
            continue;
        };
        let summary: String = row.get(2)?;
        if !seen.insert(stable.as_str().to_owned())
            || items.len() >= 8
            || (!romantic && crate::storage::memory_recall::asserts_romantic_relationship(&summary))
        {
            continue;
        }
        items.push(json!({"id":row.get::<_,String>(0)?,"key":key,"summary":summary}));
    }
    Ok(sections)
}

fn cognition_revision(db: &Connection, owner: &str, role: i64) -> DomainResult<i64> {
    Ok(db.query_row(
        "SELECT coalesce(max(id),0) FROM relationship_cognition_action WHERE owner_user_id=?1 AND role_id=?2",
        params![owner, role], |row| row.get(0),
    )?)
}

fn cognition_payload(db: &Connection, owner: &str, role: i64) -> DomainResult<Value> {
    let (_, current) = state(db, owner, role)?;
    let lineage = current["lineage"].as_str();
    let romantic = current["track"] == "romantic" && current["intimacy"] == 1;
    let mut audit = db.prepare(
        "SELECT a.action_id,a.action_type,a.section,a.item_key,a.observed_at,a.reverts_action_id,
            a.action_type!='undo' AND NOT EXISTS(
                SELECT 1 FROM relationship_cognition_action AS undo
                WHERE undo.owner_user_id=a.owner_user_id AND undo.role_id=a.role_id
                  AND undo.reverts_action_id=a.action_id
            )
         FROM relationship_cognition_action AS a
         WHERE a.owner_user_id=?1 AND a.role_id=?2 ORDER BY a.id DESC LIMIT 40",
    )?;
    let audit = audit
        .query_map(params![owner, role], |r| {
            let action: String = r.get(1)?;
            let section: Option<String> = r.get(2)?;
            let label = match section.as_deref() {
                Some("user_model") => "用户偏好",
                Some("shared_history") => "共同经历",
                Some("relationship_model") => "关系默契",
                Some("role_adaptations") => "相处方式",
                _ => "关系认知",
            };
            let summary = match action.as_str() {
                "correct" => format!("纠正了{label}中的一项认知"),
                "forget" => format!("忘记了{label}中的一项认知"),
                "confirm_hypothesis" => "确认了一项原本不确定的关系认知".into(),
                _ => "撤销了上一项关系认知变更".into(),
            };
            Ok(
                json!({"action_id":r.get::<_,String>(0)?,"action_type":action,"section":section,
            "key":r.get::<_,Option<String>>(3)?,"observed_at":r.get::<_,f64>(4)?,
            "reverts_action_id":r.get::<_,Option<String>>(5)?,"can_undo":r.get::<_,bool>(6)?,
            "summary":summary}),
            )
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(
        json!({"role_id":role,"revision":cognition_revision(db,owner,role)?,
        "sections":public_cognition(db,owner,role,lineage,romantic)?,
        "private_hypotheses":private_hypotheses(db, owner, role, lineage, romantic)?,
        "audit":audit,"belief_history":belief_history(db,owner,role,&current,40)?}),
    )
}

fn private_hypotheses(
    db: &Connection,
    owner: &str,
    role: i64,
    lineage: Option<&str>,
    romantic: bool,
) -> DomainResult<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT belief_id,substr(stable_key,20),summary FROM relationship_belief_revision AS belief
         WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id=?3
           AND stable_key GLOB 'private_hypotheses.?*' AND visibility='private_hypothesis'
           AND status='active' AND active_marker='active' AND confidence>=0.35
           AND valid_from<=unixepoch('now','subsec') AND (valid_to IS NULL OR valid_to>unixepoch('now','subsec'))
           AND NOT EXISTS (
               SELECT 1 FROM relationship_cognition_action AS a
               WHERE a.owner_user_id=belief.owner_user_id AND a.role_id=belief.role_id
                 AND a.action_type='confirm_hypothesis' AND a.item_key=substr(belief.stable_key,20)
                 AND NOT EXISTS (
                     SELECT 1 FROM relationship_cognition_action AS undo
                     WHERE undo.owner_user_id=a.owner_user_id AND undo.role_id=a.role_id
                       AND undo.reverts_action_id=a.action_id
                 )
           )
         ORDER BY valid_from DESC,id DESC",
    )?;
    let mut rows = stmt.query(params![owner, role, lineage])?;
    let mut items = Vec::new();
    while items.len() < 8 {
        let Some(row) = rows.next()? else { break };
        let summary: String = row.get(2)?;
        if romantic || !crate::storage::memory_recall::asserts_romantic_relationship(&summary) {
            items.push(json!({"id":row.get::<_,String>(0)?,"key":row.get::<_,String>(1)?,"summary":summary}));
        }
    }
    Ok(items)
}

fn belief_history(
    db: &Connection,
    owner: &str,
    role: i64,
    current: &Value,
    limit: i64,
) -> DomainResult<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT revision_id,belief_id,stable_key,perspective,summary,authority,status,operation,
            revision_no,valid_from,valid_to,
            json_array_length(source_memory_revision_ids_json)>0,
            json_array_length(source_relationship_event_ids_json)>0,
            json_array_length(source_cognition_action_ids_json)>0
         FROM relationship_belief_revision
         WHERE owner_user_id=?1 AND role_id=?2 AND (authority_scope='account_role' OR lineage_id=?3)
           AND visibility IN ('user_visible','confirmed_shared')
         ORDER BY valid_from DESC,id DESC LIMIT ?4",
    )?;
    let rows = stmt.query_map(params![owner,role,current["lineage"].as_str(),limit.clamp(1,100)], |r| {
        let mut source_categories = Vec::new();
        for (column, category) in [(11,"memory"),(12,"relationship_event"),(13,"user_action")] {
            if r.get::<_,Option<bool>>(column)?.unwrap_or_default() { source_categories.push(category); }
        }
        Ok(json!({"revision_id":r.get::<_,String>(0)?,"belief_id":r.get::<_,String>(1)?,
            "stable_key":r.get::<_,String>(2)?,"perspective":r.get::<_,String>(3)?,"summary":r.get::<_,String>(4)?,
            "authority":r.get::<_,String>(5)?,"status":r.get::<_,String>(6)?,"operation":r.get::<_,String>(7)?,
            "revision_no":r.get::<_,i64>(8)?,"valid_from":r.get::<_,f64>(9)?,"valid_to":r.get::<_,Option<f64>>(10)?,
            "source_categories":source_categories}))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn append_cognition_revision(
    db: &Connection,
    owner: &str,
    role: i64,
    section: &str,
    key: &str,
    action: &str,
    now: f64,
) -> DomainResult<()> {
    let stable = format!("{section}.{key}");
    let perspective = match section {
        "user_model" => "role_about_user",
        "shared_history" => "shared_history",
        "relationship_model" => "relationship_narrative",
        "role_adaptations" => "role_about_self",
        _ => return Err(invalid("invalid cognition section")),
    };
    let previous = db
        .query_row(
            "SELECT belief_id,revision_id,revision_no FROM relationship_belief_revision
         WHERE owner_user_id=?1 AND role_id=?2 AND scope_key='account_role' AND stable_key=?3
         ORDER BY revision_no DESC LIMIT 1",
            params![owner, role, stable],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()?;
    let action_type: String = db.query_row(
        "SELECT action_type FROM relationship_cognition_action WHERE owner_user_id=?1 AND role_id=?2 AND action_id=?3",
        params![owner,role,action], |r| r.get(0),
    )?;
    let operation = match action_type.as_str() {
        "correct" => "user_correct",
        "forget" => "user_forget",
        "confirm_hypothesis" => "user_confirm",
        _ => "user_undo",
    };
    let effective = db
        .query_row(
            "SELECT a.action_type,a.summary FROM relationship_cognition_action AS a
         WHERE a.owner_user_id=?1 AND a.role_id=?2 AND a.section=?3 AND a.item_key=?4
           AND a.action_type!='undo' AND NOT EXISTS(
               SELECT 1 FROM relationship_cognition_action AS undo
               WHERE undo.owner_user_id=a.owner_user_id AND undo.role_id=a.role_id
                 AND undo.reverts_action_id=a.action_id
           )
         ORDER BY a.id DESC LIMIT 1",
            params![owner, role, section, key],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()?;
    // Earlier native clients closed the lineage row at the exact time of the user action.
    // Reopen only that row when no remaining action or newer lineage revision supersedes it.
    if action_type == "undo" && effective.is_none() {
        db.execute(
            "UPDATE relationship_belief_revision AS candidate
             SET status='active',active_marker='active',valid_to=NULL,updated_at=CURRENT_TIMESTAMP
             WHERE candidate.owner_user_id=?1 AND candidate.role_id=?2 AND candidate.stable_key=?3
               AND candidate.authority_scope='lineage' AND candidate.status='superseded'
               AND EXISTS(SELECT 1 FROM relationship_cognition_action AS a
                   WHERE a.owner_user_id=?1 AND a.role_id=?2 AND a.section=?4 AND a.item_key=?5
                     AND a.action_type IN ('correct','forget') AND a.observed_at=candidate.valid_to)
               AND NOT EXISTS(SELECT 1 FROM relationship_belief_revision AS newer
                   WHERE newer.owner_user_id=?1 AND newer.role_id=?2 AND newer.scope_key=candidate.scope_key
                     AND newer.stable_key=candidate.stable_key AND newer.id>candidate.id)",
            params![owner,role,stable,section,key],
        )?;
    }
    let marker = effective.as_ref().map(|(kind, _)| {
        if kind == "forget" {
            "forgotten"
        } else {
            "active"
        }
    });
    let authority = if effective
        .as_ref()
        .is_some_and(|(kind, _)| kind == "confirm_hypothesis")
    {
        "user_confirmed"
    } else {
        "user_corrected"
    };
    let summary = effective
        .and_then(|(_, summary)| summary)
        .unwrap_or_else(|| {
            if marker.is_some() {
                "用户已遗忘此认知".into()
            } else {
                "已撤销此认知变更".into()
            }
        });
    db.execute(
        "UPDATE relationship_belief_revision SET status='superseded',active_marker=NULL,valid_to=?4,updated_at=CURRENT_TIMESTAMP
         WHERE owner_user_id=?1 AND role_id=?2 AND scope_key='account_role' AND stable_key=?3 AND active_marker IS NOT NULL",
        params![owner,role,stable,now],
    )?;
    db.execute(
        "INSERT INTO relationship_belief_revision(revision_id,belief_id,owner_user_id,role_id,
         authority_scope,scope_key,stable_key,revision_no,perspective,belief_type,summary,confidence,
         visibility,authority,status,active_marker,operation,valid_from,valid_to,supersedes_revision_id,
         source_cognition_action_ids_json,created_at,updated_at)
         VALUES(?1,?2,?3,?4,'account_role','account_role',?5,?6,?7,'fact',?8,1,
            'confirmed_shared',?9,?10,?11,?12,?13,?14,?15,?16,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        params![uuid::Uuid::new_v4().to_string(),
             previous.as_ref().map(|row|row.0.clone()).unwrap_or_else(||uuid::Uuid::new_v4().to_string()),
             owner,role,stable,previous.as_ref().map_or(1,|row|row.2+1),perspective,summary,authority,
             if marker==Some("active") {"active"} else {"resolved"},marker,operation,now,
             (marker!=Some("active")).then_some(now),previous.as_ref().map(|r| &r.1),json!([action]).to_string()],
    )?;
    Ok(())
}

impl RoleAssets<'_> {
    pub fn change_cognition(&self, role: i64, body: &Value, kind: &str) -> DomainResult<Value> {
        let owner = self.owner();
        self.db.write(self.gate,self.stamp,|tx| {
            let (_, current) = state(tx, owner, role)?;
            let lineage = current["lineage"].as_str().ok_or(CONFLICT)?;
            if !current["archived"].is_null()
                || body["expected_revision"].as_i64() != Some(cognition_revision(tx,owner,role)?) {
                return Err(CONFLICT);
            }
            let (section, key, reverts) = if kind == "undo" {
                let target = body["action_id"].as_str().ok_or_else(|| invalid("missing cognition action"))?;
                let (section,key) = tx.query_row(
                    "SELECT a.section,a.item_key FROM relationship_cognition_action AS a
                     WHERE a.owner_user_id=?1 AND a.role_id=?2 AND a.action_id=?3 AND a.action_type!='undo'
                       AND NOT EXISTS(
                           SELECT 1 FROM relationship_cognition_action AS u
                           WHERE u.owner_user_id=a.owner_user_id AND u.role_id=a.role_id AND u.reverts_action_id=a.action_id
                       )",
                    params![owner,role,target], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)),
                ).optional()?.ok_or(CONFLICT)?;
                (section,key,Some(target))
            } else {
                let section_field = if kind == "confirm_hypothesis" { "target_section" } else { "section" };
                let section = body[section_field].as_str().unwrap_or_default();
                let key = body["key"].as_str().filter(|s| !s.is_empty() && s.len()<=100)
                    .ok_or_else(|| invalid("invalid cognition key"))?;
                let romantic = current["track"]=="romantic" && current["intimacy"]==1;
                let candidates = if kind == "confirm_hypothesis" {
                    private_hypotheses(tx,owner,role,Some(lineage),romantic)?
                } else {
                    let projection = public_cognition(tx,owner,role,Some(lineage),romantic)?;
                    projection[section].as_array().cloned().ok_or_else(|| invalid("invalid cognition section"))?
                };
                if !candidates.iter().any(|row| row["key"]==key) { return Err(CONFLICT); }
                (section.to_owned(),key.to_owned(),None)
            };
            let summary = if matches!(kind,"correct"|"confirm_hypothesis") {
                Some(body["summary"].as_str().map(str::trim)
                    .filter(|s| !s.is_empty() && s.chars().count()<=240)
                    .ok_or_else(|| invalid("invalid cognition summary"))?)
            } else { None };
            let action = uuid::Uuid::new_v4().to_string();
            let now = Timestamp::now().as_millisecond() as f64/1000.;
            tx.execute(
                "INSERT INTO relationship_cognition_action(action_id,owner_user_id,role_id,action_type,section,item_key,
                 summary,observed_at,reverts_action_id,created_at,updated_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![action,owner,role,kind,section,key,summary,now,reverts],
            )?;
            append_cognition_revision(tx,owner,role,&section,&key,&action,now)?;
            let revision = cognition_revision(tx,owner,role)?;
            tx.execute("INSERT INTO adaptive_persona_profile(owner_user_id,role_id,lineage_id,cognition_revision,drift_score,created_at,updated_at)
                        VALUES(?1,?2,?3,?4,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
                        ON CONFLICT(owner_user_id,role_id,lineage_id) DO UPDATE SET cognition_revision=excluded.cognition_revision,
                            updated_at=CURRENT_TIMESTAMP",params![owner,role,lineage,revision])?;
            cognition_payload(tx,owner,role)
        })
    }
}
