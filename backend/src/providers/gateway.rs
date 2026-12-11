//! Hosted and user-supplied model calls. No automatic replay after dispatch.
use std::time::Duration;

use reqwest::{
    header::{HeaderValue, ACCEPT_ENCODING, AUTHORIZATION, CONTENT_TYPE},
    Method,
};
use serde::Serialize;
use serde_json::{json, Value};
use thiserror::Error;
use url::Url;

use crate::domain::billing::Credits;

use super::{network, official_services::{self, Service}};

const BODY_LIMIT: usize = 16 * 1024 * 1024;
const OFFICIAL_REQUESTS_PATH: &str = "/api/model-gateway/requests";
const CONTROL_TIMEOUT: Duration = Duration::from_secs(25);
const OFFICIAL_COMPLETION_TIMEOUT: Duration = Duration::from_secs(165);
const COMPLETION_TIMEOUT: Duration = Duration::from_secs(90);
const IMAGE_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("invalid provider endpoint")]
    InvalidEndpoint,
    #[error("unsafe provider address")]
    UnsafeAddress,
    #[error("provider DNS unavailable")]
    Dns,
    #[error("provider connection failed before sending")]
    Connect,
    #[error("provider client unavailable")]
    Client,
    #[error("official service directory unavailable")]
    OfficialServices,
    #[error("invalid provider request")]
    InvalidRequest,
    #[error("provider request exceeded its byte limit")]
    RequestTooLarge,
    #[error("provider delivery state unknown")]
    DeliveryUnknown,
    #[error("provider redirects are blocked")]
    Redirect,
    #[error("provider returned HTTP {0}")]
    Http(u16),
    #[error("provider response exceeded its byte limit")]
    ResponseTooLarge,
    #[error("invalid provider response")]
    InvalidResponse,
}

impl ProviderError {
    pub fn rejects_official_request(&self) -> bool {
        matches!(self, Self::Http(400 | 403 | 404 | 413 | 422 | 429))
    }

    pub fn transient_before_send(&self) -> bool {
        matches!(self, Self::Dns | Self::Connect)
    }

    pub fn definitely_not_sent(&self) -> bool {
        matches!(
            self,
            Self::InvalidEndpoint
                | Self::UnsafeAddress
                | Self::Dns
                | Self::Connect
                | Self::Client
                | Self::OfficialServices
                | Self::InvalidRequest
                | Self::RequestTooLarge
        )
    }
}

pub struct ProbeOutcome {
    pub status: u16,
    pub body: Option<Value>,
}

pub struct ByokClient {
    base: Url,
}

impl ByokClient {
    pub async fn generate_image(
        &self,
        api_key: &str,
        body: &Value,
        before_send: impl FnOnce() -> Result<(), ProviderError>,
    ) -> Result<Value, ProviderError> {
        let mut result = self.request_image(api_key, body, before_send).await?;
        let Some(image) = result["data"]
            .as_array_mut()
            .filter(|rows| rows.len() == 1)
            .and_then(|rows| rows[0].as_object_mut())
        else {
            return Err(ProviderError::InvalidResponse);
        };
        if let Some(address) = image
            .get("url")
            .and_then(Value::as_str)
            .filter(|_| !image.contains_key("b64_json"))
        {
            let url = Url::parse(address).map_err(|_| ProviderError::InvalidResponse)?;
            let mut target = url.clone();
            target.set_query(None);
            network::endpoint(target.as_str()).map_err(|_| ProviderError::InvalidResponse)?;
            let response = read_response(
                network::client(&url, CONTROL_TIMEOUT)
                    .await?
                    .get(url)
                    .header(ACCEPT_ENCODING, "identity"),
            )
            .await?;
            if response.status != 200
                || response.body.is_empty()
                || response.body.len() > crate::MAX_IMAGE_BYTES
            {
                return Err(ProviderError::InvalidResponse);
            }
            use base64::{engine::general_purpose::STANDARD, Engine};
            image.remove("url");
            image.insert("b64_json".to_owned(), json!(STANDARD.encode(response.body)));
        }
        Ok(result)
    }

