use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
#[cfg(unix)]
use std::fs::{DirBuilder, File};

use image::{ImageFormat, ImageReader};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    domain::image_processing::{MAX_DIMENSION, MAX_IMAGE_BYTES, MAX_TOTAL_PIXELS, MIN_DIMENSION},
    DomainResult, T2Error,
};

use super::{invalid, missing, role_exists, RoleAssets};

pub const MEDIA_URL_PREFIX: &str = "t2-local-media:";
pub(super) const STICKER_LIMIT: usize = 5 * 1024 * 1024;
const MEDIA_ERROR: T2Error = T2Error::LocalStorage("local media unavailable");

pub(super) struct PreparedMedia<'a> {
    pub bytes: &'a [u8],
    pub mime: &'static str,
    pub digest: String,
}

impl<'a> PreparedMedia<'a> {
    pub fn image(bytes: &'a [u8], sticker: bool) -> DomainResult<Self> {
        let limit = if sticker {
            STICKER_LIMIT
        } else {
            MAX_IMAGE_BYTES
        };
        if bytes.len() > limit {
            return Err(T2Error::LocalPayloadTooLarge);
        }
        let format = image::guess_format(bytes).map_err(|_| invalid("invalid image"))?;
        let mime = match format {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::WebP => "image/webp",
            ImageFormat::Gif if sticker => "image/gif",
            _ => return Err(invalid("unsupported image format")),
        };
        let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
            .into_dimensions()
            .map_err(|_| invalid("invalid image header"))?;
        let min_dimension = if sticker { 1 } else { MIN_DIMENSION };
        if width < min_dimension
            || height < min_dimension
            || width > MAX_DIMENSION
            || height > MAX_DIMENSION
        {
            return Err(T2Error::InvalidDimensions {
                width,
                height,
                min: min_dimension,
                max: MAX_DIMENSION,
            });
        }
        if u64::from(width) * u64::from(height) > MAX_TOTAL_PIXELS {
            return Err(invalid("invalid image dimensions"));
        }
        // The header preflight bounds decompression before content is accepted.
        ImageReader::with_format(Cursor::new(bytes), format)
            .decode()
            .map_err(|_| invalid("invalid image data"))?;
        Ok(Self::from_verified_image(bytes, mime))
    }

    pub(super) fn from_verified_image(bytes: &'a [u8], mime: &'static str) -> Self {
        Self {
            bytes,
            mime,
            digest: format!("{:x}", Sha256::digest(bytes)),
        }
    }

    pub fn url(&self) -> String {
        format!("{MEDIA_URL_PREFIX}{}", self.digest)
    }
}

pub fn prepare_shared_photo(bytes: &[u8]) -> DomainResult<(Vec<u8>, u32, u32)> {
    if bytes.len() > STICKER_LIMIT {
        return Err(T2Error::LocalPayloadTooLarge);
    }
    let format = image::guess_format(bytes).map_err(|_| invalid("invalid photo format"))?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) {
        return Err(invalid("unsupported photo format"));
    }
    let (width,height) = ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions().map_err(|_| invalid("invalid photo header"))?;
    if width == 0 || height == 0 || width > MAX_DIMENSION || height > MAX_DIMENSION
        || u64::from(width)*u64::from(height) > MAX_TOTAL_PIXELS
    {
        return Err(invalid("invalid photo dimensions"));
    }
    let pixels = crate::decode_oriented_image(bytes, format)?;
    let pixels = if pixels.width() > 4096 || pixels.height() > 4096 {
        pixels.resize(4096, 4096, image::imageops::FilterType::Lanczos3)
    } else {
        pixels
    };
    let rgb = crate::composite_onto_rgb_background(&pixels);
    let upload = crate::encode_jpeg(&rgb, 90)?;
    Ok((upload, rgb.width(), rgb.height()))
}

pub fn shared_sticker_mime(bytes: &[u8]) -> DomainResult<&'static str> {
    Ok(PreparedMedia::image(bytes, true)?.mime)
}

