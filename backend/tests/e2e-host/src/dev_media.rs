use std::collections::HashMap;

use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, FromRequest, MatchedPath, Path, Request, State},
    http::{header, StatusCode},
    response::Response,
    routing::{delete, get, post, put},
    Router,
};
use serde::Deserialize;
use serde_json::Value;
use t2_core::{
    role_assets::{RoleAssets, MEDIA_URL_PREFIX},
    DomainResult, T2Error,
};

use super::{
    blocking, roles_workshop::workshop_success, success, ApiError, ApiResult, Host, JsonPayload,
};

const HTTP_MEDIA: &str = "/api/assets/t2-dev-media/";

pub(super) fn router() -> Router<Host> {
    let uploads = Router::new()
        .route("/api/character/workshop/appearance/reference", post(upload))
        .route("/api/role/cards/preview", post(upload))
        .route("/api/role/cards/import", post(upload))
        .route("/api/role/card/preview", post(upload))
        .route("/api/role/card/import", post(upload))
        .route("/api/role/avatar", post(upload))
        .route("/api/chat/photos", post(upload))
        .route(
            "/api/role/{role}/stickers",
            get(role_stickers).post(upload_role_sticker),
        )
        .route("/api/role/stickers", get(user_stickers).post(upload))
        .route("/api/user/stickers", get(user_stickers).post(upload))
        .layer(DefaultBodyLimit::max(25 * 1024 * 1024));
    uploads
        .route("/api/role/{role}/stickers/order", put(reorder))
        .route(
            "/api/role/{role}/stickers/{sticker}",
            delete(delete_role_sticker),
        )
        .route(
            "/api/role/stickers/{sticker}",
            put(rename).delete(delete_user_sticker),
        )
        .route(
            "/api/user/stickers/{sticker}",
            put(rename).delete(delete_user_sticker),
        )
        .route("/api/assets/t2-dev-media/{key}", get(read_media))
}

pub(super) fn map_references(value: &mut Value, to_http: bool) {
    let (before, after) = if to_http {
        (MEDIA_URL_PREFIX, HTTP_MEDIA)
    } else {
        (HTTP_MEDIA, MEDIA_URL_PREFIX)
    };
    map_media_fields(value, before, after);
}

fn map_media_fields(value: &mut Value, before: &str, after: &str) {
    match value {
        Value::Array(items) => items
            .iter_mut()
            .for_each(|value| map_media_fields(value, before, after)),
        Value::Object(items) => {
            for (field, value) in items {
                match field.as_str() {
                    "url" | "asset_url" | "avatar_url" | "portrait_url" | "original_url" => {
                        map_media_reference(value, before, after);
                    }
                    "photo_urls" | "visual_reference_urls" => {
                        if let Some(references) = value.as_array_mut() {
                            for reference in references {
                                map_media_reference(reference, before, after);
                            }
                        }
                    }
                    _ => map_media_fields(value, before, after),
                }
            }
        }
        _ => {}
    }
}

fn map_media_reference(value: &mut Value, before: &str, after: &str) {
    if let Value::String(text) = value {
        if let Some(key) = text
            .strip_prefix(before)
            .filter(|key| key.len() == 64 && key.bytes().all(|value| value.is_ascii_hexdigit()))
        {
            *text = format!("{after}{key}");
        }
    }
}

#[derive(Deserialize)]
struct FileMetadata {
    name: String,
    length: usize,
}

#[derive(Deserialize)]
struct UploadMetadata {
    fields: HashMap<String, String>,
    files: Vec<(String, FileMetadata)>,
}

struct Upload {
    fields: HashMap<String, String>,
    files: HashMap<String, (String, Bytes)>,
}

impl FromRequest<Host> for Upload {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &Host) -> Result<Self, Self::Rejection> {
        let bad = || ApiError(StatusCode::BAD_REQUEST, 40001);
        if request
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            != Some("application/octet-stream")
        {
            return Err(bad());
        }
        let bytes = Bytes::from_request(request, state).await.map_err(|error| {
            ApiError(error.status(), i32::from(error.status().as_u16()) * 100 + 1)
        })?;
        let size = u32::from_be_bytes(
            bytes
                .get(..4)
                .ok_or_else(bad)?
                .try_into()
                .map_err(|_| bad())?,
        ) as usize;
        let mut start = 4 + size;
        let metadata: UploadMetadata =
            serde_json::from_slice(bytes.get(4..start).ok_or_else(bad)?).map_err(|_| bad())?;
        let mut files = HashMap::new();
        for (key, file) in metadata.files {
            let end = start
                .checked_add(file.length)
                .filter(|end| *end <= bytes.len())
                .ok_or_else(bad)?;
            if files
                .insert(key, (file.name, bytes.slice(start..end)))
                .is_some()
            {
                return Err(bad());
            }
            start = end;
        }
        if start != bytes.len() {
            return Err(bad());
        }
        Ok(Self {
            fields: metadata.fields,
            files,
        })
    }
}