    async fn request_image(
        &self,
        api_key: &str,
        body: &Value,
        before_send: impl FnOnce() -> Result<(), ProviderError>,
    ) -> Result<Value, ProviderError> {
        if let Some(references) = body.get("references") {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let parts = references
                .as_array()
                .filter(|parts| (1..=3).contains(&parts.len()))
                .ok_or(ProviderError::InvalidRequest)?;
            let mut form = reqwest::multipart::Form::new().text("n", "1");
            for key in ["model", "prompt"] {
                form = form.text(
                    key,
                    body[key]
                        .as_str()
                        .ok_or(ProviderError::InvalidRequest)?
                        .to_owned(),
                );
            }
            for (index, part) in parts.iter().enumerate() {
                let encoded = part
                    .as_str()
                    .filter(|value| value.len() <= 768 * 1024)
                    .ok_or(ProviderError::InvalidRequest)?;
                let bytes = STANDARD
                    .decode(encoded)
                    .map_err(|_| ProviderError::InvalidRequest)?;
                let part = reqwest::multipart::Part::bytes(bytes)
                    .file_name(format!("reference-{index}.jpg"))
                    .mime_str("image/jpeg")
                    .map_err(|_| ProviderError::InvalidRequest)?;
                form = form.part("image[]", part);
            }
            let url = model_endpoint(&self.base, "images/edits")?;
            let response = network::client(&url, IMAGE_TIMEOUT)
                .await?
                .post(url)
                .header(AUTHORIZATION, bearer(api_key)?)
                .header(ACCEPT_ENCODING, "identity")
                .multipart(form);
            before_send()?;
            return success(read_response(response).await?);
        }
        let url = model_endpoint(&self.base, "images/generations")?;
        let body = serialize_request_body(body)?;
        let client = network::client(&url, IMAGE_TIMEOUT).await?;
        let credential = bearer(api_key)?;
        before_send()?;
        success(
            transmit(
                client,
                &url,
                Method::POST,
                credential,
                true,
                Some(body),
                None,
            )
            .await?,
        )
    }

    pub fn new(base_url: &str) -> Result<Self, ProviderError> {
        Ok(Self {
            base: network::endpoint(base_url)?,
        })
    }

    pub async fn complete_openai(
        &self,
        api_key: &str,
        body: &Value,
    ) -> Result<Value, ProviderError> {
        self.complete(api_key, body, "chat/completions", true).await
    }

    pub async fn complete_anthropic(
        &self,
        api_key: &str,
        body: &Value,
    ) -> Result<Value, ProviderError> {
        self.complete(api_key, body, "messages", false).await
    }

    async fn complete(
        &self,
        api_key: &str,
        body: &Value,
        operation: &str,
        use_bearer: bool,
    ) -> Result<Value, ProviderError> {
        validate_completion(body)?;
        let url = model_endpoint(&self.base, operation)?;
        let credential = if use_bearer {
            bearer(api_key)?
        } else {
            secret_header(api_key)?
        };
        success(
            request(&url, Method::POST, credential, use_bearer, Some(body), None, COMPLETION_TIMEOUT)
                .await?,
        )
    }

    pub async fn list_models(&self, api_key: &str, protocol: &str) -> Result<Value, ProviderError> {
        let url = model_endpoint(&self.base, "models")?;
        if protocol == "anthropic" {
            let first = request(
                &url,
                Method::GET,
                secret_header(api_key)?,
                false,
                None,
                None,
                CONTROL_TIMEOUT,
            )
            .await?;
            if !matches!(first.status, 401 | 403) {
                return success(first);
            }
        }
        success(
            request(
                &url,
                Method::GET,
                bearer(api_key)?,
                true,
                None,
                None,
                CONTROL_TIMEOUT,
            )
            .await?,
        )
    }

