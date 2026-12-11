use std::collections::HashSet;

use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{positive, role_exists, trim_limit, RoleAssets};
use crate::{DomainResult, T2Error};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryQuery {
    pub role_id: i64,
    pub limit: Option<i64>,
    pub before_id: Option<i64>,
    pub after_id: Option<i64>,
    pub chapter_id: Option<i64>,
}

pub fn validate_history_query(query: &HistoryQuery) -> DomainResult<()> {
    if query.role_id <= 0
        || (query.before_id.is_some() && query.after_id.is_some())
        || query.after_id.is_some_and(|id| id < 0)
    {
        return Err(T2Error::Validation("invalid chat history query".into()));
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    pub version: u8,
    pub owner_user_id: String,
    pub role: SnapshotRole,
    pub messages: Vec<SnapshotMessage>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SnapshotRole {
    pub role_id: i64,
    pub role_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SnapshotMessage {
    pub id: i64,
    pub role: String,
    pub message: String,
    pub timestamp: f64,
}

pub fn parse_snapshot(raw: &str, account: &str) -> DomainResult<Snapshot> {
    let invalid = || T2Error::Validation("快照数据格式无效".into());
    if raw.len() > 1_048_576 {
        return Err(invalid());
    }
    let snapshot: Snapshot = serde_json::from_str(raw).map_err(|_| invalid())?;
    let mut seen = HashSet::new();
    if snapshot.version != 1
        || snapshot.owner_user_id != account
        || snapshot.role.role_id <= 0
        || snapshot.role.role_name.trim().is_empty()
        || snapshot.role.role_name.chars().count() > 100
        || snapshot.messages.len() > 1000
        || snapshot.messages.iter().any(|m| {
            m.id <= 0
                || !seen.insert(m.id)
                || !matches!(m.role.as_str(), "user" | "assistant")
                || m.message.trim().is_empty()
                || !m.timestamp.is_finite()
                || m.timestamp < 0.0
        })
    {
        return Err(invalid());
    }
    Ok(snapshot)
}

impl RoleAssets<'_> {
    pub fn read_chat_history(&self, query: &HistoryQuery) -> DomainResult<Value> {
        validate_history_query(query)?;
        let owner = self.owner();
        self.db.read(self.gate, self.stamp, |connection| {
            let mut statement = connection.prepare(
                "SELECT id, chapter_id, role, message, message_type, timestamp FROM chat_history
                 WHERE user_id=?1 AND role_id=?2 AND chapter_id IS ?3
                   AND (?4 IS NULL OR id<?4) AND (?5 IS NULL OR id>?5)
                 ORDER BY CASE WHEN ?5 IS NOT NULL THEN id END ASC, id DESC LIMIT ?6",
            )?;
            let mut rows = statement
                .query_map(
                    params![
                        owner,
                        query.role_id,
                        query.chapter_id,
                        query.before_id,
                        query.after_id,
                        query.limit.unwrap_or(20).clamp(1, 100)
                    ],
                    |row| {
                        Ok(json!({
                            "id": row.get::<_, i64>(0)?,
                            "chapter_id": row.get::<_, Option<i64>>(1)?,
                            "role": row.get::<_, String>(2)?,
                            "message": row.get::<_, String>(3)?,
                            "message_type": row.get::<_, String>(4)?,
                            "timestamp": row.get::<_, Option<f64>>(5)?
                        }))
                    },
                )?
                .collect::<Result<Vec<_>, _>>()?;
            if query.after_id.is_none() {
                rows.reverse();
            }
            Ok(json!(rows))
        })
    }

    pub fn import_debug_snapshot(&self, snapshot: Snapshot) -> DomainResult<bool> {
        let owner = self.owner();
        if snapshot.owner_user_id != owner {
            return Err(T2Error::Validation("快照数据格式无效".into()));
        }
        self.db.write(self.gate, self.stamp, |tx| {
            let exists = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM role_character WHERE owner_user_id=?1 UNION ALL
                 SELECT 1 FROM chat_history WHERE user_id=?1)",
                [owner],
                |row| row.get::<_, bool>(0),
            )?;
            if exists {
                return Ok(false);
            }
            tx.execute(
                "INSERT INTO role_character(owner_user_id,role_id,role_name,
                 base_valence,base_arousal,base_control,base_trust,base_distance,base_boundary,
                 valence,arousal,control,trust,distance,boundary,created_at,updated_at)
                 VALUES (?1,?2,?3,0,.5,.5,.5,.5,.5,0,.5,.5,.5,.5,.5,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![owner, snapshot.role.role_id, snapshot.role.role_name],
            )?;
            for message in snapshot.messages {
                tx.execute(
                    "INSERT INTO chat_history(id,user_id,role_id,role,message,timestamp,channel,
                        vector_status,memory_eligible,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,'chat',0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                    params![
                        message.id,
                        owner,
                        snapshot.role.role_id,
                        message.role,
                        message.message,
                        message.timestamp
                    ],
                )?;
            }
            Ok(true)
        })
    }

    pub fn advance_read_cursor(&self, payload: &Value) -> DomainResult<Value> {
        let role_id = positive(&payload["role_id"])?;
        let chapter_id = positive(&payload["chapter_id"])?;
        let last_id = positive(&payload["last_read_history_id"])?;
        let owner = self.owner();
        self.db.write(self.gate, self.stamp, |tx| {
            role_exists(tx, owner, role_id, true)?;
            let lineage: Option<String> = tx.query_row(
                "SELECT lineage_id FROM chat_chapter WHERE user_id=?1 AND role_id=?2 AND id=?3
                 AND status='active' AND active_marker='active'",
                params![owner, role_id, chapter_id], |row| row.get(0),
            ).optional()?.ok_or(T2Error::LocalRoleConflict)?;

            // Parent histories are visible only through the tightest fork cutoff on the route.
            let visible: bool = tx.query_row(
                "WITH RECURSIVE route(id, parent, fork, cutoff, depth, seen) AS (
                    SELECT id,parent_chapter_id,forked_from_history_id,NULL,1,printf(',%d,',id)
                    FROM chat_chapter WHERE user_id=?1 AND role_id=?2 AND id=?3
                    UNION ALL
                    SELECT c.id,c.parent_chapter_id,c.forked_from_history_id,
                           min(COALESCE(route.cutoff,route.fork),route.fork),route.depth+1,
                           route.seen || printf('%d,',c.id)
                    FROM route JOIN chat_chapter c ON c.id=route.parent AND c.user_id=?1 AND c.role_id=?2
                    WHERE route.fork IS NOT NULL AND route.depth<32
                      AND instr(route.seen,printf(',%d,',c.id))=0
                 )
                 SELECT EXISTS(SELECT 1 FROM chat_history h JOIN route r ON h.chapter_id=r.id
                    WHERE h.user_id=?1 AND h.role_id=?2 AND h.id=?4 AND (r.cutoff IS NULL OR h.id<=r.cutoff))
                   AND EXISTS(SELECT 1 FROM route WHERE parent IS NULL OR fork IS NULL)",
                params![owner,role_id,chapter_id,last_id], |row| row.get(0),
            )?;
            if !visible {
                return Err(T2Error::LocalRoleConflict);
            }
            let lineage_key = trim_limit(lineage.as_deref().unwrap_or("").trim(), 36);
            let now = jiff::Timestamp::now().as_millisecond() as f64 / 1000.0;
            tx.execute(
                "INSERT INTO conversation_read_cursor
                    (owner_user_id,role_id,lineage_id,chapter_id,last_read_history_id,last_read_at,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?6,?6)
                 ON CONFLICT(owner_user_id,role_id,lineage_id,chapter_id) DO UPDATE SET
                   last_read_history_id=excluded.last_read_history_id,last_read_at=excluded.last_read_at,
                   updated_at=excluded.updated_at
                 WHERE excluded.last_read_history_id > conversation_read_cursor.last_read_history_id",
                params![owner,role_id,lineage_key,chapter_id,last_id,now],
            )?;
            let saved: i64 = tx.query_row(
                "SELECT last_read_history_id FROM conversation_read_cursor
                 WHERE owner_user_id=?1 AND role_id=?2 AND lineage_id=?3 AND chapter_id=?4",
                params![owner,role_id,lineage_key,chapter_id], |row| row.get(0),
            )?;
            Ok(json!({"role_id":role_id,"chapter_id":chapter_id,"lineage_id":lineage,"last_read_history_id":saved}))
        })
    }
}
