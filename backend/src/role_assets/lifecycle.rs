mod cognition;
pub(crate) use cognition::public_cognition;

use jiff::Timestamp;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{invalid, role_exists, RoleAssets};
use crate::{runtime::task_epoch, DomainResult, T2Error};

const CONFLICT: T2Error = T2Error::LocalRoleConflict;

fn state(db: &Connection, owner: &str, role: i64) -> DomainResult<(String, Value)> {
    role_exists(db, owner, role, false)?;
    Ok(db.query_row(
        "SELECT r.role_name,r.archived_at,c.id,c.lineage_id,b.relationship_track,b.allow_intimate_relationship,
            b.relationship_boundary_version,e.revision,s.value
         FROM role_character r
         LEFT JOIN chat_chapter c ON c.user_id=r.owner_user_id AND c.role_id=r.role_id
            AND c.status='active' AND c.active_marker='active'
         LEFT JOIN bond b ON b.user_id=r.owner_user_id AND b.character_id=r.role_id AND b.lineage_id IS c.lineage_id
         LEFT JOIN local_role_task_epoch e ON e.owner_user_id=r.owner_user_id AND e.role_id=r.role_id
         LEFT JOIN system_settings s ON s.owner_user_id=r.owner_user_id AND s.key='proactive_role_preferences:'||r.role_id
         WHERE r.owner_user_id=?1 AND r.role_id=?2",
        params![owner,role], |row| Ok((row.get(0)?,json!({
            "archived":row.get::<_,Option<String>>(1)?,"chapter":row.get::<_,Option<i64>>(2)?,
            "lineage":row.get::<_,Option<String>>(3)?,"track":row.get::<_,Option<String>>(4)?,
            "intimacy":row.get::<_,Option<i64>>(5)?,"boundary":row.get::<_,Option<i64>>(6)?,
            "epoch":row.get::<_,Option<i64>>(7)?,"proactive":row.get::<_,Option<String>>(8)?
         }))),
    )?)
}

fn effects(op: &str) -> DomainResult<(&'static [&'static str], &'static str)> {
    Ok(match op {
        "end_romantic" => (
            &[
                "keep_history",
                "return_to_companion",
                "disable_intimacy",
                "keep_proactive",
            ],
            "已回到普通陪伴，历史内容均已保留",
        ),
        "pause_proactive" => (
            &[
                "keep_history",
                "keep_relationship",
                "pause_proactive",
                "manual_chat_available",
            ],
            "已暂停主动联系，你仍可随时主动发消息",
        ),
        _ => return Err(invalid("invalid lifecycle operation")),
    })
}

