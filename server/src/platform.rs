use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Method, RequestBuilder, StatusCode};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

use crate::store::Job;

pub(crate) const MODEL_TIMEOUT: Duration = Duration::from_secs(165);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(40);
const RECEIPT_TIMEOUT: Duration = Duration::from_secs(5);
const RECALL_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone)]
pub struct Platform {
    client: Client,
    origin: reqwest::Url,
    authority_key: String,
    notice_keys: Arc<[String]>,
    pub(crate) metrics: crate::metrics::Metrics,
    read_identities: Arc<Mutex<HashMap<[u8; 32], CachedIdentity>>>,
}

#[derive(Debug, thiserror::Error)]
#[error("最小云请求失败")]
pub struct PlatformError {
    pub status: Option<StatusCode>,
    pub unsent: bool,
}

#[derive(Deserialize)]
struct Envelope<T> {
    code: Option<u16>,
    data: T,
}

#[derive(Clone, Deserialize)]
pub struct Identity {
    pub account_id: String,
    pub session_id: Option<String>,
    pub permissions: Vec<String>,
    pub player_clock: PlayerClock,
}

#[derive(Clone, Deserialize)]
pub struct PlayerClock {
    pub timezone: String,
    pub revision: i64,
}

struct CachedIdentity {
    user: Identity,
    valid_until: Instant,
}

fn verified_token_lifetime(token: &str, now: i64) -> Option<Duration> {
    let mut parts = token.strip_prefix("Bearer ")?.split('.');
    let claims = parts.nth(1)?;
    if parts.next()?.is_empty() || parts.next().is_some() {
        return None;
    }
    let decoded = URL_SAFE_NO_PAD.decode(claims).ok()?;
    let expiry = serde_json::from_slice::<Value>(&decoded).ok()?["exp"].as_i64()?;
    let remaining = expiry.checked_sub(now)?.checked_sub(1)?;
    (remaining > 0).then(|| Duration::from_secs(remaining.min(30) as u64))
}

#[derive(Deserialize)]
pub struct Receipt {
    request_id: Uuid,
    pub status: ReceiptStatus,
    pub result: Option<Value>,
    pub failure_reason: Option<String>,
}

pub use t2_rules::model_receipt::Status as ReceiptStatus;

impl PlatformError {
    fn model_delivery_unknown() -> Self {
        Self {
            status: None,
            unsent: false,
        }
    }
}

fn parse_model_receipt(envelope: Envelope<Receipt>, id: Uuid) -> Result<Receipt, PlatformError> {
    let receipt = envelope.data;
    if envelope.code != Some(200)
        || receipt.request_id != id
        || !receipt.status.accepts_result(receipt.result.as_ref())
    {
        return Err(PlatformError::model_delivery_unknown());
    }
    Ok(receipt)
}

fn model_purpose(job: &Job) -> &str {
    if job.kind == "schedule" && job.payload.get("month").is_some() {
        "calendar"
    } else if job.kind == "chat"
        && (job.payload["attachment_id"].is_string()
            || job.payload["review_attachment_id"].is_string()
            || job.payload["attachment_ids"].is_array())
    {
        "vision"
    } else {
        &job.kind
    }
}

async fn lookup_model_receipt<F: Future<Output = Result<Receipt, PlatformError>>>(
    purpose: &str,
    mut lookup: impl FnMut(&str) -> F,
) -> Result<Receipt, PlatformError> {
    let receipt = lookup(purpose).await?;
    // Jobs submitted before the calendar cutover used the schedule receipt key.
    if purpose == "calendar" && receipt.status == ReceiptStatus::NotFound {
        return lookup("schedule").await;
    }
    Ok(receipt)
}