impl RoleAssets<'_> {
    pub fn upload_chat_photo(&self, role_id: i64, bytes: &[u8]) -> DomainResult<serde_json::Value> {
        if bytes.len() > STICKER_LIMIT {
            return Err(T2Error::LocalPayloadTooLarge);
        }
        let media = PreparedMedia::image(bytes, false)?;
        self.db.write(self.gate, self.stamp, |tx| {
            role_exists(tx, self.owner(), role_id, true)?;
            self.persist_media(tx, &media)?;
            tx.execute(
                "INSERT INTO local_chat_photo(owner_user_id,role_id,storage_key) VALUES (?1,?2,?3)
                 ON CONFLICT DO NOTHING",
                params![self.owner(), role_id, media.digest],
            )?;
            Ok(serde_json::json!({
                "asset_url":media.url(),"mime_type":media.mime,"library_scope":"photo",
                "size_bytes":bytes.len(),
            }))
        })
    }

    pub fn read_chat_prompt_image(&self, key: &str) -> DomainResult<(String, Vec<u8>)> {
        let (_, bytes) = self.read_media(key)?;
        Ok(("image/jpeg".into(), Self::prepare_prompt_image(&bytes)?))
    }

    pub fn prepare_prompt_image(bytes: &[u8]) -> DomainResult<Vec<u8>> {
        let format = image::guess_format(bytes).map_err(|_| invalid("invalid image header"))?;
        let image = crate::domain::image_processing::decode_oriented_image(bytes, format)?
            .thumbnail(1024, 1024);
        crate::domain::image_processing::encode_jpeg(
            &crate::domain::image_processing::composite_onto_rgb_background(&image),
            85,
        )
    }

    pub fn read_media(&self, key: &str) -> DomainResult<(String, Vec<u8>)> {
        let key = key.strip_prefix(MEDIA_URL_PREFIX).unwrap_or(key);
        let ((mime, size), observation) = self.db.observe_read(self.gate, self.stamp, |conn| {
            validate_digest(key)?;
            self.media_metadata(conn, key)?.ok_or_else(missing)
        })?;

        // The digest identifies immutable bytes. Keep filesystem access and hashing
        // outside the reader transaction, then verify the live reference again.
        let bytes = read_blob(&self.db.directory().join("media"), key, size);
        self.db.finish_observed_read(self.gate, self.stamp, observation, |conn| {
            let current = self.media_metadata(conn, key)?.ok_or_else(missing)?;
            if current.0 == mime && current.1 == size {
                Ok(())
            } else {
                Err(missing())
            }
        })?;
        Ok((mime, bytes?))
    }

    pub(super) fn read_media_in(
        &self,
        conn: &Connection,
        key: &str,
    ) -> DomainResult<(String, Vec<u8>)> {
        let key = key.strip_prefix(MEDIA_URL_PREFIX).unwrap_or(key);
        validate_digest(key)?;
        let metadata = self.media_metadata(conn, key)?.ok_or_else(missing)?;
        let bytes = read_blob(&self.db.directory().join("media"), key, metadata.1)?;
        Ok((metadata.0, bytes))
    }

    fn media_metadata(
        &self,
        conn: &Connection,
        key: &str,
    ) -> DomainResult<Option<(String, usize)>> {
        let url = format!("{MEDIA_URL_PREFIX}{key}");
        Ok(conn
            .prepare_cached(
                "SELECT media_type, size_bytes FROM upload_asset
                 WHERE owner_user_id=?1 AND storage_key=?2 AND content_sha256=?2
                   AND (purpose='local_workshop_reference'
                     OR EXISTS (SELECT 1 FROM user_sticker WHERE owner_user_id=?1 AND asset_url=?3)
                     OR EXISTS (SELECT 1 FROM role_sticker WHERE owner_user_id=?1 AND asset_url=?3)
                     OR EXISTS (SELECT 1 FROM role_config WHERE owner_user_id=?1
                         AND (portrait_url=?3 OR avatar_url=?3))
                     OR EXISTS (SELECT 1 FROM role_config r
                        CROSS JOIN json_tree(CASE WHEN json_valid(r.visual_reference_urls)
                                                  THEN r.visual_reference_urls ELSE NULL END) ref
                        WHERE r.owner_user_id=?1 AND ref.atom=?3)
                     OR EXISTS (SELECT 1 FROM role_media_original WHERE owner_user_id=?1 AND storage_key=?2)
                     OR EXISTS (SELECT 1 FROM local_chat_photo WHERE owner_user_id=?1 AND storage_key=?2)
                     OR EXISTS (SELECT 1 FROM shared_private_media WHERE owner_user_id=?1 AND storage_key=?2)
                     OR EXISTS (SELECT 1 FROM chat_history h
                        CROSS JOIN json_tree(CASE WHEN json_valid(h.sticker_metadata)
                                                  THEN h.sticker_metadata ELSE NULL END) ref
                        WHERE h.user_id=?1 AND ref.key='asset_url' AND ref.atom=?3))",
            )?
            .query_row(
                params![self.owner(), key, url],
                |row| Ok((row.get(0)?, row.get::<_, usize>(1)?)),
            )
            .optional()?)
    }

    pub(super) fn role_image_keys(
        &self,
        conn: &Connection,
        role: i64,
    ) -> DomainResult<Vec<String>> {
        let mut statement = conn.prepare(
            "SELECT portrait_url FROM role_config WHERE owner_user_id=?1 AND role_id=?2 AND portrait_url IS NOT NULL
             UNION SELECT avatar_url FROM role_config WHERE owner_user_id=?1 AND role_id=?2 AND avatar_url IS NOT NULL
             UNION SELECT storage_key FROM role_media_original WHERE owner_user_id=?1 AND role_id=?2",
        )?;
        let keys = statement
            .query_map(params![self.owner(), role], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(keys)
    }

    /// Run after the operation that removed references has committed. A fresh
    /// writer checks for reuse before removing each file and its registry row.
    pub(super) fn prune_media(&self, old_keys: &[String]) {
        if self.try_prune_media(old_keys).is_err() {
            eprintln!("T² local media: cleanup failed");
        }
    }

    pub(super) fn try_prune_media(&self, old_keys: &[String]) -> DomainResult<()> {
        let keys: HashSet<_> = old_keys
            .iter()
            .filter_map(|value| {
                let key = value.strip_prefix(MEDIA_URL_PREFIX).unwrap_or(value);
                validate_digest(key).is_ok().then_some(key)
            })
            .collect();
        if keys.is_empty() {
            return Ok(());
        }
        self.db.write(self.gate, self.stamp, |tx| {
            for key in keys {
                if self.media_metadata(tx, key)?.is_some() { continue; }
                if tx.execute("DELETE FROM upload_asset WHERE owner_user_id=?1 AND storage_key=?2 AND content_sha256=?2",
                    params![self.owner(), key])? == 0 { continue; }
                remove_blob(&self.db.directory().join("media"), key)?;
            }
            Ok(())
        })
    }

    pub(super) fn persist_media(
        &self,
        tx: &Connection,
        media: &PreparedMedia<'_>,
    ) -> DomainResult<()> {
        let directory = private_media_directory(self.db.directory())?;
        write_blob(&directory, media)?;
        tx.execute(
            "INSERT INTO upload_asset(asset_id,owner_user_id,visibility,purpose,media_type,
              storage_key,content_sha256,size_bytes,created_at,updated_at)
             VALUES (?1,?2,'private','local_game_media',?3,?1,?1,?4,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
             ON CONFLICT(storage_key) DO NOTHING",
            params![media.digest,self.owner(),media.mime,media.bytes.len()],
        )?;
        let consistent: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM upload_asset WHERE owner_user_id=?1 AND asset_id=?2
             AND storage_key=?2 AND content_sha256=?2 AND media_type=?3 AND size_bytes=?4)",
            params![self.owner(), media.digest, media.mime, media.bytes.len()],
            |row| row.get(0),
        )?;
        if !consistent {
            return Err(MEDIA_ERROR);
        }
        Ok(())
    }
}