fn hash(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

impl RoleAssets<'_> {
    pub fn preview_lifecycle(&self, role: i64, body: &Value) -> DomainResult<Value> {
        let op = body["op"]
            .as_str()
            .ok_or_else(|| invalid("missing lifecycle operation"))?;
        let (items, _) = effects(op)?;
        let owner = self.owner();
        self.db.write(self.gate, self.stamp, |tx| {
            let (name, current) = state(tx, owner, role)?;
            if !current["archived"].is_null()
                || (op == "end_romantic" && current["track"] != "romantic" && current["intimacy"] != 1)
            {
                return Err(CONFLICT);
            }
            let token = uuid::Uuid::new_v4().simple().to_string();
            let expires = Timestamp::now().as_millisecond() + 300_000;
            let snapshot = json!({"state":current,"expires_at_ms":expires});
            let id: i64 = tx.query_row(
                "INSERT INTO relationship_lifecycle_task(owner_user_id,role_id,op,status,dry_run_json,confirm_token_hash,created_at,updated_at)
                 VALUES(?1,?2,?3,'previewed',?4,?5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING id",
                params![owner,role,op,snapshot.to_string(),hash(&token)], |row| row.get(0),
            )?;
            Ok(json!({"task_id":id.to_string(),"confirmation_token":token,"expires_at_ms":expires,
                "op":op,"role_id":role,"role_name":name,"irreversible":false,
                "impact_items":items.iter().map(|effect|json!({"effect":effect})).collect::<Vec<_>>() }))
        })
    }

    pub fn execute_lifecycle(&self, body: &Value) -> DomainResult<Value> {
        let id = body["task_id"]
            .as_str()
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|id| *id > 0)
            .ok_or_else(|| invalid("invalid lifecycle task"))?;
        let token = body["confirmation_token"]
            .as_str()
            .ok_or_else(|| invalid("missing confirmation"))?;
        let owner = self.owner();
        self.db.write(self.gate, self.stamp, |tx| {
            let (role, op, status, snapshot, expected, previous) = tx.query_row(
                "SELECT role_id,op,status,dry_run_json,confirm_token_hash,result_json
                 FROM relationship_lifecycle_task WHERE owner_user_id=?1 AND id=?2",
                params![owner,id], |row| Ok((row.get::<_, i64>(0)?,row.get::<_,String>(1)?,
                    row.get::<_,String>(2)?,row.get::<_,Option<String>>(3)?,row.get::<_,Option<String>>(4)?,
                    row.get::<_,Option<String>>(5)?)),
            ).optional()?.ok_or(CONFLICT)?;
            let (_, message) = effects(&op)?;
            if expected.as_deref() != Some(hash(token).as_str()) {
                return Err(CONFLICT);
            }
            if status == "completed" {
                return Ok(serde_json::from_str(previous.as_deref().ok_or(CONFLICT)?)?);
            }
            let snapshot: Value = serde_json::from_str(snapshot.as_deref().ok_or(CONFLICT)?)?;
            let (name, current) = state(tx, owner, role)?;
            if status != "previewed" || snapshot["state"] != current
                || snapshot["expires_at_ms"].as_i64().unwrap_or_default() <= Timestamp::now().as_millisecond()
            {
                return Err(CONFLICT);
            }
            let result = json!({"task_id":id.to_string(),"op":op,"status":"completed","role_id":role,
                "role_name":name,"status_message":message,"destination":format!("/roles/{role}/edit")});
            let now = Timestamp::now().as_millisecond() as f64 / 1000.;
            if op == "end_romantic" {
                tx.execute(
                    "UPDATE bond SET relationship_track='companion',allow_intimate_relationship=0,
                     relationship_boundary_version=relationship_boundary_version+1,updated_at=CURRENT_TIMESTAMP
                     WHERE user_id=?1 AND character_id=?2 AND lineage_id IS ?3",
                    params![owner,role,current["lineage"].as_str()],
                )?;
                tx.execute(
                    "UPDATE role_config SET companion_name=NULL WHERE owner_user_id=?1 AND role_id=?2
                     AND lower(trim(companion_name)) IN ('宝贝','寶貝','老公','老婆','亲爱的','親愛的',
                       '男朋友','女朋友','爱人','愛人','恋人','戀人','honey','baby','babe','darling')",
                    params![owner,role],
                )?;
                crate::storage::local_chat::stop_role_work(tx, owner, role, now)?;
                task_epoch::advance(tx,owner,role)?;
            } else {
                tx.execute(
                    "UPDATE system_settings SET value=json_set(value,'$.enabled',json('false')),updated_at=CURRENT_TIMESTAMP
                     WHERE owner_user_id=?1 AND key='proactive_role_preferences:'||?2 AND is_encrypted=0
                       AND json_valid(value) AND json_type(value)='object'", params![owner,role],
                )?;
                tx.execute(
                    "UPDATE system_settings SET value=json_set(value,'$.since',?3,'$.revision',?4),updated_at=CURRENT_TIMESTAMP
                     WHERE owner_user_id=?1 AND key='sharing:'||?2||':'||?5 AND is_encrypted=0
                       AND json_valid(value) AND json_type(value)='object'",
                    params![owner,role,now,uuid::Uuid::new_v4().to_string(),
                        current["lineage"].as_str()],
                )?;
            }
            tx.execute(
                "UPDATE relationship_lifecycle_task SET status='completed',result_json=?3,updated_at=CURRENT_TIMESTAMP
                 WHERE owner_user_id=?1 AND id=?2",params![owner,id,result.to_string()],
            )?;
            tx.execute(
                "INSERT INTO relationship_lifecycle_audit(owner_user_id,role_id,op,decision,reason_code,created_at)
                 VALUES(?1,?2,?3,'completed','user_confirmed',CURRENT_TIMESTAMP)",params![owner,role,op],
            )?;
            Ok(result)
        })
    }
}
