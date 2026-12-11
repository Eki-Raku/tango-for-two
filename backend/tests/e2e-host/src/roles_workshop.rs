use super::{blocking, success, ApiError, ApiResult, Host, JsonPayload, RoleScope};
use axum::{
    extract::{rejection::QueryRejection, Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use t2_core::{
    role_assets::RoleAssets,
    runtime::lease,
    workshop::{self, avatar, generation, Kind, ShardUpdate},
    T2Error,
};

pub(super) async fn roles(State(host): State<Host>) -> ApiResult {
    Ok(success(
        blocking(host, |account| {
            RoleAssets::new(&account.db, &account.gate, &account.stamp).list_roles()
        })
        .await?,
    ))
}

pub(super) async fn game_config(State(host): State<Host>) -> ApiResult {
    Ok(success(
        blocking(host, |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                Ok(conn.query_row(
                    "SELECT u.user_name,u.theme,c.role_id,c.role_name,coalesce(cfg.companion_name,'')
                     FROM user u
                     LEFT JOIN role_character c ON c.owner_user_id=u.user_id AND c.role_id=(
                         SELECT r.role_id FROM role_character r WHERE r.owner_user_id=u.user_id
                         AND r.archived_at IS NULL
                         ORDER BY r.role_id=coalesce((SELECT CAST(value AS INTEGER) FROM system_settings
                             WHERE owner_user_id=u.user_id AND key='local_role_id'),0) DESC,
                             r.updated_at DESC,r.role_id LIMIT 1
                     )
                     LEFT JOIN role_config cfg ON cfg.owner_user_id=c.owner_user_id AND cfg.role_id=c.role_id
                     WHERE u.user_id=?1",
                    [account.scope.user_id()],
                    |row| Ok(json!({
                        "user_name":row.get::<_, Option<String>>(0)?,
                        "theme":row.get::<_, String>(1)?,
                        "role_id":row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                        "role_name":row.get::<_, Option<String>>(3)?,
                        "companion_name":row.get::<_, String>(4)?,
                    })),
                )?)
            })
        })
        .await?,
    ))
}

pub(super) async fn select_role(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    #[derive(Deserialize)]
    struct ConfigPatch {
        role_id: Option<i64>,
        theme: Option<String>,
    }
    let patch =
        ConfigPatch::deserialize(&input).map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    if (patch.role_id.is_none() && patch.theme.is_none())
        || patch
            .theme
            .as_deref()
            .is_some_and(|theme| !matches!(theme, "light" | "dark" | "system"))
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, 40001));
    }
    Ok(success(blocking(host, move |account| {
        let owner = account.scope.user_id();
        account.db.write(&account.gate, &account.stamp, |tx| {
            if let Some(role) = patch.role_id {
                let changed = tx.execute(
                    "INSERT INTO system_settings(owner_user_id,key,value,is_encrypted,updated_at)
                     SELECT owner_user_id,'local_role_id',CAST(role_id AS TEXT),0,CURRENT_TIMESTAMP FROM role_character
                     WHERE owner_user_id=?1 AND role_id=?2 AND archived_at IS NULL
                     ON CONFLICT(owner_user_id,key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP",
                    (owner, role),
                )?;
                if changed != 1 { return Err(T2Error::LocalRoleConflict); }
            }
            if let Some(theme) = patch.theme {
                tx.execute("UPDATE user SET theme=?2,updated_at=CURRENT_TIMESTAMP WHERE user_id=?1", (owner, theme))?;
            }
            Ok(Value::Null)
        })
    }).await?))
}

pub(super) async fn save_role(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            RoleAssets::new(&account.db, &account.gate, &account.stamp).save_role(&input)
        })
        .await?,
    ))
}

pub(super) async fn role_detail(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    let scope =
        RoleScope::deserialize(&input).map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            RoleAssets::new(&account.db, &account.gate, &account.stamp).role_config(scope.role_id)
        })
        .await?,
    ))
}

pub(super) fn workshop_success(value: Value) -> Json<Value> {
    success(json!({"status":"ok","data":value}))
}

pub(super) async fn start_profile(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    start_workshop(host, Kind::Profile, input).await
}

pub(super) async fn start_memories(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    start_workshop(host, Kind::Memory, input).await
}