    pub async fn probe(
        &self,
        api_key: &str,
        protocol: &str,
        operation: &str,
        body: &Value,
    ) -> Result<ProbeOutcome, ProviderError> {
        if !matches!(
            operation,
            "chat/completions" | "messages" | "embeddings" | "rerank" | "images/generations"
        ) || !body.is_object()
        {
            return Err(ProviderError::InvalidRequest);
        }
        let url = model_endpoint(&self.base, operation)?;
        let use_bearer = protocol != "anthropic";
        let credential = if use_bearer {
            bearer(api_key)?
        } else {
            secret_header(api_key)?
        };
        let bytes = serde_json::to_vec(body).map_err(|_| ProviderError::InvalidRequest)?;
        if bytes.len() > BODY_LIMIT {
            return Err(ProviderError::RequestTooLarge);
        }
        let timeout = match operation {
            "images/generations" => IMAGE_TIMEOUT,
            "chat/completions" | "messages" => COMPLETION_TIMEOUT,
            _ => CONTROL_TIMEOUT,
        };
        let client = network::client(&url, timeout).await?;
        let response = {
            let mut builder = client
                .request(Method::POST, url)
                .header(ACCEPT_ENCODING, "identity")
                .header(CONTENT_TYPE, "application/json");
            if use_bearer {
                builder = builder.header(AUTHORIZATION, credential);
            } else {
                builder = builder
                    .header("x-api-key", credential)
                    .header("anthropic-version", "2023-06-01");
            }
            let mut resp = builder
                .body(bytes)
                .send()
                .await
                .map_err(|_| ProviderError::DeliveryUnknown)?;
            let status = resp.status();
            if status.is_redirection() {
                return Err(ProviderError::Redirect);
            }
            if resp
                .content_length()
                .is_some_and(|size| size > BODY_LIMIT as u64)
            {
                return Err(ProviderError::ResponseTooLarge);
            }
            let limit = if status.is_success() {
                BODY_LIMIT
            } else {
                64 * 1024
            };
            let mut raw = Vec::new();
            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|_| ProviderError::DeliveryUnknown)?
            {
                if raw.len() + chunk.len() > limit {
                    if status.is_success() {
                        return Err(ProviderError::ResponseTooLarge);
                    }
                    break;
                }
                raw.extend_from_slice(&chunk);
            }
            Response {
                status: status.as_u16(),
                body: raw,
            }
        };
        let parsed = parse_json(&response.body).ok().filter(|v| v.is_object());
        Ok(ProbeOutcome {
            status: response.status,
            body: parsed,
        })
    }
}

pub struct OfficialGateway {
    submit: Url,
    lookup_root: Url,
    scope: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct OfficialFailureDetail {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
}

impl OfficialFailureDetail {
    /// Projects structured receipt fields only. Provider messages and bodies have no place here.
    pub fn from_receipt(value: &Value) -> Option<Self> {
        let stage = value["stage"].as_str().filter(|stage| {
            matches!(
                *stage,
                "entitlement_sync_pending"
                    | "provider_model_not_found"
                    | "provider_no_channel"
                    | "provider_quota"
                    | "provider_auth_failed"
                    | "provider_rate_limited"
                    | "provider_content_blocked"
                    | "provider_bad_request"
                    | "provider_server_error"
                    | "provider_error"
                    | "result_returned"
                    | "result_unconfirmed"
                    | "request_failed"
            )
        });
        let provider_error_code = value["provider_error_code"].as_str().filter(|code| {
            matches!(
                *code,
                "model_not_found"
                    | "no_channel"
                    | "no_available_channel"
                    | "insufficient_quota"
                    | "quota_exceeded"
                    | "invalid_api_key"
                    | "authentication_error"
                    | "permission_denied"
                    | "rate_limit_exceeded"
                    | "rate_limit_error"
                    | "content_policy_violation"
                    | "content_filter"
                    | "server_error"
                    | "service_unavailable"
                    | "overloaded_error"
            )
        });
        let http_status = value["http_status"]
            .as_u64()
            .filter(|status| (100..=599).contains(status))
            .map(|status| status as u16);
        let model_name = value["model_name"].as_str().filter(|name| {
            name.len() <= 160
                && name
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                && name.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/' | b':')
                })
                && !name.contains(":/")
                && !name.contains("//")
                && !name.contains("..")
        });
        if stage.is_none()
            && http_status.is_none()
            && provider_error_code.is_none()
            && model_name.is_none()
        {
            return None;
        }
        Some(Self {
            stage: stage.map(str::to_owned),
            http_status,
            provider_error_code: provider_error_code.map(str::to_owned),
            model_name: model_name.map(str::to_owned),
        })
    }
}

/// Candidate gateway wire contract. POST sends request_id, purpose, payload and
/// Idempotency-Key; GET reads request status by id. Only lookup is a recovery action.
pub enum OfficialOutcome {
    Pending,
    BudgetPaused,
    Succeeded(Value),
    Failed(Option<OfficialFailureDetail>),
    NotFound,
    Uncertain,
}

impl OfficialGateway {
    pub fn for_backend(backend_origin: &str) -> Result<Self, ProviderError> {
        let mut gateway = Self::new(
            backend_origin,
            OFFICIAL_REQUESTS_PATH,
            OFFICIAL_REQUESTS_PATH,
        )?;
        if official_services::configured() {
            gateway.scope = Some(backend_origin.to_string());
        }
        Ok(gateway)
    }

