use std::io::Write;

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::{FsExt, OpenOptions};

const MAX_DOWNLOAD_BYTES: usize = 128 * 1024 * 1024;
const CONTENT_ERROR: &str = "文件为空、格式无效或超过保存大小限制。";
const WRITE_ERROR: &str = "文件没有成功保存，请重试。";

fn download_name(name: &str) -> Result<&str, &'static str> {
    if name.is_empty()
        || name.len() > 254
        || matches!(name, "." | "..")
        || name
            .chars()
            .any(|ch| ch.is_control() || "\\/:*?\"<>|".contains(ch))
    {
        return Err("文件名无效。");
    }
    Ok(name)
}

fn download_bytes(content_base64: &str) -> Result<Vec<u8>, &'static str> {
    if content_base64.is_empty() || content_base64.len() > MAX_DOWNLOAD_BYTES.div_ceil(3) * 4 {
        return Err(CONTENT_ERROR);
    }
    let bytes = STANDARD.decode(content_base64).map_err(|_| CONTENT_ERROR)?;
    if !(1..=MAX_DOWNLOAD_BYTES).contains(&bytes.len()) {
        return Err(CONTENT_ERROR);
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn save_download(
    app: AppHandle,
    filename: String,
    content_base64: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = download_name(&filename)?;
        let bytes = download_bytes(&content_base64)?;
        drop(content_base64);
        let Some(destination) = app.dialog().file().set_file_name(name).blocking_save_file() else {
            return Ok(());
        };
        let mut options = OpenOptions::new();
        options.write(true).truncate(true).create(true);
        let mut file = app
            .fs()
            .open(destination.clone(), options)
            .map_err(|_| WRITE_ERROR)?;
        let saved = file.write_all(&bytes).and_then(|()| file.flush());
        drop(file);
        #[cfg(target_os = "ios")]
        let _ = app
            .fs()
            .stop_accessing_security_scoped_resource(destination);
        saved.map_err(|_| WRITE_ERROR.to_owned())
    })
    .await
    .map_err(|_| WRITE_ERROR.to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_name_accepts_unicode_basename_and_rejects_paths() {
        assert_eq!(download_name("角色.t2-card.json"), Ok("角色.t2-card.json"));
        for name in ["", ".", "..", "nested/name", "nested\\name", "line\nfeed"] {
            assert!(download_name(name).is_err());
        }
    }

    #[test]
    fn download_content_round_trips_binary_and_rejects_invalid_or_empty_input() {
        assert_eq!(download_bytes("AAH+/w=="), Ok(vec![0, 1, 254, 255]));
        assert_eq!(download_bytes(""), Err(CONTENT_ERROR));
        assert_eq!(download_bytes("Yg?="), Err(CONTENT_ERROR));
    }
}
