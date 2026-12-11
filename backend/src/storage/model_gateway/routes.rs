use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::{
    domain::billing::{BillingSource, FallbackAuthorization},
    personal_settings::{model_parent, PURPOSES},
    DomainResult, T2Error,
};

pub(super) const BAD_ROUTE: T2Error = T2Error::LocalStorage("invalid stored model route");

/// A provider route contains no address, credential reference or prompt data.
/// Resolve the current connection separately and compare the captured revision
/// immediately before dispatch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelRouteSnapshot {
    pub purpose: String,
    pub source: BillingSource,
    pub route_epoch: u64,
    pub connection_id: Option<i64>,
    pub connection_revision: Option<u64>,
    pub model: String,
    pub thinking: bool,
    pub allows_platform_fallback: bool,
}

impl ModelRouteSnapshot {
    pub fn fallback_authorization(&self) -> Option<FallbackAuthorization> {
        if self.source != BillingSource::Custom || !self.allows_platform_fallback {
            return None;
        }
        Some(FallbackAuthorization {
            epoch: self.route_epoch,
            connection_id: self.connection_id?,
            connection_revision: self.connection_revision?,
        })
    }
}

pub fn resolve_model_route(db: &Connection, purpose: &str) -> DomainResult<ModelRouteSnapshot> {
    if matches!(purpose, "recall_chat" | "recall_background") {
        return Ok(ModelRouteSnapshot {
            purpose: purpose.to_owned(),
            source: BillingSource::Platform,
            route_epoch: 0,
            connection_id: None,
            connection_revision: None,
            model: String::new(),
            thinking: false,
            allows_platform_fallback: false,
        });
    }
    if !PURPOSES.contains(&purpose) {
        return Err(T2Error::Validation("模型用途无效".into()));
    }
    let (epoch, source, connection, revision, model, thinking, fallback, usable) = db
        .query_row(
            "SELECT max(coalesce(own_revision.revision,0),coalesce(parent_revision.revision,0)),
                    coalesce(r.source,'platform'),r.connection_id,c.revision,
                    coalesce(r.model_name,''),coalesce(r.thinking,0),
                    coalesce(r.fallback_to_platform,0),coalesce(c.enabled=1 AND c.key_ref IS NOT NULL,0)
             FROM local_model_route_epoch e
             LEFT JOIN local_model_route own ON own.purpose=?1
             LEFT JOIN local_model_route r ON r.purpose=coalesce(own.purpose,?2)
             LEFT JOIN local_model_route_revision own_revision ON own_revision.purpose=?1
             LEFT JOIN local_model_route_revision parent_revision ON own.purpose IS NULL AND parent_revision.purpose=?2
             LEFT JOIN local_model_connection c ON c.id=r.connection_id WHERE e.id=1",
            rusqlite::params![purpose, model_parent(purpose)],
            |r| Ok((r.get::<_,u64>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<i64>>(2)?,
                    r.get::<_,Option<u64>>(3)?,r.get::<_,String>(4)?,r.get::<_,bool>(5)?,
                    r.get::<_,bool>(6)?,r.get::<_,bool>(7)?)),
        ).map_err(|_| BAD_ROUTE)?;
    let source = match source.as_str() {
        "platform" => BillingSource::Platform,
        "custom" if usable && connection.is_some() && revision.is_some() && !model.is_empty() => {
            BillingSource::Custom
        }
        "custom" => return Err(T2Error::Validation("个人模型连接不可用".into())),
        _ => return Err(BAD_ROUTE),
    };
    Ok(ModelRouteSnapshot {
        purpose: purpose.to_owned(),
        source,
        route_epoch: epoch,
        connection_id: connection,
        connection_revision: revision,
        model,
        thinking,
        allows_platform_fallback: fallback,
    })
}

pub fn verify_model_route(db: &Connection, expected: &ModelRouteSnapshot) -> DomainResult<()> {
    if resolve_model_route(db, &expected.purpose)? == *expected {
        Ok(())
    } else {
        Err(T2Error::Validation("模型路由已更新".into()))
    }
}