    pub fn new(
        backend_origin: &str,
        submit_path: &str,
        lookup_prefix: &str,
    ) -> Result<Self, ProviderError> {
        let origin = network::endpoint(backend_origin)?;
        if origin.path() != "/" {
            return Err(ProviderError::InvalidEndpoint);
        }
        Ok(Self {
            submit: fixed_route(&origin, submit_path)?,
            lookup_root: fixed_route(&origin, lookup_prefix)?,
            scope: None,
        })
    }

    async fn send(
        &self, url: &Url, method: Method, credential: HeaderValue, body: Option<&Value>,
        idempotency_key: Option<&str>, timeout: Duration,
    ) -> Result<Response, ProviderError> {
        let Some(scope) = &self.scope else {
            return request(url, method, credential, true, body, idempotency_key, timeout).await;
        };
        let service = if url.path().starts_with(OFFICIAL_REQUESTS_PATH) {
            Service::Gateway
        } else {
            Service::Account
        };
        let mut destination = Url::parse(&official_services::origin(scope, service).await?)
            .map_err(|_| ProviderError::InvalidEndpoint)?;
        destination.set_path(url.path());
        destination.set_query(url.query());
        let body = body.map(serialize_request_body).transpose()?;
        let client = official_services::client_builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(timeout)
            .build().map_err(|_| ProviderError::Client)?;
        transmit(client, &destination, method, credential, true, body, idempotency_key).await
    }

    pub async fn submit(
        &self,
        access_token: &str,
        request_id: &str,
        purpose: &str,
        payload: &Value,
    ) -> Result<OfficialOutcome, ProviderError> {
        call_identifier(request_id)?;
        call_identifier(purpose)?;
        let body = json!({"request_id":request_id,"purpose":purpose,"payload":payload});
        let response = self
            .send(
                &self.submit,
                Method::POST,
                bearer(access_token)?,
                Some(&body),
                Some(request_id),
                if purpose == "image" {
                    CONTROL_TIMEOUT
                } else {
                    OFFICIAL_COMPLETION_TIMEOUT
                },
            )
            .await
            .map_err(|error| match error {
                ProviderError::ResponseTooLarge | ProviderError::Redirect => {
                    ProviderError::DeliveryUnknown
                }
                error => error,
            })?;
        official_outcome(response, request_id, false)
    }

    pub async fn lookup(
        &self,
        access_token: &str,
        request_id: &str,
    ) -> Result<OfficialOutcome, ProviderError> {
        let response = self.read_receipt(access_token, request_id, None).await?;
        official_outcome(response, request_id, true)
    }

    pub async fn workshop_failure(
        &self,
        access_token: &str,
        request_id: &str,
    ) -> Result<Value, ProviderError> {
        let response = self
            .read_receipt(access_token, request_id, Some("view=workshop_failure"))
            .await?;
        parse_workshop_failure(response, request_id)
    }

    async fn read_receipt(
        &self,
        access_token: &str,
        request_id: &str,
        query: Option<&str>,
    ) -> Result<Response, ProviderError> {
        call_identifier(request_id)?;
        let mut url = self.lookup_root.clone();
        url.path_segments_mut()
            .map_err(|_| ProviderError::InvalidEndpoint)?
            .pop_if_empty()
            .push(request_id);
        url.set_query(query);
        self.send(&url, Method::GET, bearer(access_token)?, None, None, CONTROL_TIMEOUT)
            .await
    }

    pub async fn account_usage(
        &self,
        access_token: &str,
    ) -> Result<crate::domain::billing::AccountUsage, ProviderError> {
        let data = self
            .account_data("/api/personal-usage", access_token)
            .await?;
        serde_json::from_value(data).map_err(|_| ProviderError::InvalidResponse)
    }

    pub async fn access_me(&self, access_token: &str) -> crate::DomainResult<Value> {
        self.account_data("/api/access/me", access_token)
            .await
            .map_err(|error| crate::T2Error::Internal(error.to_string()))
    }

    async fn account_data(&self, path: &str, access_token: &str) -> Result<Value, ProviderError> {
        let mut url = self.submit.clone();
        url.set_path(path);
        let mut body = success(
            self.send(
                &url,
                Method::GET,
                bearer(access_token)?,
                None,
                None,
                CONTROL_TIMEOUT,
            )
            .await?,
        )?;
        if body["code"].as_i64() != Some(200) {
            return Err(ProviderError::InvalidResponse);
        }
        Ok(body["data"].take())
    }
}

fn call_identifier(value: &str) -> Result<(), ProviderError> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(ProviderError::InvalidRequest);
    }
    Ok(())
}