impl Platform {
    pub async fn recall_vectors(
        &self,
        job: &Job,
        input: &[String],
    ) -> Result<Receipt, PlatformError> {
        let request_id = Uuid::new_v5(&job.request_id, b"context-embedding");
        let purpose = if job.kind == "chat" {
            "recall_chat"
        } else {
            "recall_background"
        };
        self.send_model(
            self.client
                .post(self.url(&format!("roles/{}/model", job.scope.role_id)))
                .timeout(RECALL_TIMEOUT)
                .json(&json!({
                    "account_id":job.scope.account_id, "grant_revision":job.grant_revision,
                    "purpose":purpose, "request_id":request_id, "payload":{"input":input},
                })),
            request_id,
            false,
        )
        .await
    }

    pub fn new(
        origin: &str,
        authority_key: String,
        notice_key: String,
        previous_notice_key: Option<String>,
    ) -> Result<Self, &'static str> {
        let origin = reqwest::Url::parse(origin).map_err(|_| "最小云地址无效")?;
        let loopback = origin
            .host_str()
            .and_then(|host| {
                host.trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .ok()
            })
            .is_some_and(|address| address.is_loopback());
        if !(origin.scheme() == "https" || origin.scheme() == "http" && loopback)
            || origin.host_str().is_none()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
            || !origin.username().is_empty()
            || origin.password().is_some()
        {
            return Err("最小云地址须为独立来源");
        }
        let valid_key = |key: &str| {
            (40..=256).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_graphic())
        };
        let notice_keys: Arc<[String]> = std::iter::once(notice_key)
            .chain(previous_notice_key)
            .collect();
        if !valid_key(&authority_key)
            || notice_keys
                .iter()
                .any(|key| !valid_key(key) || key == &authority_key)
        {
            return Err("玩法与通知方向须使用不同的有效密钥");
        }
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(CONTROL_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .map_err(|_| "最小云客户端初始化失败")?;
        Ok(Self {
            client,
            origin,
            authority_key,
            notice_keys,
            metrics: Default::default(),
            read_identities: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    fn url(&self, path: &str) -> reqwest::Url {
        let mut url = self.origin.clone();
        url.set_path(&format!("/internal/game/v1/{path}"));
        url
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, PlatformError> {
        let response = self.execute(request).await?;
        if !response.status().is_success() {
            return Err(PlatformError {
                status: Some(response.status()),
                unsent: false,
            });
        }
        let envelope: Envelope<T> = response
            .json()
            .await
            .map_err(|_| PlatformError::model_delivery_unknown())?;
        Ok(envelope.data)
    }

    async fn execute(&self, request: RequestBuilder) -> Result<reqwest::Response, PlatformError> {
        let request = request
            .header("X-T2-Game-Service", &self.authority_key)
            .build()
            .map_err(|_| PlatformError {
                status: None,
                unsent: true,
            })?;
        let body_bytes = request
            .body()
            .and_then(|body| body.as_bytes())
            .map_or(0, <[u8]>::len);
        let result = self
            .client
            .execute(request)
            .await
            .map_err(|error| PlatformError {
                status: error.status(),
                unsent: error.is_connect() || error.is_builder(),
            })?;
        self.metrics.upstream_bytes(body_bytes);
        Ok(result)
    }

    async fn send_model(
        &self,
        request: RequestBuilder,
        request_id: Uuid,
        lookup: bool,
    ) -> Result<Receipt, PlatformError> {
        let start = Instant::now();
        let result = async {
            let response = self.execute(request).await.map_err(|error| {
                if lookup {
                    PlatformError::model_delivery_unknown()
                } else {
                    error
                }
            })?;
            let status = response.status();
            if lookup && status == StatusCode::NOT_FOUND {
                let body: Envelope<Value> = response
                    .json()
                    .await
                    .map_err(|_| PlatformError::model_delivery_unknown())?;
                if t2_rules::model_receipt::is_missing_receipt(body.code, &body.data) {
                    return Ok(Receipt {
                        request_id,
                        status: ReceiptStatus::NotFound,
                        result: None,
                        failure_reason: None,
                    });
                }
                return Err(PlatformError::model_delivery_unknown());
            }
            if status != StatusCode::OK {
                if lookup
                    || status.is_success()
                    || status.is_server_error()
                    || status.is_redirection()
                    || matches!(status, StatusCode::REQUEST_TIMEOUT | StatusCode::NOT_FOUND)
                {
                    return Err(PlatformError::model_delivery_unknown());
                }
                return Err(PlatformError {
                    status: Some(status),
                    unsent: false,
                });
            }
            let envelope = response
                .json()
                .await
                .map_err(|_| PlatformError::model_delivery_unknown())?;
            parse_model_receipt(envelope, request_id)
        }
        .await;
        if !lookup {
            let usage = result
                .as_ref()
                .ok()
                .and_then(|receipt| receipt.result.as_ref()?.get("usage"));
            self.metrics.model(start.elapsed(), usage);
        }
        result
    }

    pub async fn identity(&self, token: &str) -> Result<Identity, PlatformError> {
        self.send(
            self.client
                .get(self.url("session"))
                .header("Authorization", token),
        )
        .await
    }

    pub async fn read_identity(&self, token: &str) -> Result<Identity, PlatformError> {
        let key: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        if let Some(user) = self.read_identities.lock().ok().and_then(|cache| {
            cache
                .get(&key)
                .filter(|entry| entry.valid_until > Instant::now())
                .map(|entry| entry.user.clone())
        }) {
            return Ok(user);
        }

        let user = self.identity(token).await?;
        // The platform verifies the signature. The decoded expiry only shortens the cache lifetime.
        if let Some(lifetime) = verified_token_lifetime(token, jiff::Timestamp::now().as_second()) {
            if let Ok(mut cache) = self.read_identities.lock() {
                let now = Instant::now();
                if cache.len() >= 4_096 {
                    cache.retain(|_, entry| entry.valid_until > now);
                }
                if cache.len() < 4_096 {
                    cache.insert(
                        key,
                        CachedIdentity {
                            user: user.clone(),
                            valid_until: now + lifetime,
                        },
                    );
                }
            }
        }
        Ok(user)
    }

    pub async fn grant(
        &self,
        token: &str,
        role_id: Uuid,
        revision: i32,
        enabled: bool,
        background: bool,
    ) -> Result<(), PlatformError> {
        let _: Value = self.send(
            self.client.put(self.url(&format!("roles/{role_id}/grant")))
                .header("Authorization", token)
                .json(&json!({ "revision": revision, "enabled": enabled, "background": background })),
        ).await?;
        Ok(())
    }

    pub async fn purge_role(
        &self,
        account: &str,
        role: Uuid,
        avatar_requests: &[Uuid],
        model_requests: &[Uuid],
        retained_sticker_asset_ids: &[Uuid],
    ) -> Result<bool, PlatformError> {
        let data: Value = self.send(
            self.client.put(self.url(&format!("roles/{role}/permanent-deletion")))
                .timeout(Duration::from_secs(20))
                .json(&json!({"account_id":account,"avatar_requests":avatar_requests,"model_requests":model_requests,"retained_sticker_asset_ids":retained_sticker_asset_ids})),
        ).await?;
        Ok(data["deleted"] == true)
    }

    pub(crate) async fn private_media(
        &self,
        method: Method,
        token: Option<&str>,
        role: Option<Uuid>,
        path: &str,
        params: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, PlatformError> {
        let path = role.map_or_else(|| path.to_owned(), |role| format!("roles/{role}/{path}"));
        let mut request = self.client.request(method, self.url(&path)).query(params);
        if let Some(token) = token {
            request = request.header("Authorization", token);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        self.send(request).await
    }

    pub async fn attachment(
        &self,
        method: Method,
        token: &str,
        role: Uuid,
        asset: Uuid,
        revision: i32,
        body: Option<&Value>,
    ) -> Result<Value, PlatformError> {
        let mut call = self
            .client
            .request(
                method,
                self.url(&format!("roles/{role}/attachments/{asset}")),
            )
            .header("Authorization", token)
            .query(&[("revision", revision)])
            .timeout(Duration::from_secs(14));
        if let Some(body) = body {
            call = call.json(body);
        }
        self.send(call).await
    }

    pub async fn save_avatar_crops(
        &self,
        token: &str,
        role: Uuid,
        asset: Uuid,
        grant: i32,
        body: &Value,
    ) -> Result<Value, PlatformError> {
        self.send(
            self.client
                .put(self.url(&format!("roles/{role}/avatar-crops/{asset}")))
                .header("Authorization", token)
                .query(&[("revision", grant)])
                .json(body)
                .timeout(Duration::from_secs(27)),
        )
        .await
    }

    pub async fn avatar_receipts(
        &self,
        token: &str,
        items: &[Value],
    ) -> Result<Vec<Value>, PlatformError> {
        self.send(
            self.client
                .post(self.url("avatar-receipts"))
                .header("Authorization", token)
                .json(items)
                .timeout(Duration::from_secs(5)),
        )
        .await
    }

    pub async fn shared_avatar(
        &self,
        method: Method,
        token: &str,
        scope: (&str, Uuid, Uuid),
        revision: i32,
        variant: Option<&str>,
        body: Option<&Value>,
    ) -> Result<Value, PlatformError> {
        let (_, role, asset) = scope;
        let mut call = self
            .client
            .request(method, self.url(&format!("roles/{role}/avatars/{asset}")))
            .header("Authorization", token)
            .query(&[("revision", revision)])
            .timeout(Duration::from_secs(36));
        if let Some(variant) = variant {
            call = call.query(&[("variant", variant)]);
        }
        if let Some(body) = body {
            call = call.json(body);
        }
        self.send(call).await
    }

    pub async fn model(&self, job: &Job, payload: &Value) -> Result<Receipt, PlatformError> {
        self.send_model(
            self.client
                .post(self.url(&format!("roles/{}/model", job.scope.role_id)))
                .timeout(MODEL_TIMEOUT)
                .json(&json!({
                    "account_id": job.scope.account_id, "grant_revision": job.grant_revision,
                    "purpose": model_purpose(job), "request_id": job.request_id, "payload": payload
                })),
            job.request_id,
            false,
        )
        .await
    }
}

impl Platform {
    pub async fn player_timezones(
        &self,
        accounts: &[String],
    ) -> Result<HashMap<String, PlayerClock>, PlatformError> {
        self.send(
            self.client
                .post(self.url("player-timezones"))
                .timeout(Duration::from_secs(5))
                .json(&json!({"account_ids": accounts})),
        )
        .await
    }

    pub async fn contact_timezone(&self, job: &Job) -> Result<PlayerClock, PlatformError> {
        self.send(
            self.client
                .get(self.url(&format!("roles/{}/contact-clock", job.scope.role_id)))
                .timeout(Duration::from_secs(5))
                .query(&[
                    ("account_id", job.scope.account_id.clone()),
                    ("grant_revision", job.grant_revision.to_string()),
                    ("request_id", job.request_id.to_string()),
                ]),
        )
        .await
    }

    pub async fn receipt(&self, job: &Job) -> Result<Receipt, PlatformError> {
        lookup_model_receipt(model_purpose(job), |purpose| {
            self.send_model(
                self.client
                    .get(self.url(&format!("roles/{}/model", job.scope.role_id)))
                    .timeout(RECEIPT_TIMEOUT)
                    .query(&[
                        ("account_id", job.scope.account_id.clone()),
                        ("grant_revision", job.grant_revision.to_string()),
                        ("purpose", purpose.to_owned()),
                        ("request_id", job.request_id.to_string()),
                    ]),
                job.request_id,
                true,
            )
        })
        .await
    }
}

#[derive(Deserialize)]
pub struct PushReceipt {
    pub status: String,
    pub targets: usize,
}

impl Platform {
    pub async fn notify(
        &self,
        job: &Job,
        cursor: i64,
        expires_at: i64,
        label: &str,
        preview: &str,
    ) -> Result<PushReceipt, PlatformError> {
        self.send(
            self.client
                .post(self.url(&format!("roles/{}/notify", job.scope.role_id)))
                .json(&json!({
                    "account_id": job.scope.account_id, "grant_revision": job.grant_revision,
                    "request_id":job.request_id, "message_cursor":cursor, "expires_at":expires_at,
                    "label":label, "preview":preview
                })),
        )
        .await
    }

    pub(crate) fn clear_account_cache(&self, owner: &str) -> Result<(), crate::api::ApiError> {
        self.read_identities
            .lock()
            .map_err(|_| {
                crate::api::ApiError(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "identity_cache_unavailable",
                )
            })?
            .retain(|_, entry| entry.user.account_id != owner);
        Ok(())
    }

    pub(crate) fn accepts_notice_key(&self, candidate: &str) -> bool {
        use subtle::ConstantTimeEq;
        let matches = self
            .notice_keys
            .iter()
            .fold(subtle::Choice::from(0), |matches, key| {
                matches | key.as_bytes().ct_eq(candidate.as_bytes())
            });
        bool::from(matches)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(kind: &str, payload: Value) -> Job {
        Job {
            job_id: Uuid::new_v4(),
            scope: crate::store::JobScope {
                account_id: "fixture".into(),
                role_id: Uuid::new_v4(),
            },
            kind: kind.into(),
            request_id: Uuid::new_v4(),
            turn_request_id: None,
            payload,
            grant_revision: 7,
            lease_id: Uuid::new_v4(),
            lease_count: 1,
            created_at: jiff::Timestamp::now(),
            queued_ms: 0,
            model_dispatched: true,
            reconciling: true,
        }
    }

    #[test]
    fn model_purpose_distinguishes_monthly_schedules_and_chat_attachments() {
        for (kind, payload, purpose) in [
            ("schedule", json!({"month":"2026-11"}), "calendar"),
            ("schedule", json!({}), "schedule"),
            ("chat", json!({"attachment_id":"asset"}), "vision"),
            ("chat", json!({"review_attachment_id":"asset"}), "vision"),
            ("chat", json!({}), "chat"),
            ("diary", json!({}), "diary"),
        ] {
            assert_eq!(model_purpose(&job(kind, payload)), purpose);
        }
    }

    #[tokio::test]
    async fn monthly_receipt_checks_legacy_schedule_once_after_confirmed_not_found() {
        for (purpose, initial, expected_purposes, expected_result) in [
            (
                "calendar",
                Ok(ReceiptStatus::NotFound),
                &["calendar", "schedule"][..],
                Some(ReceiptStatus::Succeeded),
            ),
            (
                "calendar",
                Ok(ReceiptStatus::Succeeded),
                &["calendar"][..],
                Some(ReceiptStatus::Succeeded),
            ),
            (
                "calendar",
                Err(PlatformError::model_delivery_unknown()),
                &["calendar"][..],
                None,
            ),
            (
                "schedule",
                Ok(ReceiptStatus::NotFound),
                &["schedule"][..],
                Some(ReceiptStatus::NotFound),
            ),
        ] {
            let request_id = Uuid::new_v4();
            let mut replies = [initial, Ok(ReceiptStatus::Succeeded)].into_iter();
            let mut lookups = Vec::new();
            let receipt = lookup_model_receipt(purpose, |queried| {
                lookups.push(queried.to_owned());
                let next = replies.next().expect("unexpected receipt lookup");
                std::future::ready(next.map(|status| Receipt {
                    request_id,
                    status,
                    result: None,
                    failure_reason: None,
                }))
            })
            .await;
            assert_eq!(lookups, expected_purposes);
            assert_eq!(receipt.ok().map(|receipt| receipt.status), expected_result);
        }
    }

    #[test]
    fn model_receipts_validate_status_identity_and_result() {
        let id = Uuid::new_v4();
        let parse = |data, code| {
            let envelope = serde_json::from_value(json!({"code":code,"data":data}))
                .map_err(|_| PlatformError::model_delivery_unknown())?;
            parse_model_receipt(envelope, id)
        };
        for (status, expected) in [
            ("started", ReceiptStatus::Pending),
            ("pending", ReceiptStatus::Pending),
            ("failed", ReceiptStatus::Failed),
            ("uncertain", ReceiptStatus::Uncertain),
        ] {
            assert_eq!(
                parse(json!({"status":status,"request_id":id}), 200)
                    .unwrap()
                    .status,
                expected
            );
        }
        for (data, code) in [
            (json!({"status":"uncertain","request_id":Uuid::nil()}), 200),
            (json!({"status":"uncertain","request_id":id}), 500),
            (json!({"status":"succeeded","request_id":id}), 200),
            (json!({"status":"unrecognized","request_id":id}), 200),
        ] {
            assert!(matches!(
                parse(data, code),
                Err(PlatformError {
                    status: None,
                    unsent: false
                })
            ));
        }
        let data = json!({"status":"succeeded","request_id":id,"result":{"choices":[]}});
        assert_eq!(parse(data, 200).unwrap().status, ReceiptStatus::Succeeded);
    }

    #[test]
    fn secure_service_transport_and_directional_rotation() {
        let authority = "authority".repeat(5);
        let notice = "notice".repeat(8);
        let previous = "previous-notice".repeat(3);
        let create = |origin| {
            Platform::new(
                origin,
                authority.clone(),
                notice.clone(),
                Some(previous.clone()),
            )
        };
        assert!(create("http://10.2.0.8:9882").is_err());
        assert!(create("http://console.internal").is_err());
        assert!(create("http://127.0.0.1:9882").is_ok());
        let platform = create("https://console.invalid").unwrap();
        assert!(platform.accepts_notice_key(&notice));
        assert!(platform.accepts_notice_key(&previous));
        assert!(!platform.accepts_notice_key(&authority));
        assert!(Platform::new(
            "https://console.invalid",
            authority.clone(),
            authority,
            None
        )
        .is_err());
    }

    #[test]
    fn verified_token_cache_never_outlives_expiry() {
        let claims = URL_SAFE_NO_PAD.encode(br#"{"exp":100}"#);
        let token = format!("Bearer signed.{claims}.signature");
        assert_eq!(
            verified_token_lifetime(&token, 20),
            Some(Duration::from_secs(30))
        );
        assert_eq!(
            verified_token_lifetime(&token, 90),
            Some(Duration::from_secs(9))
        );
        assert_eq!(verified_token_lifetime(&token, 100), None);
        assert_eq!(verified_token_lifetime("Bearer opaque", 20), None);
    }
}

#[cfg(test)]
mod shared_rules_matrix {
    use super::*;

    #[test]
    fn shared_rules_receipt_envelope() {
        let id = Uuid::from_u128(150);
        let mut results = Vec::new();
        for code in [200, 201, 404] {
            for status in ["pending", "started", "succeeded", "failed", "uncertain", "not_found"] {
                for result in [json!(null), json!([1]), json!({"value":1})] {
                    for same in [false, true] {
                        // The trusted service compares UUID values even when their wire spelling differs.
                        let request = if same { id.simple().to_string() } else { Uuid::nil().to_string() };
                        let parsed = serde_json::from_value(json!({
                            "code":code,"data":{"request_id":request,"status":status,"result":result}
                        })).ok().and_then(|envelope| parse_model_receipt(envelope, id).ok());
                        let expected = same && code == 200 && match status {
                            "succeeded" => result.is_object(),
                            "not_found" => false,
                            _ => true,
                        };
                        assert_eq!(parsed.is_some(), expected);
                        results.push(parsed.map(|receipt| format!("{:?}", receipt.status)));
                    }
                }
            }
        }
        println!("SHARED_RULES server-receipt: {}", json!(results));
    }
}
