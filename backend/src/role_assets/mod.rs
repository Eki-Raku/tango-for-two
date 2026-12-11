//! Local account-bound role, card, media and reading repositories.
mod card;
pub(crate) mod lifecycle;
mod media;
mod reading;
mod roles;
pub mod shared;
mod stickers;
mod workshop;

pub use card::{prepare_shared_card, CARD_FILE_LIMIT, CARD_REQUEST_LIMIT};
pub use media::{prepare_shared_photo, shared_sticker_mime, MEDIA_URL_PREFIX};
pub use reading::{
    parse_snapshot, validate_history_query, HistoryQuery, Snapshot, SnapshotMessage, SnapshotRole,
};

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::{AccountDb, AccountGate, DomainResult, SessionStamp, T2Error};

use t2_rules::role_profile::TAG_LENGTH_LIMIT;
pub(crate) use t2_rules::role_profile::{
    profile_text_limit, CARD_TAG_LIMIT, MEMORY_CONTENT_LIMIT, MEMORY_TAG_LIMIT, ROLE_SHORT_TEXT_LIMIT,
};

pub struct RoleAssets<'a> {
    db: &'a AccountDb,
    gate: &'a AccountGate,
    stamp: &'a SessionStamp,
}

impl<'a> RoleAssets<'a> {
    pub fn new(db: &'a AccountDb, gate: &'a AccountGate, stamp: &'a SessionStamp) -> Self {
        Self { db, gate, stamp }
    }

    fn owner(&self) -> &str {
        self.db.scope().user_id()
    }
}

fn invalid(reason: &'static str) -> T2Error {
    T2Error::Validation(reason.into())
}

fn missing() -> T2Error {
    T2Error::NotFound("local role asset".into())
}

fn role_exists(conn: &Connection, owner: &str, role_id: i64, write: bool) -> DomainResult<()> {
    let archived: Option<Option<String>> = conn
        .query_row(
            "SELECT archived_at FROM role_character WHERE owner_user_id=?1 AND role_id=?2",
            rusqlite::params![owner, role_id],
            |row| row.get(0),
        )
        .optional()?;
    match archived {
        None => Err(missing()),
        Some(Some(_)) if write => Err(T2Error::LocalRoleConflict),
        _ => Ok(()),
    }
}

fn project_rows(
    conn: &Connection,
    sql: &str,
    parameters: impl rusqlite::Params,
) -> DomainResult<Value> {
    let mut statement = conn.prepare(sql)?;
    let rows = statement
        .query_map(parameters, |row| {
            let value: String = row.get(0)?;
            serde_json::from_str::<Value>(&value).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(rows))
}

fn field_text(value: &Value, limit: usize, required: bool) -> DomainResult<String> {
    let value = value.as_str().ok_or_else(|| invalid("expected text"))?;
    if value.chars().count() > limit || required && value.trim().is_empty() {
        return Err(invalid("invalid text length"));
    }
    Ok(value.trim().to_owned())
}

fn trim_limit(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

fn tags(value: &Value, limit: usize) -> DomainResult<Vec<String>> {
    let values = value
        .as_array()
        .filter(|items| items.len() <= limit)
        .ok_or_else(|| invalid("invalid tags"))?;
    values
        .iter()
        .map(|value| field_text(value, TAG_LENGTH_LIMIT, true))
        .collect()
}

fn positive(value: &Value) -> DomainResult<i64> {
    value
        .as_i64()
        .filter(|value| *value > 0)
        .ok_or_else(|| invalid("invalid identifier"))
}