pub(super) fn link_role_original(
    tx: &Connection,
    owner: &str,
    role: i64,
    storage_key: &str,
) -> DomainResult<()> {
    tx.execute(
        "INSERT INTO role_media_original(owner_user_id,role_id,storage_key) VALUES (?1,?2,?3)
         ON CONFLICT(owner_user_id,role_id) DO UPDATE SET storage_key=excluded.storage_key",
        params![owner, role, storage_key],
    )?;
    Ok(())
}

pub(super) fn update_role_image_pair(
    tx: &Connection,
    owner: &str,
    role: i64,
    portrait: Option<&str>,
    avatar: Option<&str>,
) -> DomainResult<()> {
    tx.execute(
        "UPDATE role_config SET portrait_url=?3,avatar_url=?4,media_revision=media_revision+1,
         updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=?1 AND role_id=?2",
        params![owner, role, portrait, avatar],
    )?;
    Ok(())
}

#[cfg(any(unix, windows))]
fn remove_blob(directory: &Path, key: &str) -> DomainResult<()> {
    validate_digest(key)?;
    assert_private_directory(directory)?;
    let path = directory.join(key);
    #[cfg(windows)]
    match crate::windows_private::check_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(MEDIA_ERROR),
    }
    match fs::remove_file(path) {
        #[cfg(windows)]
        Ok(()) => Ok(()),
        #[cfg(unix)]
        Ok(()) => File::open(directory)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| MEDIA_ERROR),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(MEDIA_ERROR),
    }
}

#[cfg(not(any(unix, windows)))]
fn remove_blob(_: &Path, _: &str) -> DomainResult<()> {
    Err(MEDIA_ERROR)
}

fn validate_digest(value: &str) -> DomainResult<()> {
    if !t2_rules::content::is_sha256_digest(value) {
        return Err(invalid("invalid media key"));
    }
    Ok(())
}

#[cfg(unix)]
fn assert_private_directory(directory: &Path) -> DomainResult<()> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::symlink_metadata(directory).map_err(|_| MEDIA_ERROR)?;
    let parent =
        fs::symlink_metadata(directory.parent().ok_or(MEDIA_ERROR)?).map_err(|_| MEDIA_ERROR)?;
    if !metadata.is_dir() || metadata.mode() & 0o7777 != 0o700 || metadata.uid() != parent.uid() {
        return Err(MEDIA_ERROR);
    }
    Ok(())
}

