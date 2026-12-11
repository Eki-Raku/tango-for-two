use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::{DomainResult, T2Error};

use super::{
    field_text, invalid, media::PreparedMedia, missing, project_rows, role_exists, RoleAssets,
};

const MAX_STICKERS: i64 = 48;
const ACCOUNT_STICKERS: &str = "SELECT json_object('id',id,'asset_url',asset_url,'label',label,
    'mime_type',mime_type,'size_bytes',size_bytes,'library_scope','account')
    FROM user_sticker WHERE owner_user_id=?1 AND (?2 IS NULL OR id=?2) ORDER BY id";
const ROLE_STICKERS: &str = "SELECT json_object('id',id,'asset_url',asset_url,'label',label,
    'mime_type',mime_type,'size_bytes',size_bytes,'source_type',source_type,'source_url',source_url,
    'display_order',display_order,'emotion_key',emotion_key,'intent_key',intent_key,'intensity',intensity,
    'usage_notes',usage_notes,'created_at',created_at)
    FROM role_sticker WHERE owner_user_id=?1 AND role_id=?2 AND (?3 IS NULL OR id=?3)
    ORDER BY display_order,id";

fn read_stickers(
    conn: &Connection,
    owner: &str,
    role_id: Option<i64>,
    sticker_id: Option<i64>,
) -> DomainResult<Value> {
    if let Some(role_id) = role_id {
        role_exists(conn, owner, role_id, false)?;
        project_rows(conn, ROLE_STICKERS, params![owner, role_id, sticker_id])
    } else {
        project_rows(conn, ACCOUNT_STICKERS, params![owner, sticker_id])
    }
}

fn first_sticker(
    conn: &Connection,
    owner: &str,
    role_id: Option<i64>,
    sticker_id: i64,
) -> DomainResult<Value> {
    let value = read_stickers(conn, owner, role_id, Some(sticker_id))?;
    value.get(0).cloned().ok_or_else(missing)
}