async fn start_workshop(host: Host, kind: Kind, input: Value) -> ApiResult {
    Ok(workshop_success(
        blocking(host, move |account| {
            let owner = account.scope.user_id();
            let now = jiff::Timestamp::now();
            let ttl = jiff::SignedDuration::from_secs(30);
            account.db.write(&account.gate, &account.stamp, |tx| {
                let started = workshop::create(tx, owner, kind, &input, now)?;
                let claim = lease::claim(tx, owner, workshop::LANE, now, ttl)?
                    .filter(|claim| started["task_id"].as_str() == Some(&claim.key))
                    .ok_or(T2Error::LocalRoleConflict)?;
                let work = workshop::open_claim(tx, owner, &claim, now, ttl)?;
                for shard in &work.shards {
                    let response = if account.browser_dev {
                        super::dev_workshop::candidate(&shard.key, &work.request)
                    } else {
                        match shard.key.as_str() {
                            "personality" => json!({"base_values":{},"event_deltas":[]}),
                            "memory" => json!({"memory_candidates":[{
                        "display_title":"书架维护","content":"角色负责维护图书馆的书架。",
                        "kind":"memory","tags":["图书馆"]
                    }],"seed_tags":["图书馆"]}),
                            field => json!({"candidates":[format!("图书馆角色的{field}设定")]}),
                        }
                    };
                    let parsed = generation::parse_shard(
                        kind,
                        &shard.key,
                        &work.request,
                        &response.to_string(),
                    )?;
                    workshop::record_shard(
                        tx,
                        owner,
                        &claim,
                        &shard.key,
                        ShardUpdate::Succeeded(&parsed),
                        now,
                        ttl,
                    )?;
                }
                let result = generation::result(&workshop::read_work(tx, owner, &claim.key)?)?;
                workshop::settle(tx, owner, &claim, Ok(&result), &[], now)?;
                if account.browser_dev {
                    workshop::read(tx, owner, &claim.key, now)
                } else {
                    Ok(started)
                }
            })
        })
        .await?,
    ))
}

pub(super) async fn workshop_task(State(host): State<Host>, Path(id): Path<String>) -> ApiResult {
    Ok(workshop_success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                workshop::read(conn, account.scope.user_id(), &id, jiff::Timestamp::now())
            })
        })
        .await?,
    ))
}

pub(super) async fn create_workshop_role(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(workshop_success(
        blocking(host, move |account| {
            let assets = RoleAssets::new(&account.db, &account.gate, &account.stamp);
            let created = assets.create_workshop_role(&input)?;
            if let Some(task) = created["avatar_task"]["task_id"]
                .as_str()
                .filter(|_| !account.browser_dev)
            {
                super::dev_workshop::finish_avatar(account, Some(task))?;
            }
            Ok(created)
        })
        .await?,
    ))
}

#[derive(Deserialize)]
pub(super) struct AvatarScope {
    role_id: Option<i64>,
}

pub(super) async fn avatar_status(
    State(host): State<Host>,
    Query(scope): Query<AvatarScope>,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            account.db.read(&account.gate, &account.stamp, |conn| {
                Ok(json!(avatar::list(
                    conn,
                    account.scope.user_id(),
                    scope.role_id
                )?))
            })
        })
        .await?,
    ))
}

pub(super) async fn relationship_policy(
    State(host): State<Host>,
    query: Result<Query<RoleScope>, QueryRejection>,
) -> ApiResult {
    let Query(scope) = query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, 40001))?;
    Ok(success(
        blocking(host, move |account| {
            RoleAssets::new(&account.db, &account.gate, &account.stamp)
                .relationship_overview(scope.role_id, true)
        })
        .await?,
    ))
}

pub(super) async fn enable_intimacy(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let scope = RoleScope::deserialize(&input)
                .map_err(|_| T2Error::Validation("invalid role scope".into()))?;
            RoleAssets::new(&account.db, &account.gate, &account.stamp)
                .enable_intimacy(scope.role_id, &input)
        })
        .await?,
    ))
}

pub(super) async fn preview_lifecycle(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let scope = RoleScope::deserialize(&input)
                .map_err(|_| T2Error::Validation("invalid role scope".into()))?;
            RoleAssets::new(&account.db, &account.gate, &account.stamp)
                .preview_lifecycle(scope.role_id, &input)
        })
        .await?,
    ))
}

pub(super) async fn execute_lifecycle(
    State(host): State<Host>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            RoleAssets::new(&account.db, &account.gate, &account.stamp).execute_lifecycle(&input)
        })
        .await?,
    ))
}
