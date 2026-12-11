use std::{collections::HashSet, fmt};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{AccountDb, AccountGate, DomainResult, SessionStamp, T2Error};

pub const PURPOSES: [&str; 12] = [
    "chat",
    "intent",
    "memory",
    "vision",
    "image",
    "calendar",
    "schedule",
    "life",
    "diary",
    "contact",
    "workshop",
    "deep_recall",
];
pub const READONLY_PURPOSES: [&str; 3] = ["web_search", "rerank", "embedding"];

pub fn model_parent(purpose: &str) -> Option<&'static str> {
    match purpose {
        "vision" | "calendar" | "schedule" | "life" | "diary" | "contact" | "workshop" => {
            Some("chat")
        }
        "deep_recall" => Some("memory"),
        _ => None,
    }
}

fn invalid(message: &'static str) -> T2Error {
    T2Error::Validation(message.into())
}

/// Opaque references are the only credential data written to SQLite.
pub trait PersonalSecretStore {
    fn has(&self, reference: &str) -> DomainResult<bool>;
    fn put(&self, reference: &str, key: &str) -> DomainResult<()>;
    fn delete(&self, reference: &str) -> DomainResult<()>;
}

/// Abort cleanup removes staged secrets. Successful commit deletes superseded credentials.
struct SecretJournal<'a> {
    db: &'a AccountDb,
    gate: &'a AccountGate,
    stamp: &'a SessionStamp,
    _lock: std::fs::File,
}

pub struct SecretChanges<'a> {
    store: &'a dyn PersonalSecretStore,
    staged: Vec<String>,
    committed: bool,
    journal: Option<SecretJournal<'a>>,
}

impl<'a> SecretChanges<'a> {
    #[cfg(test)]
    fn new(store: &'a dyn PersonalSecretStore) -> Self {
        Self {
            store,
            staged: vec![],
            committed: false,
            journal: None,
        }
    }

    pub fn for_account(
        store: &'a dyn PersonalSecretStore,
        db: &'a AccountDb,
        gate: &'a AccountGate,
        stamp: &'a SessionStamp,
    ) -> DomainResult<Self> {
        let lock = db
            .lock_personal_secrets(false)?
            .ok_or_else(|| invalid("正在清理本机密钥，请稍后重试"))?;
        Ok(Self {
            store,
            staged: vec![],
            committed: false,
            journal: Some(SecretJournal {
                db,
                gate,
                stamp,
                _lock: lock,
            }),
        })
    }

    pub fn commit(mut self) {
        self.committed = true;
    }

    fn stage(&mut self, scope: &str, key: String) -> DomainResult<String> {
        let reference = format!("{scope}-{}", Uuid::new_v4().simple());
        if let Some(journal) = &self.journal {
            journal.db.write(journal.gate, journal.stamp, |tx| {
                queue_removal(tx, Some(&reference))
            })?;
        }
        self.staged.push(reference.clone());
        self.store.put(&reference, &key)?;
        Ok(reference)
    }
}

impl Drop for SecretChanges<'_> {
    fn drop(&mut self) {
        if !self.committed {
            for reference in &self.staged {
                let _ = self.store.delete(reference);
            }
        }
    }
}

fn queue_removal(db: &Connection, reference: Option<&str>) -> DomainResult<()> {
    if let Some(reference) = reference {
        db.execute(
            "INSERT OR IGNORE INTO local_personal_secret_cleanup(key_ref) VALUES(?1)",
            [reference],
        )?;
    }
    Ok(())
}

/// The same journal covers obsolete keys and pending keys left by a killed process.
pub fn cleanup_personal_secrets(
    db: &AccountDb,
    gate: &AccountGate,
    stamp: &SessionStamp,
    store: &dyn PersonalSecretStore,
) -> DomainResult<()> {
    let Some(_lock) = db.lock_personal_secrets(true)? else {
        return Ok(());
    };
    for reference in db.read(gate, stamp, obsolete_secret_refs)? {
        if store.delete(&reference).is_ok() {
            db.write(gate, stamp, |tx| clear_cleanup_reference(tx, &reference))?;
        }
    }
    Ok(())
}