fn fixed_route(origin: &Url, path: &str) -> Result<Url, ProviderError> {
    if !path.starts_with('/')
        || path.starts_with("//")
        || path
            .trim_matches('/')
            .split('/')
            .any(|s| call_identifier(s).is_err())
    {
        return Err(ProviderError::InvalidEndpoint);
    }
    let mut url = origin.clone();
    url.set_path(path);
    Ok(url)
}

fn validate_completion(body: &Value) -> Result<(), ProviderError> {
    if !body.is_object()
        || !body["model"]
            .as_str()
            .is_some_and(|model| !model.trim().is_empty())
        || body.get("stream").is_some_and(|value| value != false)
    {
        return Err(ProviderError::InvalidRequest);
    }
    Ok(())
}

fn model_endpoint(base: &Url, operation: &str) -> Result<Url, ProviderError> {
    let suffix = format!("/{operation}");
    if base.path().trim_end_matches('/').ends_with(&suffix) {
        let mut url = base.clone();
        url.set_path(base.path().trim_end_matches('/'));
        return Ok(url);
    }
    let mut url = base.clone();
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| ProviderError::InvalidEndpoint)?;
        path.pop_if_empty();
        if base.path().trim_matches('/').is_empty() {
            path.push("v1");
        }
        path.extend(operation.split('/'));
    }
    Ok(url)
}

fn secret_header(value: &str) -> Result<HeaderValue, ProviderError> {
    if !super::api_key_is_valid(value) {
        return Err(ProviderError::InvalidRequest);
    }
    let mut header = HeaderValue::from_str(value).map_err(|_| ProviderError::InvalidRequest)?;
    header.set_sensitive(true);
    Ok(header)
}

fn bearer(value: &str) -> Result<HeaderValue, ProviderError> {
    secret_header(value)?;
    let mut header = HeaderValue::from_str(&format!("Bearer {value}"))
        .map_err(|_| ProviderError::InvalidRequest)?;
    header.set_sensitive(true);
    Ok(header)
}

struct Response {
    status: u16,
    body: Vec<u8>,
}

async fn request(
    url: &Url,
    method: Method,
    credential: HeaderValue,
    bearer_token: bool,
    body: Option<&Value>,
    idempotency_key: Option<&str>,
    timeout: Duration,
) -> Result<Response, ProviderError> {
    let body = body.map(serialize_request_body).transpose()?;
    // Resolve before constructing a request with its credential header.
    let client = network::client(url, timeout).await?;
    transmit(
        client,
        url,
        method,
        credential,
        bearer_token,
        body,
        idempotency_key,
    )
    .await
}

fn serialize_request_body(body: &Value) -> Result<Vec<u8>, ProviderError> {
    let body = serde_json::to_vec(body).map_err(|_| ProviderError::InvalidRequest)?;
    if body.len() > BODY_LIMIT {
        return Err(ProviderError::RequestTooLarge);
    }
    Ok(body)
}

async fn transmit(
    client: reqwest::Client,
    url: &Url,
    method: Method,
    credential: HeaderValue,
    bearer_token: bool,
    body: Option<Vec<u8>>,
    idempotency_key: Option<&str>,
) -> Result<Response, ProviderError> {
    let mut builder = client
        .request(method, url.clone())
        .header(ACCEPT_ENCODING, "identity");
    if bearer_token {
        builder = builder.header(AUTHORIZATION, credential);
    } else {
        builder = builder
            .header("x-api-key", credential)
            .header("anthropic-version", "2023-06-01");
    }
    if let Some(key) = idempotency_key {
        builder = builder.header("Idempotency-Key", key);
    }
    if let Some(body) = body {
        builder = builder.header(CONTENT_TYPE, "application/json").body(body);
    }
    read_response(builder).await
}