#[cfg(unix)]
fn private_media_directory(account_directory: &Path) -> DomainResult<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let directory = account_directory.join("media");
    match DirBuilder::new().mode(0o700).create(&directory) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(MEDIA_ERROR),
    }
    assert_private_directory(&directory)?;
    Ok(directory)
}

#[cfg(any(unix, windows))]
fn read_blob(directory: &Path, key: &str, expected_size: usize) -> DomainResult<Vec<u8>> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    validate_digest(key)?;
    if expected_size == 0 || expected_size > MAX_IMAGE_BYTES {
        return Err(MEDIA_ERROR);
    }
    assert_private_directory(directory)?;
    let path = directory.join(key);
    #[cfg(windows)]
    let file = crate::windows_private::open_file(&path, OpenOptions::new().read(true))
        .map_err(|_| MEDIA_ERROR)?;
    #[cfg(unix)]
    let file = {
        let initial = fs::symlink_metadata(&path).map_err(|_| MEDIA_ERROR)?;
        let parent = fs::symlink_metadata(directory).map_err(|_| MEDIA_ERROR)?;
        if !initial.is_file()
            || initial.mode() & 0o7777 != 0o600
            || initial.uid() != parent.uid()
            || initial.nlink() != 1
            || initial.len() != expected_size as u64
        {
            return Err(MEDIA_ERROR);
        }
        let file = File::open(path).map_err(|_| MEDIA_ERROR)?;
        let actual = file.metadata().map_err(|_| MEDIA_ERROR)?;
        if actual.dev() != initial.dev() || actual.ino() != initial.ino() {
            return Err(MEDIA_ERROR);
        }
        file
    };
    let mut bytes = Vec::with_capacity(expected_size);
    file.take(expected_size as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| MEDIA_ERROR)?;
    if bytes.len() != expected_size || format!("{:x}", Sha256::digest(&bytes)) != key {
        return Err(MEDIA_ERROR);
    }
    Ok(bytes)
}

#[cfg(any(unix, windows))]
fn write_blob(directory: &Path, media: &PreparedMedia<'_>) -> DomainResult<()> {
    #[cfg(unix)]
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let path = directory.join(&media.digest);
    match fs::symlink_metadata(&path) {
        Ok(_) => return read_blob(directory, &media.digest, media.bytes.len()).map(|_| ()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(MEDIA_ERROR),
    }
    let staging = directory.join(format!(".{}.tmp", Uuid::new_v4()));
    let result = (|| {
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        options.mode(0o600);
        options.create_new(true).write(true);
        #[cfg(unix)]
        let mut file = options.open(&staging).map_err(|_| MEDIA_ERROR)?;
        #[cfg(windows)]
        let mut file = crate::windows_private::open_file(&staging, &mut options)
            .map_err(|_| MEDIA_ERROR)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| MEDIA_ERROR)?;
        file.write_all(media.bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| MEDIA_ERROR)?;
        drop(file);
        #[cfg(windows)]
        match crate::windows_private::publish_new_file(&staging, &path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let _ = fs::remove_file(&staging);
                return read_blob(directory, &media.digest, media.bytes.len()).map(|_| ());
            }
            Err(_) => return Err(MEDIA_ERROR),
        }
        #[cfg(unix)]
        fs::rename(&staging, path).map_err(|_| MEDIA_ERROR)?;
        #[cfg(unix)]
        File::open(directory)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| MEDIA_ERROR)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(staging);
    }
    result
}

#[cfg(not(any(unix, windows)))]
fn read_blob(_: &Path, _: &str, _: usize) -> DomainResult<Vec<u8>> {
    Err(MEDIA_ERROR)
}

#[cfg(not(any(unix, windows)))]
fn write_blob(_: &Path, _: &PreparedMedia<'_>) -> DomainResult<()> {
    Err(MEDIA_ERROR)
}

#[cfg(not(any(unix, windows)))]
fn private_media_directory(_: &Path) -> DomainResult<PathBuf> {
    Err(MEDIA_ERROR)
}


#[cfg(windows)]
fn assert_private_directory(directory: &Path) -> DomainResult<()> {
    crate::windows_private::check_private_directory(directory.parent().ok_or(MEDIA_ERROR)?)
        .and_then(|()| crate::windows_private::check_private_directory(directory))
        .map_err(|_| MEDIA_ERROR)
}

#[cfg(windows)]
fn private_media_directory(account_directory: &Path) -> DomainResult<PathBuf> {
    let directory = account_directory.join("media");
    crate::windows_private::check_private_directory(account_directory)
        .and_then(|()| crate::windows_private::private_directory(&directory))
        .map_err(|_| MEDIA_ERROR)?;
    Ok(directory)
}