fn obsolete_secret_refs(db: &Connection) -> DomainResult<Vec<String>> {
    let mut statement = db.prepare("SELECT key_ref FROM local_personal_secret_cleanup")?;
    let rows = statement.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn clear_cleanup_reference(db: &Connection, reference: &str) -> DomainResult<()> {
    db.execute(
        "DELETE FROM local_personal_secret_cleanup WHERE key_ref=?1",
        [reference],
    )?;
    Ok(())
}

enum KeyChange {
    Keep,
    Remove,
    Set(String),
}

fn key_change(key: Option<String>, clear: bool) -> DomainResult<KeyChange> {
    match key {
        Some(_) if clear => Err(invalid("不能同时保存和清除密钥")),
        Some(key) if !crate::providers::api_key_is_valid(&key) => Err(invalid("密钥格式无效")),
        Some(key) => Ok(KeyChange::Set(key)),
        None if clear => Ok(KeyChange::Remove),
        None => Ok(KeyChange::Keep),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionInput {
    name: Option<String>,
    base_url: Option<String>,
    enabled: Option<bool>,
    api_key: Option<String>,
    #[serde(default)]
    clear_api_key: bool,
    #[serde(default)]
    protocol: Option<String>,
}

#[derive(PartialEq, Eq, Serialize)]
pub struct ModelConnection {
    pub id: i64,
    pub name: String,
    pub base_url: String,
    pub enabled: bool,
    pub revision: i64,
    pub has_api_key: bool,
    pub protocol: String,
}

impl fmt::Debug for ModelConnection {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.debug_struct("ModelConnection")
            .field("id", &self.id)
            .field("protocol", &self.protocol)
            .finish_non_exhaustive()
    }
}

fn clean_protocol(value: Option<String>, fallback: &str) -> DomainResult<String> {
    let raw = match value {
        Some(v) => v.trim().to_ascii_lowercase(),
        None => fallback.to_owned(),
    };
    if matches!(raw.as_str(), "openai" | "anthropic") {
        Ok(raw)
    } else {
        Err(invalid("请选择支持的协议类型"))
    }
}

fn projected(row: &rusqlite::Row<'_>) -> rusqlite::Result<(ModelConnection, Option<String>)> {
    Ok((
        ModelConnection {
            id: row.get(0)?,
            name: row.get(1)?,
            base_url: row.get(2)?,
            enabled: row.get(3)?,
            revision: row.get(4)?,
            has_api_key: false,
            protocol: row.get(6)?,
        },
        row.get(5)?,
    ))
}

fn single(db: &Connection, id: i64) -> DomainResult<(ModelConnection, Option<String>)> {
    db.query_row(
        "SELECT id,name,base_url,enabled,revision,key_ref,protocol FROM local_model_connection WHERE id=?1",
        [id],
        projected,
    )
    .optional()?
    .ok_or_else(|| invalid("连接已删除或不存在"))
}

pub fn connection_target(
    db: &Connection,
    id: i64,
) -> DomainResult<(ModelConnection, Option<String>)> {
    single(db, id)
}

fn exists(store: &dyn PersonalSecretStore, reference: Option<&str>) -> DomainResult<bool> {
    reference
        .map(|reference| store.has(reference))
        .unwrap_or(Ok(false))
}

pub fn model_key_refs(db: &Connection) -> DomainResult<Vec<String>> {
    let mut statement = db.prepare(
        "SELECT key_ref FROM local_model_connection WHERE key_ref IS NOT NULL ORDER BY id",
    )?;
    let rows = statement.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn connections(
    db: &Connection,
    has_key: impl Fn(&str) -> DomainResult<bool>,
) -> DomainResult<Vec<ModelConnection>> {
    let mut rows = db.prepare(
        "SELECT id,name,base_url,enabled,revision,key_ref,protocol FROM local_model_connection ORDER BY id",
    )?;
    let entries = rows
        .query_map([], projected)?
        .collect::<Result<Vec<_>, _>>()?;
    entries
        .into_iter()
        .map(|(mut entry, key)| {
            entry.has_api_key = key.as_deref().map(&has_key).transpose()?.unwrap_or(false);
            Ok(entry)
        })
        .collect()
}

fn validated_base_url(raw: &str) -> DomainResult<String> {
    let raw = raw.trim();
    let url = url::Url::parse(raw).map_err(|_| invalid("连接地址无效"))?;
    if raw.len() > 2048
        || url.scheme() != "https"
        || url.host_str().is_none()
        || raw.chars().any(char::is_whitespace)
        || url.query().is_some()
        || url.fragment().is_some()
        || url.password().is_some()
        || !url.username().is_empty()
    {
        return Err(invalid("请填写不含凭据的 HTTPS 连接地址"));
    }
    Ok(url.as_str().trim_end_matches('/').into())
}

struct KeyUpdate {
    previous: Option<String>,
    change: Option<KeyChange>,
    staged_reference: Option<Option<String>>,
}

impl KeyUpdate {
    fn new(previous: Option<String>, change: KeyChange) -> Self {
        Self {
            previous,
            change: Some(change),
            staged_reference: None,
        }
    }

    fn stage(&mut self, scope: &str, changes: &mut SecretChanges<'_>) -> DomainResult<bool> {
        let change = self
            .change
            .take()
            .ok_or(T2Error::LocalStorage("key already staged"))?;
        let (next, available) = match change {
            KeyChange::Keep => {
                let present = exists(changes.store, self.previous.as_deref())?;
                (self.previous.clone(), present)
            }
            KeyChange::Remove => (None, false),
            KeyChange::Set(key) => (Some(changes.stage(scope, key)?), true),
        };
        self.staged_reference = Some(next);
        Ok(available)
    }

    fn write(self, db: &Connection) -> DomainResult<Option<String>> {
        let next = self
            .staged_reference
            .ok_or(T2Error::LocalStorage("key has not been staged"))?;
        if self.previous != next {
            queue_removal(db, self.previous.as_deref())?;
            if let Some(reference) = &next {
                clear_cleanup_reference(db, reference)?;
            }
        }
        Ok(next)
    }
}

pub struct ConnectionUpdate {
    previous: Option<ModelConnection>,
    connection: ModelConnection,
    key: KeyUpdate,
    catalog_changed: bool,
}

impl ConnectionUpdate {
    pub fn stage(&mut self, changes: &mut SecretChanges<'_>) -> DomainResult<()> {
        self.connection.has_api_key = self
            .key
            .stage(&format!("model-{}", self.connection.id), changes)?;
        Ok(())
    }

    pub fn write(self, db: &rusqlite::Transaction<'_>) -> DomainResult<ModelConnection> {
        let ModelConnection {
            id,
            name,
            base_url,
            enabled,
            revision,
            protocol,
            ..
        } = &self.connection;
        if let Some(previous) = self.previous {
            let current = single(db, *id)?;
            if current.0 != previous || current.1 != self.key.previous {
                return Err(invalid("模型连接已更新，请重新读取"));
            }
            let reference = self.key.write(db)?;
            db.execute(
                "UPDATE local_model_connection SET name=?1,base_url=?2,enabled=?3,
                 revision=?4,key_ref=?5,protocol=?6,catalog_json=CASE WHEN ?7 THEN NULL ELSE catalog_json END
                 WHERE id=?8",
                params![name, base_url, enabled, revision, reference, protocol, self.catalog_changed, id],
            )?;
        } else {
            let reference = self.key.write(db)?;
            db.execute(
                "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref,protocol)
                 VALUES(?1,?2,?3,?4,?5,?6)",
                params![id, name, base_url, enabled, reference, protocol],
            )?;
        }
        Ok(self.connection)
    }
}

pub fn prepare_connection(
    db: &Connection,
    id: Option<i64>,
    input: ConnectionInput,
) -> DomainResult<ConnectionUpdate> {
    let change = key_change(input.api_key, input.clear_api_key)?;
    let name = input.name.map(|value| value.trim().to_string());
    if name.as_ref().is_some_and(|value| {
        value.is_empty() || value.len() > 255 || value.chars().any(char::is_control)
    }) {
        return Err(invalid("连接名称无效"));
    }
    let base_url = input
        .base_url
        .as_deref()
        .map(validated_base_url)
        .transpose()?;
    let requested_protocol = input.protocol;
    let (id, name, base_url, enabled, revision, previous, previous_key, protocol, catalog_changed) =
        match id {
            None => {
                let name = name.ok_or_else(|| invalid("请填写连接名称"))?;
                let base_url = base_url.ok_or_else(|| invalid("请填写连接地址"))?;
                if !matches!(change, KeyChange::Set(_)) {
                    return Err(invalid("请填写密钥"));
                }
                let enabled = input.enabled.unwrap_or(true);
                let protocol = clean_protocol(requested_protocol, "openai")?;
                // Reserve the AUTOINCREMENT id without publishing a connection.
                // The insert and delete are in the same account transaction.
                db.execute(
                "INSERT INTO local_model_connection(name,base_url,enabled,protocol) VALUES(?1,?2,?3,?4)",
                params![name, base_url, enabled, protocol],
            )?;
                let id = db.last_insert_rowid();
                db.execute("DELETE FROM local_model_connection WHERE id=?1", [id])?;
                (id, name, base_url, enabled, 1, None, None, protocol, false)
            }
            Some(id) => {
                let (old, key) = single(db, id)?;
                let base_url = base_url.unwrap_or_else(|| old.base_url.clone());
                if base_url != old.base_url && matches!(change, KeyChange::Keep) {
                    return Err(invalid("更改连接地址时请更新或清除密钥"));
                }
                let enabled = input.enabled.unwrap_or(old.enabled);
                let protocol = clean_protocol(requested_protocol, &old.protocol)?;
                let changed = old.base_url != base_url
                    || old.protocol != protocol
                    || enabled != old.enabled
                    || !matches!(change, KeyChange::Keep)
                        && (key.is_some() || matches!(change, KeyChange::Set(_)));
                let name = name.unwrap_or_else(|| old.name.clone());
                let revision = old.revision + i64::from(changed);
                (
                    id,
                    name,
                    base_url,
                    enabled,
                    revision,
                    Some(old),
                    key,
                    protocol,
                    changed,
                )
            }
        };
    Ok(ConnectionUpdate {
        previous,
        connection: ModelConnection {
            id,
            name,
            base_url,
            enabled,
            revision,
            has_api_key: false,
            protocol,
        },
        key: KeyUpdate::new(previous_key, change),
        catalog_changed,
    })
}

mod catalog;
pub use catalog::{connection_catalog, write_connection_catalog, CatalogModel, PrivateCatalog};

pub fn delete_connection(db: &Connection, id: i64) -> DomainResult<()> {
    let (_, key) = single(db, id)?;
    let in_use: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_model_route WHERE connection_id=?1)",
        [id],
        |row| row.get(0),
    )?;
    if in_use {
        return Err(invalid("请先调整引用此连接的模型用途"));
    }
    db.execute("DELETE FROM local_model_connection WHERE id=?1", [id])?;
    queue_removal(db, key.as_deref())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ModelRoute {
    purpose: String,
    source: String,
    connection_id: Option<i64>,
    #[serde(default)]
    model_name: String,
    #[serde(default)]
    thinking: bool,
    #[serde(default)]
    fallback_to_platform: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RoutesInput {
    pub routes: Vec<ModelRoute>,
}

impl RoutesInput {
    pub fn reject_readonly_purposes(&self) -> DomainResult<()> {
        if self
            .routes
            .iter()
            .any(|route| READONLY_PURPOSES.contains(&route.purpose.as_str()))
        {
            return Err(invalid("平台托管用途为只读，无法修改"));
        }
        Ok(())
    }
}

pub fn routes(db: &Connection) -> DomainResult<Vec<ModelRoute>> {
    let mut statement = db.prepare("SELECT purpose,source,connection_id,model_name,thinking,fallback_to_platform FROM local_model_route ORDER BY purpose")?;
    let rows = statement.query_map([], |row| {
        Ok(ModelRoute {
            purpose: row.get(0)?,
            source: row.get(1)?,
            connection_id: row.get(2)?,
            model_name: row.get(3)?,
            thinking: row.get(4)?,
            fallback_to_platform: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn write_routes(
    db: &Connection,
    has_key: impl Fn(&str) -> DomainResult<bool>,
    input: RoutesInput,
) -> DomainResult<()> {
    input.reject_readonly_purposes()?;
    let mut seen = HashSet::new();
    for route in &input.routes {
        if !PURPOSES.contains(&route.purpose.as_str()) || !seen.insert(&route.purpose) {
            return Err(invalid("模型用途无法识别或重复"));
        }
        match route.source.as_str() {
            "platform" | "inherit"
                if (route.source != "inherit" || model_parent(&route.purpose).is_some())
                    && route.connection_id.is_none()
                    && route.model_name.is_empty()
                    && !route.thinking
                    && !route.fallback_to_platform => {}
            "custom" => {
                let id = route
                    .connection_id
                    .ok_or_else(|| invalid("请选择模型连接"))?;
                let (connection, key) = single(db, id)?;
                if !connection.enabled
                    || !key.as_deref().map(&has_key).transpose()?.unwrap_or(false)
                {
                    return Err(invalid("模型连接不可用"));
                }
                if route.model_name.trim().is_empty()
                    || route.model_name.len() > 255
                    || route.model_name.chars().any(char::is_control)
                {
                    return Err(invalid("模型名称无效"));
                }
                if route.purpose == "image" && route.thinking {
                    return Err(invalid("模型用途配置无效"));
                }
            }
            _ => return Err(invalid("模型来源无效")),
        }
    }
    let explicit: HashSet<_> = input
        .routes
        .iter()
        .filter(|route| route.source != "inherit")
        .map(|route| route.purpose.as_str())
        .collect();
    for existing in routes(db)? {
        if !explicit.contains(existing.purpose.as_str()) {
            db.execute(
                "DELETE FROM local_model_route WHERE purpose=?1",
                [&existing.purpose],
            )?;
        }
    }
    for route in input
        .routes
        .iter()
        .filter(|route| route.source != "inherit")
    {
        db.execute(
            "INSERT INTO local_model_route(purpose,source,connection_id,model_name,thinking,fallback_to_platform)
             VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(purpose) DO UPDATE SET source=excluded.source,connection_id=excluded.connection_id,
                model_name=excluded.model_name,thinking=excluded.thinking,fallback_to_platform=excluded.fallback_to_platform
             WHERE (local_model_route.source,local_model_route.connection_id,local_model_route.model_name,
                    local_model_route.thinking,local_model_route.fallback_to_platform)
                 IS NOT (excluded.source,excluded.connection_id,excluded.model_name,excluded.thinking,excluded.fallback_to_platform)",
            params![route.purpose,route.source,route.connection_id,route.model_name.trim(),route.thinking,
                route.fallback_to_platform],
        )?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct SearchSettings {
    provider: String,
    has_api_key: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchInput {
    provider: String,
    api_key: Option<String>,
    #[serde(default)]
    clear_api_key: bool,
}

pub fn stored_search(db: &Connection) -> DomainResult<(String, Option<String>)> {
    Ok(db
        .query_row(
            "SELECT provider,key_ref FROM local_search_settings WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .unwrap_or_else(|| ("baidu".into(), None)))
}

pub fn search_settings(
    db: &Connection,
    store: &dyn PersonalSecretStore,
) -> DomainResult<SearchSettings> {
    let (provider, reference) = stored_search(db)?;
    Ok(SearchSettings {
        provider,
        has_api_key: exists(store, reference.as_deref())?,
    })
}

pub struct SearchUpdate {
    old_provider: String,
    provider: String,
    key: KeyUpdate,
    has_api_key: bool,
}

impl SearchUpdate {
    pub fn stage(&mut self, changes: &mut SecretChanges<'_>) -> DomainResult<()> {
        self.has_api_key = self
            .key
            .stage(&format!("search-{}", self.provider), changes)?;
        Ok(())
    }

    pub fn write(self, db: &rusqlite::Transaction<'_>) -> DomainResult<SearchSettings> {
        let (provider, reference) = stored_search(db)?;
        if provider != self.old_provider || reference != self.key.previous {
            return Err(invalid("搜索设置已更新，请重新读取"));
        }
        let reference = self.key.write(db)?;
        db.execute(
            "INSERT INTO local_search_settings(id,provider,key_ref) VALUES(1,?1,?2)
            ON CONFLICT(id) DO UPDATE SET provider=excluded.provider,key_ref=excluded.key_ref",
            params![self.provider, reference],
        )?;
        Ok(SearchSettings {
            provider: self.provider,
            has_api_key: self.has_api_key,
        })
    }
}

pub fn prepare_search(db: &Connection, input: SearchInput) -> DomainResult<SearchUpdate> {
    if !["brave", "baidu"].contains(&input.provider.as_str()) {
        return Err(invalid("请选择支持的搜索服务"));
    }
    let (old_provider, old_reference) = stored_search(db)?;
    let mut change = key_change(input.api_key, input.clear_api_key)?;
    if old_provider != input.provider && matches!(change, KeyChange::Keep) {
        change = KeyChange::Remove;
    }
    Ok(SearchUpdate {
        old_provider,
        provider: input.provider,
        key: KeyUpdate::new(old_reference, change),
        has_api_key: false,
    })
}

pub fn memory_retrieval(db: &Connection) -> DomainResult<String> {
    Ok(db
        .query_row(
            "SELECT mode FROM local_memory_retrieval WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_else(|| "hybrid".into()))
}

pub fn memory_retrieval_mode(
    db: &Connection,
) -> DomainResult<crate::storage::memory_recall::RecallMode> {
    use crate::storage::memory_recall::RecallMode;
    match memory_retrieval(db)?.as_str() {
        "hybrid" => Ok(RecallMode::Hybrid),
        "full_text" => Ok(RecallMode::FullText),
        "semantic" => Ok(RecallMode::Semantic),
        _ => Err(T2Error::LocalStorage(
            "invalid stored memory retrieval mode",
        )),
    }
}

pub fn write_memory_retrieval(db: &Connection, mode: &str) -> DomainResult<()> {
    if !["hybrid", "full_text", "semantic"].contains(&mode) {
        return Err(invalid("不支持此检索方式"));
    }
    db.execute("INSERT INTO local_memory_retrieval(id,mode) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET mode=excluded.mode", [mode])?;
    Ok(())
}

#[cfg(test)]
mod tests;