async fn read_response(builder: reqwest::RequestBuilder) -> Result<Response, ProviderError> {
    let mut response = builder.send().await.map_err(|error| {
        if error.is_connect() {
            ProviderError::Connect
        } else if error.is_builder() {
            ProviderError::InvalidRequest
        } else {
            ProviderError::DeliveryUnknown
        }
    })?;
    let receipt_not_found = response.status() == 404
        && response.url().path().starts_with(OFFICIAL_REQUESTS_PATH)
        && response.url().path() != OFFICIAL_REQUESTS_PATH;
    let status = response.status();
    if status.is_redirection() {
        return Err(ProviderError::Redirect);
    }
    if !status.is_success() && !receipt_not_found {
        return Ok(Response {
            status: status.as_u16(),
            body: Vec::new(),
        });
    }
    if response
        .content_length()
        .is_some_and(|size| size > BODY_LIMIT as u64)
    {
        return Err(ProviderError::ResponseTooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| ProviderError::DeliveryUnknown)?
    {
        if chunk.len() > BODY_LIMIT - body.len() {
            return Err(ProviderError::ResponseTooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Response {
        status: status.as_u16(),
        body,
    })
}

fn success(response: Response) -> Result<Value, ProviderError> {
    if !(200..=299).contains(&response.status) {
        return Err(ProviderError::Http(response.status));
    }
    let result = parse_json(&response.body)?;
    if !result.is_object() {
        return Err(ProviderError::InvalidResponse);
    }
    Ok(result)
}

fn parse_json(body: &[u8]) -> Result<Value, ProviderError> {
    let raw = serde_json::from_slice::<&serde_json::value::RawValue>(body)
        .map_err(|_| ProviderError::InvalidResponse)?;
    crate::contracts::unique_json::parse_unique(raw, 0).map_err(|_| ProviderError::InvalidResponse)
}

fn official_outcome(
    response: Response,
    request_id: &str,
    querying: bool,
) -> Result<OfficialOutcome, ProviderError> {
    if querying && response.status == 404 {
        let not_found = parse_json(&response.body).is_ok_and(|body| {
            let code = body["code"].as_u64().and_then(|code| u16::try_from(code).ok());
            t2_rules::model_receipt::is_missing_receipt(code, &body["data"])
        });
        return if not_found {
            Ok(OfficialOutcome::NotFound)
        } else {
            Err(ProviderError::DeliveryUnknown)
        };
    }
    parse_official_receipt(response, request_id).map_err(|error| match error {
        ProviderError::Http(408 | 500..=599) | ProviderError::InvalidResponse => {
            ProviderError::DeliveryUnknown
        }
        error => error,
    })
}

fn parse_official_receipt(
    response: Response,
    request_id: &str,
) -> Result<OfficialOutcome, ProviderError> {
    let envelope = success(response)?;
    if envelope["code"].as_i64() != Some(200) {
        return Err(ProviderError::InvalidResponse);
    }
    let result = &envelope["data"];
    if result["request_id"].as_str() != Some(request_id) {
        return Err(ProviderError::InvalidResponse);
    }
    use serde::Deserialize as _;
    use t2_rules::model_receipt::Status;

    let status = result["status"]
        .as_str()
        .and_then(|_| Status::deserialize(&result["status"]).ok())
        .ok_or(ProviderError::InvalidResponse)?;
    if !status.accepts_result(result.get("result")) {
        return Err(ProviderError::InvalidResponse);
    }
    match status {
        Status::Pending => Ok(OfficialOutcome::Pending),
        Status::Succeeded => Ok(OfficialOutcome::Succeeded(result["result"].clone())),
        Status::Failed if result["failure_reason"].as_str() == Some("budget_paused") => {
            Ok(OfficialOutcome::BudgetPaused)
        }
        Status::Failed => Ok(OfficialOutcome::Failed(
            OfficialFailureDetail::from_receipt(&result["failure"]),
        )),
        Status::Uncertain => Ok(OfficialOutcome::Uncertain),
        Status::NotFound => Err(ProviderError::InvalidResponse),
    }
}

fn parse_workshop_failure(response: Response, request_id: &str) -> Result<Value, ProviderError> {
    let body = success(response)?;
    let data = &body["data"];
    if body["code"] != 200
        || data["request_id"].as_str() != Some(request_id)
        || !data["stage"].is_string()
    {
        return Err(ProviderError::InvalidResponse);
    }
    let detail = OfficialFailureDetail::from_receipt(data).unwrap_or_default();
    let amount = &data["settled_credits"];
    let settled_credits = match amount {
        Value::String(text) if text.len() > 64 || text.trim() != text => None,
        amount if Credits::from_json(amount).is_ok() => Some(amount),
        _ => None,
    };
    let mut result = json!({
        "stage": detail.stage,
        "http_status": detail.http_status,
        "settled_credits": settled_credits,
        "result_available": data["result_available"].as_bool(),
    });
    if let Some(code) = detail.provider_error_code {
        result["provider_error_code"] = json!(code);
    }
    if let Some(model) = detail.model_name {
        result["model_name"] = json!(model);
    }
    Ok(result)
}

#[cfg(test)]
#[path = "gateway_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "gateway_tls_tests.rs"]
mod tls_tests;
