//! 个人模型连接的模型目录缓存读取与同步写入。
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CatalogModel {
    pub id: String,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PrivateCatalog {
    pub connection_revision: i64,
    pub state: String,
    pub models: Vec<CatalogModel>,
    pub last_synced_at: Option<String>,
    pub last_error_code: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredCatalog {
    #[serde(default)]
    connection_revision: i64,
    #[serde(default)]
    models: Option<Vec<CatalogModel>>,
    #[serde(default)]
    last_synced_at: Option<String>,
    #[serde(default)]
    last_error_code: Option<String>,
}

fn project_catalog(revision: i64, enabled: bool, raw: Option<String>) -> PrivateCatalog {
    let parsed: Option<StoredCatalog> = raw
        .as_deref()
        .and_then(|json| serde_json::from_str(json).ok())
        .filter(|saved: &StoredCatalog| enabled && saved.connection_revision == revision);
    let saved = parsed.unwrap_or_default();
    let state = if saved.last_error_code.is_some() {
        "error"
    } else if saved.models.is_some() {
        "ready"
    } else {
        "never_synced"
    };
    PrivateCatalog {
        connection_revision: revision,
        state: state.to_owned(),
        models: saved.models.unwrap_or_default(),
        last_synced_at: saved.last_synced_at,
        last_error_code: saved.last_error_code,
    }
}

/// 读取指定个人模型连接的目录同步状态与已缓存模型列表。
pub fn connection_catalog(db: &Connection, id: i64) -> DomainResult<PrivateCatalog> {
    let (revision, enabled, raw): (i64, bool, Option<String>) = db
        .query_row(
            "SELECT revision, enabled, catalog_json FROM local_model_connection WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| invalid("连接已删除或不存在"))?;
    Ok(project_catalog(revision, enabled, raw))
}

/// 在修订版本匹配且连接启用时保存模型目录或最近一次同步错误。
pub fn write_connection_catalog(
    db: &Connection,
    id: i64,
    expected_revision: i64,
    models: Option<Vec<CatalogModel>>,
    last_synced_at: Option<String>,
    error_code: Option<String>,
) -> DomainResult<PrivateCatalog> {
    let (revision, enabled, raw): (i64, bool, Option<String>) = db
        .query_row(
            "SELECT revision, enabled, catalog_json FROM local_model_connection WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| invalid("连接已删除或不存在"))?;
    if revision != expected_revision || !enabled {
        return Err(invalid("同步期间模型连接已变更，请重试"));
    }
    let mut saved: StoredCatalog = raw
        .as_deref()
        .and_then(|json| serde_json::from_str(json).ok())
        .filter(|item: &StoredCatalog| item.connection_revision == revision)
        .unwrap_or_default();
    saved.connection_revision = revision;
    saved.last_error_code = error_code;
    if let Some(models) = models {
        saved.models = Some(models);
        if last_synced_at.is_some() {
            saved.last_synced_at = last_synced_at;
        }
    }
    let encoded = serde_json::to_string(&saved)?;
    db.execute(
        "UPDATE local_model_connection SET catalog_json=?1 WHERE id=?2",
        params![encoded, id],
    )?;
    Ok(project_catalog(revision, enabled, Some(encoded)))
}