impl RoleAssets<'_> {
    pub fn list_stickers(&self, role_id: Option<i64>) -> DomainResult<Value> {
        self.db.read(self.gate, self.stamp, |conn| {
            read_stickers(conn, self.owner(), role_id, None)
        })
    }

    pub fn upload_sticker(
        &self,
        role_id: Option<i64>,
        label: &str,
        body: &[u8],
    ) -> DomainResult<Value> {
        let owner = self.owner();
        let label = super::trim_limit(label.trim(), 120);
        let label = if label.is_empty() { "表情" } else { &label };
        let media = PreparedMedia::image(body, true)?;

        self.db.write(self.gate, self.stamp, |tx| {
            let (existing, count, next_order) = if let Some(id) = role_id {
                role_exists(tx, owner, id, true)?;
                tx.query_row(
                    "SELECT max(CASE WHEN content_sha256=?3 THEN id END), count(*),
                       coalesce(max(display_order)+1,0) FROM role_sticker WHERE owner_user_id=?1 AND role_id=?2",
                    params![owner,id,media.digest], |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)),
                )?
            } else {
                // On a new local account, create the minimal non-secret FK parent.
                tx.execute(
                    "INSERT OR IGNORE INTO user(user_id,role,account_status,theme,theme_accent,is_verified,is_active,created_at,updated_at)
                     VALUES (?1,'user','active','system','graphite',1,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                    [owner],
                )?;
                let active: bool = tx.query_row(
                    "SELECT account_status='active' AND is_active FROM user WHERE user_id=?1",
                    [owner], |row| row.get(0),
                ).optional()?.unwrap_or(false);
                if !active {
                    return Err(T2Error::LocalAccountRestricted);
                }
                tx.query_row(
                    "SELECT max(CASE WHEN content_sha256=?2 THEN id END), count(*) FROM user_sticker WHERE owner_user_id=?1",
                    params![owner,media.digest], |r| Ok((r.get(0)?, r.get(1)?, 0)),
                )?
            };
            if let Some(existing) = existing {
                return first_sticker(tx, owner, role_id, existing);
            }
            if count >= MAX_STICKERS {
                return Err(invalid("sticker library is full"));
            }
            self.persist_media(tx, &media)?;
            if let Some(role_id) = role_id {
                tx.execute(
                    "INSERT INTO role_sticker(owner_user_id, role_id, asset_url,label,source_type,source_url,
                     mime_type,content_sha256,size_bytes,display_order,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,'upload','',?5,?6,?7,?8,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                    params![owner,role_id,media.url(),label,media.mime,media.digest,body.len(),next_order],
                )?;
            } else {
                tx.execute(
                    "INSERT INTO user_sticker(owner_user_id,asset_url,label,mime_type,content_sha256,size_bytes,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                    params![owner,media.url(),label,media.mime,media.digest,body.len()],
                )?;
            }
            first_sticker(tx, owner, role_id, tx.last_insert_rowid())
        })
    }

    pub fn rename_sticker(&self, sticker_id: i64, label: &str) -> DomainResult<Value> {
        let owner = self.owner();
        let label = field_text(&Value::String(label.to_owned()), 120, false)?;
        let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
        self.db.write(self.gate, self.stamp, |tx| {
            let changed = tx.execute(
                "UPDATE user_sticker SET label=?3,updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND id=?2",
                params![owner,sticker_id,label],
            )?;
            if changed != 1 {
                return Err(missing());
            }
            first_sticker(tx, owner, None, sticker_id)
        })
    }

    pub fn delete_sticker(&self, role_id: Option<i64>, sticker_id: i64) -> DomainResult<Value> {
        let owner = self.owner();
        let (result, deleted_url) = self.db.write(self.gate, self.stamp, |tx| {
            if let Some(role_id) = role_id {
                role_exists(tx, owner, role_id, true)?;
                let deleted_url = tx.query_row(
                    "DELETE FROM role_sticker WHERE owner_user_id=?1 AND role_id=?2 AND id=?3 RETURNING asset_url",
                    params![owner,role_id,sticker_id], |row| row.get::<_, String>(0),
                ).optional()?.ok_or_else(missing)?;
                let remaining = read_stickers(tx, owner, Some(role_id), None)?;
                for (order, sticker) in remaining.as_array().expect("sticker projection is an array").iter().enumerate() {
                    tx.execute(
                        "UPDATE role_sticker SET display_order=?4 WHERE owner_user_id=?1 AND role_id=?2 AND id=?3",
                        params![owner,role_id,sticker["id"].as_i64(),order],
                    )?;
                }
                Ok((read_stickers(tx, owner, Some(role_id), None)?, deleted_url))
            } else {
                let deleted_url = tx.query_row(
                    "DELETE FROM user_sticker WHERE owner_user_id=?1 AND id=?2 RETURNING asset_url",
                    params![owner,sticker_id], |row| row.get::<_, String>(0),
                ).optional()?.ok_or_else(missing)?;
                Ok((Value::Null, deleted_url))
            }
        })?;
        self.prune_media(&[deleted_url]);
        Ok(result)
    }

    pub fn reorder_role_stickers(&self, role_id: i64, ids: &[i64]) -> DomainResult<Value> {
        let owner = self.owner();
        self.db.write(self.gate, self.stamp, |tx| {
            role_exists(tx, owner, role_id, true)?;
            let mut existing = tx.prepare("SELECT id FROM role_sticker WHERE owner_user_id=?1 AND role_id=?2")?;
            let existing = existing.query_map(params![owner,role_id], |row| row.get::<_,i64>(0))?
                .collect::<rusqlite::Result<HashSet<i64>>>()?;
            if ids.len() != existing.len() || ids.iter().copied().collect::<HashSet<_>>() != existing {
                return Err(invalid("sticker order must include each current sticker once"));
            }
            for (order, id) in ids.iter().enumerate() {
                tx.execute(
                    "UPDATE role_sticker SET display_order=?4,updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND role_id=?2 AND id=?3",
                    params![owner,role_id,id,order],
                )?;
            }
            read_stickers(tx, owner, Some(role_id), None)
        })
    }
}