impl Upload {
    fn file(&self, field: &str, max_mib: usize) -> DomainResult<(&str, &[u8])> {
        let (name, bytes) = self
            .files
            .get(field)
            .ok_or_else(|| T2Error::Validation(format!("missing {field}")))?;
        if bytes.len() > max_mib * 1024 * 1024 {
            return Err(T2Error::LocalPayloadTooLarge);
        }
        Ok((name, bytes))
    }

    fn string(&self, field: &str) -> Option<&str> {
        self.fields.get(field).map(String::as_str)
    }

    fn number(&self, field: &str) -> DomainResult<Option<i64>> {
        self.string(field)
            .map(|value| {
                value
                    .parse()
                    .map_err(|_| T2Error::Validation(format!("invalid {field}")))
            })
            .transpose()
    }

    fn role(&self) -> DomainResult<i64> {
        self.number("role_id")?
            .filter(|role| *role > 0)
            .ok_or_else(|| T2Error::Validation("invalid role_id".into()))
    }
}

fn assets(account: &super::LocalAccount) -> RoleAssets<'_> {
    RoleAssets::new(&account.db, &account.gate, &account.stamp)
}

async fn upload(State(host): State<Host>, path: MatchedPath, upload: Upload) -> ApiResult {
    let workshop = path.as_str() == "/api/character/workshop/appearance/reference";
    let data = blocking(host, move |account| {
        let assets = assets(account);
        match path.as_str() {
            "/api/character/workshop/appearance/reference" => {
                assets.upload_workshop_reference(upload.file("file", 5)?.1)
            }
            "/api/role/card/preview" | "/api/role/cards/preview" => {
                assets.preview_card(upload.file("file", 22)?.1)
            }
            "/api/role/card/import" | "/api/role/cards/import" => assets.import_card(
                upload.file("file", 22)?.1,
                upload.string("action").unwrap_or_default(),
                upload.string("target_revision"),
            ),
            "/api/role/avatar" => assets.set_role_images(
                upload.role()?,
                upload.number("media_revision")?,
                upload.string("original_asset_id"),
                Some((
                    upload.file("portrait_file", 12)?.1,
                    upload.file("avatar_file", 12)?.1,
                )),
            ),
            "/api/chat/photos" => {
                assets.upload_chat_photo(upload.role()?, upload.file("photo", 5)?.1)
            }
            "/api/role/stickers" | "/api/user/stickers" => {
                let (name, bytes) = upload.file("sticker", 5)?;
                assets.upload_sticker(None, name, bytes)
            }
            _ => unreachable!(),
        }
    })
    .await?;
    Ok(if workshop {
        workshop_success(data)
    } else {
        success(data)
    })
}

async fn role_stickers(State(host): State<Host>, Path(role): Path<i64>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            assets(account).list_stickers(Some(role))
        })
        .await?,
    ))
}

async fn user_stickers(State(host): State<Host>) -> ApiResult {
    Ok(success(
        blocking(host, |account| assets(account).list_stickers(None)).await?,
    ))
}

async fn upload_role_sticker(
    State(host): State<Host>,
    Path(role): Path<i64>,
    upload: Upload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let (name, bytes) = upload.file("sticker", 5)?;
            assets(account).upload_sticker(Some(role), name, bytes)
        })
        .await?,
    ))
}

async fn reorder(
    State(host): State<Host>,
    Path(role): Path<i64>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let ids: Vec<i64> = serde_json::from_value(input["sticker_ids"].clone())
                .map_err(|_| T2Error::Validation("invalid sticker ids".into()))?;
            assets(account).reorder_role_stickers(role, &ids)
        })
        .await?,
    ))
}

async fn rename(
    State(host): State<Host>,
    Path(sticker): Path<i64>,
    JsonPayload(input): JsonPayload,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            let label = input["label"]
                .as_str()
                .ok_or_else(|| T2Error::Validation("invalid sticker label".into()))?;
            assets(account).rename_sticker(sticker, label)
        })
        .await?,
    ))
}

async fn delete_role_sticker(
    State(host): State<Host>,
    Path((role, sticker)): Path<(i64, i64)>,
) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            assets(account).delete_sticker(Some(role), sticker)
        })
        .await?,
    ))
}

async fn delete_user_sticker(State(host): State<Host>, Path(sticker): Path<i64>) -> ApiResult {
    Ok(success(
        blocking(host, move |account| {
            assets(account).delete_sticker(None, sticker)
        })
        .await?,
    ))
}

async fn read_media(
    State(host): State<Host>,
    Path(key): Path<String>,
) -> Result<Response, ApiError> {
    let (mime, bytes) = tokio::task::spawn_blocking(move || assets(&host.0).read_media(&key))
        .await
        .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, 50001))??;
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from(bytes))
        .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, 50001))
}
