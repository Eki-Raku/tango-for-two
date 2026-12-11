#![cfg(any(unix, windows))]

use std::fs;

use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::params;
use serde_json::{json, Value};
use t2_core::{
    role_assets::{prepare_shared_card, RoleAssets, CARD_FILE_LIMIT},
    AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp, T2Error,
};
use uuid::Uuid;

struct Data(std::path::PathBuf);
impl Data {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("t2-role-assets-{}", Uuid::new_v4())))
    }

    fn media(&self, url: &str) -> std::path::PathBuf {
        let account = fs::read_dir(self.0.join("accounts"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        account
            .join("media")
            .join(url.strip_prefix("t2-local-media:").unwrap())
    }
}
impl Drop for Data {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn open(
    root: &Data,
    gate: &AccountGate,
    owner: &str,
    generation: u64,
) -> (AccountDb, SessionStamp) {
    let scope = AccountScope::new("https://example.invalid", owner).unwrap();
    let db = AccountDb::open(&root.0, scope.clone()).unwrap();
    let stamp = SessionStamp::new(scope, generation);
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    (db, stamp)
}

fn create(assets: &RoleAssets<'_>) -> i64 {
    assets.save_role(&json!({"role_name":"合成角色","source_work":"合成来源","interaction_mode":"remote",
        "companion_name":"昵称","role_name_en":"Synthetic Role","tags":["题材","题材"],"role_timezone":"Asia/Taipei",
        "background":"第一段\n第二段"})).unwrap()["role_id"].as_i64().unwrap()
}

fn card() -> Value {
    json!({"format":"tango-for-two.role-card","version":1,"card_id":"ee6a9465-7c4d-44e0-b540-a06e8b416051",
        "name":"合成角色卡","interaction_mode":"remote",
        "profile":{"background":"设定一","appearance":"设定二","speech_pattern":"","world_setting":"","extra_rules":""},
        "initial_memories":[{"title":"种子","content":"独立的初始记忆","tags":["起点"]}]})
}

#[test]
fn role_lists_project_only_known_shared_background_states() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let local = create(&assets);
    let local_before = assets.list_roles().unwrap()[0].clone();
    let shared = create(&assets);
    assert_eq!(assets.list_shared_roles().unwrap(), json!([]));

    for (snapshot, expected_background) in [
        (r#"{"background_enabled":true}"#, Some(json!(true))),
        (r#"{"background_enabled":false}"#, Some(json!(false))),
        ("{}", None),
        (r#"{"background_enabled":null}"#, None),
        (r#"{"background_enabled":0}"#, None),
        (r#"{"background_enabled":"false"}"#, None),
        ("{", None),
    ] {
        db.write(&gate, &stamp, |tx| {
            tx.execute(
                "INSERT INTO shared_role_cache (owner_user_id,role_id,snapshot) VALUES (?1,?2,?3)
                 ON CONFLICT (owner_user_id,role_id) DO UPDATE SET snapshot=excluded.snapshot",
                params!["first", shared, snapshot],
            )?;
            Ok(())
        })
        .unwrap();

        let shared_list = assets.list_shared_roles().unwrap();
        let shared_list = shared_list.as_array().unwrap();
        assert_eq!(shared_list.len(), 1);
        let row = &shared_list[0];
        assert_eq!(row["role_id"], shared);
        assert_eq!(row["shared"], json!(true));
        assert_eq!(row.get("background_enabled"), expected_background.as_ref());

        let roles = assets.list_roles().unwrap();
        let roles = roles.as_array().unwrap();
        assert_eq!(roles.len(), 2);
        assert_eq!(roles.iter().find(|row| row["role_id"] == shared), Some(row));
        assert_eq!(
            roles.iter().find(|row| row["role_id"] == local),
            Some(&local_before)
        );
    }
}

#[test]
fn shared_workshop_registration_keeps_whole_selected_memories_separate() {
    use t2_core::role_assets::shared::workshop_registration;

    let long = "记".repeat(3_999);
    let mut draft = json!({
        "name":"合成角色", "source_work":"合成作品", "creation_token":"shared-confirmation",
        "profile":{"background":"背景","speech_pattern":"语气","world_setting":"环境","extra_rules":"规则"},
        "selected_memories":[
            {"id":"second","display_title":"另一条","content":long,"tags":["合成"]},
            {"id":"first","display_title":"第一条","content":"第一行\n第二行"}
        ]
    });
    let registration = workshop_registration("one", &draft).unwrap();
    assert_eq!(registration["initial_memories"][0]["source_id"], "first");
    assert_eq!(registration["initial_memories"][0]["content"], "第一行\n第二行");
    assert_eq!(registration["initial_memories"][1]["content"], long);
    assert_eq!(registration["initial_memories"][1]["tags"], json!(["合成"]));
    assert!(registration["profile"].get("initial_memory").is_none());
    draft["selected_memories"].as_array_mut().unwrap().reverse();
    assert_eq!(workshop_registration("one", &draft).unwrap(), registration);
    assert_ne!(workshop_registration("two", &draft).unwrap()["role_id"], registration["role_id"]);
    draft["selected_memories"][1]["id"] = json!("first");
    assert!(workshop_registration("one", &draft).is_err());
    draft["selected_memories"] = json!([]);
    assert_eq!(workshop_registration("one", &draft).unwrap()["initial_memories"], json!([]));
}

#[test]
fn confirmed_workshop_draft_is_atomic_and_safe_to_retry() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let mut draft = json!({
        "name":"合成角色", "source_work":"合成作品", "creation_token":"test-confirmation",
        "profile":{"background":"背景","speech_pattern":"语气","world_setting":"环境","extra_rules":"规则"},
        "selected_memories":[{"display_title":"起点","content":"已选的记忆"}],
        "user_sticker_ids":[999999], "allow_intimate_relationship":true
    });
    let reference = assets.upload_workshop_reference(&png(80)).unwrap();
    let url = reference["reference"]["url"].as_str().unwrap();
    assert_eq!(assets.read_media(url).unwrap().0, "image/png");
    draft["appearance_references"] = json!([{"url":url}]);
    assert!(matches!(
        assets.create_workshop_role(&draft),
        Err(T2Error::LocalRoleConflict)
    ));
    assert_eq!(assets.list_roles().unwrap(), json!([]));
    draft["user_sticker_ids"] = json!([]);
    let created = assets.create_workshop_role(&draft).unwrap();
    assert_eq!(assets.create_workshop_role(&draft).unwrap(), created);
    assert_eq!(assets.list_roles().unwrap().as_array().unwrap().len(), 1);
    let id = created["character_id"].as_i64().unwrap();
    let detail = assets.role_config(id).unwrap();
    assert_eq!(detail["origin_type"], "workshop");
    assert_eq!(detail["base_point"]["trust"], 0.5);
    assert_eq!(detail["event_deltas"][0]["delta_type"], "PRAISE");
    assert_eq!(detail["event_deltas"][0]["valence"], 0.15);
    assert_eq!(
        assets.role_config(id).unwrap()["visual_reference_urls"],
        json!([url])
    );
    assert_eq!(
        assets.export_card(id).unwrap()["initial_memories"][0]["content"],
        "已选的记忆"
    );
    assets.delete_role(id).unwrap();
    assert!(matches!(
        assets.create_workshop_role(&draft),
        Err(T2Error::NotFound(_))
    ));
}

fn png(color: u8) -> Vec<u8> {
    png_with_edge(color, 80)
}

#[test]
fn generated_avatar_persists_original_and_crops_with_the_current_lease() {
    use t2_core::{runtime::lease, workshop::avatar};
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let now = jiff::Timestamp::now();
    let ttl = jiff::SignedDuration::from_secs(60);
    let claim = db
        .write(&gate, &stamp, |tx| {
            avatar::create(tx, "first", role, now)?;
            let claim = lease::claim(tx, "first", avatar::LANE, now, ttl)?.unwrap();
            avatar::open_claim(tx, "first", &claim, now, ttl)?;
            Ok(claim)
        })
        .unwrap();
    let image = png_with_edge(10, 400);
    let result = assets.finish_workshop_avatar(&claim, role, &image).unwrap();
    assert_eq!(result["state"], "succeeded");
    let config = assets.role_config(role).unwrap();
    assert_eq!(config["media_revision"], 1);
    assert_eq!(config["avatar_url"], result["avatar_url"]);
    assert_eq!(
        assets
            .read_media(config["original_url"].as_str().unwrap())
            .unwrap()
            .1,
        image
    );
    assert!(assets.finish_workshop_avatar(&claim, role, &image).is_err());
}

fn png_with_edge(color: u8, edge: u32) -> Vec<u8> {
    let img = image::RgbImage::from_pixel(edge, edge, image::Rgb([color, 64, 112]));
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

#[test]
fn edits_persist_and_delete_without_crossing_accounts() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let id = create(&assets);
    assert_eq!(assets.list_roles().unwrap()[0]["role_id"], id);
    assert_eq!(assets.role_config(id).unwrap()["tags"], json!(["题材"]));
    let original = assets.role_config(id).unwrap()["profile_revision"]
        .as_i64()
        .unwrap();
    let saved = assets
        .save_role(&json!({"role_id":id,"profile_revision":original,"role_name":" 已修改 ","world_setting":"新世界"}))
        .unwrap();
    assert_eq!(saved["profile_revision"], original + 1);
    assert_eq!(saved["role_name"], "已修改");
    assert!(matches!(
        assets.save_role(&json!({"role_id":id,"profile_revision":original,"role_name":"旧页面", "world_setting":"旧文本"})),
        Err(T2Error::LocalRoleConflict)
    ));
    assert!(matches!(
        assets.save_role(&json!({"role_id":id,"profile_revision":saved["profile_revision"],"role_name":"拒绝","interaction_mode":"scene"})),
        Err(T2Error::LocalRoleConflict)
    ));
    let expected = assets.role_config(id).unwrap();
    assert_eq!(expected["companion_name"], "昵称");
    assert_eq!(expected["background"], "第一段\n第二段");
    assert_eq!(expected["world_setting"], "新世界");
    let (other, other_stamp) = open(&root, &gate, "second", 2);
    assert!(assets.role_config(id).is_err());
    let other_assets = RoleAssets::new(&other, &gate, &other_stamp);
    assert!(other_assets.role_config(id).is_err());
    assert!(other_assets.delete_role(id).is_err());
    assert_eq!(other_assets.list_roles().unwrap(), json!([]));

    let (db, stamp) = open(&root, &gate, "first", 3);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    assert_eq!(assets.role_config(id).unwrap(), expected);
    assets.delete_role(id).unwrap();
    assert_eq!(assets.list_roles().unwrap(), json!([]));
    let left=db.read(&gate,&stamp,|conn| Ok(conn.query_row(
        "SELECT (SELECT count(*) FROM role_config)+(SELECT count(*) FROM bond)+(SELECT count(*) FROM world_lineage)",
        [],|r|r.get::<_,i64>(0))?)).unwrap();
    assert_eq!(left, 0);
}

#[test]
fn validates_role_cards_duplicate_paths_and_transactional_revision() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let mut input = card();
    let data = format!("\u{feff}{}", input);
    let first = assets.preview_card(data.as_bytes()).unwrap();
    assert!(first["existing_role"].is_null());
    assert_eq!(first["initial_memory_count"], 1);
    assert!(assets
        .preview_card(br#"{"format":"a","format":"b"}"#)
        .is_err());
    assert!(matches!(
        assets.preview_card(&vec![b' '; CARD_FILE_LIMIT + 1]),
        Err(T2Error::LocalPayloadTooLarge)
    ));
    input["file_path"] = json!("../outside");
    assert!(assets
        .import_card(input.to_string().as_bytes(), "create", None)
        .is_err());
    input.as_object_mut().unwrap().remove("file_path");
    let created = assets.import_card(data.as_bytes(), "create", None).unwrap();
    let id = created["role_id"].as_i64().unwrap();
    assert!(assets.import_card(data.as_bytes(), "create", None).is_err());
    let preview = assets.preview_card(data.as_bytes()).unwrap();
    assert!(preview["can_overwrite"].as_bool().unwrap());
    let old = preview["target_revision"].as_str().unwrap();
    let profile_revision = assets.role_config(id).unwrap()["profile_revision"].clone();
    let edited = assets
        .save_role(&json!({"role_id":id,"profile_revision":profile_revision,"role_name":"玩家修改","companion_name":"保留"}))
        .unwrap();
    assert!(matches!(
        assets.import_card(data.as_bytes(), "overwrite", Some(old)),
        Err(T2Error::LocalRoleConflict)
    ));
    assert!(assets
        .import_card(data.as_bytes(), "overwrite", None)
        .is_err());
    let preview = assets.preview_card(data.as_bytes()).unwrap();
    let current = preview["target_revision"].as_str().unwrap();
    input["name"] = json!("导入更新");
    input["initial_memories"][0]["content"] = json!("不覆盖旧种子");
    let overwritten = input.to_string();
    assets
        .import_card(overwritten.as_bytes(), "overwrite", Some(current))
        .unwrap();
    assert!(matches!(
        assets.save_role(&json!({"role_id":id,"profile_revision":edited["profile_revision"],"role_name":"覆盖前页面"})),
        Err(T2Error::LocalRoleConflict)
    ));
    let roundtrip = assets.export_card(id).unwrap();
    assert_eq!(roundtrip["name"], "导入更新");
    assert_eq!(
        roundtrip["initial_memories"][0]["content"],
        "独立的初始记忆"
    );
    db.write(&gate,&stamp,|tx|{
        tx.execute("INSERT INTO memory_tombstone(owner_user_id,role_id,timeline_scope,semantic_fingerprint,
            suppression_generation,reason_code,user_confirmed,created_at,updated_at)
            VALUES ('first',?1,'all','synthetic',1,'forget',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",[id])?;
        Ok(())
    }).unwrap();
    assert_eq!(
        assets.export_card(id).unwrap()["initial_memories"],
        json!([])
    );
    assert_eq!(assets.role_config(id).unwrap()["companion_name"], "保留");
    let preview = assets.preview_card(data.as_bytes()).unwrap();
    let current = preview["target_revision"].as_str().unwrap();
    assert_eq!(
        assets
            .import_card(data.as_bytes(), "skip", Some(current))
            .unwrap()["role_id"],
        id
    );
    let copy = assets.import_card(data.as_bytes(), "copy", None).unwrap();
    assert_ne!(copy["card_id"], created["card_id"]);
    assert_ne!(copy["role_id"], created["role_id"]);
}

#[test]
fn validates_media_and_deduplicates_across_sticker_libraries() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let id = create(&assets);
    let image = png(20);
    let user = assets.upload_sticker(None, "我的表情", &image).unwrap();
    let role = assets.upload_sticker(Some(id), "角色表情", &image).unwrap();
    assert_eq!(user["asset_url"], role["asset_url"]);
    assert_eq!(assets.upload_sticker(None, "忽略", &image).unwrap(), user);
    let second = assets.upload_sticker(Some(id), "第二张", &png(30)).unwrap();
    let ids = [second["id"].as_i64().unwrap(), role["id"].as_i64().unwrap()];
    assert_eq!(
        assets.reorder_role_stickers(id, &ids).unwrap()[0]["id"],
        ids[0]
    );
    assert!(assets.reorder_role_stickers(id, &[ids[0], ids[0]]).is_err());
    let key = user["asset_url"].as_str().unwrap();
    assert_eq!(
        assets.read_media(key).unwrap(),
        ("image/png".into(), image.clone())
    );
    assert!(assets.read_media("t2-local-media:../../outside").is_err());
    assert!(assets
        .upload_sticker(None, "无效", b"not-an-image")
        .is_err());
    assert!(matches!(
        assets.upload_sticker(None, "过大", &vec![0u8; 5 * 1024 * 1024 + 1]),
        Err(T2Error::LocalPayloadTooLarge)
    ));
    let count = db
        .read(&gate, &stamp, |conn| {
            Ok(
                conn.query_row("SELECT count(*) FROM upload_asset", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(count, 2);
    let user_id = user["id"].as_i64().unwrap();
    assert_eq!(
        assets.rename_sticker(user_id, " 我的   新名称 ").unwrap()["label"],
        "我的 新名称"
    );
    assets.delete_sticker(None, user_id).unwrap();
    assert_eq!(assets.read_media(key).unwrap().1, image);
    assets.delete_sticker(Some(id), ids[1]).unwrap();
    assert!(assets.read_media(key).is_err());
    let fk_count = db
        .read(&gate, &stamp, |conn| {
            let mut query = conn.prepare("PRAGMA foreign_key_check")?;
            let rows = query
                .query_map([], |_| Ok(()))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows.len())
        })
        .unwrap();
    assert_eq!(fk_count, 0);
}

#[test]
fn card_portrait_caps_decodes_and_roundtrips_only_local_media() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let mut input = card();
    input["portrait"] = json!({"mime_type":"image/jpeg","data_base64":STANDARD.encode(png(55))});
    assert!(assets.preview_card(input.to_string().as_bytes()).is_err());
    input["portrait"]["mime_type"] = json!("image/png");
    let raw = input.to_string();
    let preview = assets.preview_card(raw.as_bytes()).unwrap();
    assert!(preview["portrait_preview"]
        .as_str()
        .unwrap()
        .starts_with("data:image/jpeg;base64,"));
    let (shared_preview, _, no_upload) = prepare_shared_card(raw.as_bytes(), "preview").unwrap();
    assert!(no_upload.is_none());
    for (field, value) in shared_preview.as_object().unwrap() {
        assert_eq!(&preview[field], value, "{field}");
    }
    let (create_header, _, upload) = prepare_shared_card(raw.as_bytes(), "create").unwrap();
    assert!(create_header["portrait_preview"].is_null());
    assert_eq!(upload.unwrap()["original"], STANDARD.encode(png(55)));
    let role = assets.import_card(raw.as_bytes(), "create", None).unwrap()["role_id"]
        .as_i64()
        .unwrap();
    let exported = assets.export_card(role).unwrap();
    assert_eq!(exported["portrait"]["mime_type"], "image/jpeg");
    let profile = assets.role_config(role).unwrap();
    let key = profile["portrait_url"].as_str().unwrap();
    let original = profile["original_url"].as_str().unwrap();
    assert_eq!(
        assets.read_media(original).unwrap(),
        ("image/png".into(), png(55))
    );
    assert_eq!(assets.read_media(key).unwrap().0, "image/jpeg");
    assert!(assets.set_role_images(role, Some(0), None, None).is_err());
    let recrop = png(20);
    let original_id = profile["original_asset_id"].as_str().unwrap();
    assert!(assets
        .set_role_images(role, Some(1), Some("stale"), Some((&recrop, &recrop)))
        .is_err());
    let revised = assets
        .set_role_images(role, Some(1), Some(original_id), Some((&recrop, &recrop)))
        .unwrap();
    assert_eq!(revised["original_asset_id"], original_id);
    assert!(root.media(original).is_file());
    assert!(assets.read_media(key).is_err());
    assert!(!root.media(key).exists());
    assets.set_role_images(role, Some(2), None, None).unwrap();
    assert!(!root.media(original).exists());
    assert!(!root.media(revised["avatar_url"].as_str().unwrap()).exists());
    assert!(assets.export_card(role).unwrap()["portrait"].is_null());
}

#[test]
fn manual_role_images_remain_card_compatible_without_restricting_stickers() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let miniature = png_with_edge(45, 2);
    let portrait = png_with_edge(55, 64);
    for pair in [
        (&miniature[..], &portrait[..]),
        (&portrait[..], &miniature[..]),
    ] {
        assert!(matches!(
            assets.set_role_images(role, Some(0), None, Some(pair)),
            Err(T2Error::InvalidDimensions { min: 64, .. })
        ));
    }
    assert_eq!(assets.role_config(role).unwrap()["media_revision"], 0);
    assert!(assets
        .upload_sticker(Some(role), "微型贴纸", &miniature)
        .is_ok());
    assets
        .set_role_images(role, Some(0), None, Some((&portrait, &portrait)))
        .unwrap();
    let card = assets.export_card(role).unwrap().to_string();
    assert!(
        assets.preview_card(card.as_bytes()).unwrap()["can_overwrite"]
            .as_bool()
            .unwrap()
    );
    let copy = assets.import_card(card.as_bytes(), "copy", None).unwrap()["role_id"]
        .as_i64()
        .unwrap();
    assert_ne!(role, copy);
    let original = assets.role_config(copy).unwrap()["original_url"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        assets.read_media(&original).unwrap(),
        ("image/png".into(), portrait)
    );
}

#[test]
fn deleting_a_role_or_sticker_only_removes_media_without_live_references() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let other = create(&assets);
    let shared = png(21);
    let personal = png(23);
    let avatar = assets
        .set_role_images(role, Some(0), None, Some((&personal, &shared)))
        .unwrap();
    let sticker = assets
        .upload_sticker(Some(other), "共享图片", &shared)
        .unwrap();
    let clip = avatar["avatar_url"].as_str().unwrap();
    let portrait = avatar["portrait_url"].as_str().unwrap();
    assert_eq!(sticker["asset_url"], clip);
    assert!(root.media(clip).exists());
    assert!(root.media(portrait).exists());
    assets.delete_role(role).unwrap();
    assert!(root.media(clip).exists());
    assert!(!root.media(portrait).exists());
    assert_eq!(assets.read_media(clip).unwrap().1, shared);
    assets
        .delete_sticker(Some(other), sticker["id"].as_i64().unwrap())
        .unwrap();
    assert!(!root.media(clip).exists());
    assert_eq!(
        db.read(&gate, &stamp, |conn| Ok(conn.query_row(
            "SELECT count(*) FROM upload_asset",
            [],
            |row| row.get::<_, i64>(0)
        )?))
        .unwrap(),
        0
    );
}

#[test]
fn cursor_is_monotonic_and_checks_legacy_and_fork_visibility() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let chapter=db.write(&gate,&stamp,|tx|{
        let chapter=tx.query_row("SELECT id FROM chat_chapter WHERE user_id='first' AND role_id=?1",[role],|r|r.get::<_,i64>(0))?;
        tx.execute("UPDATE chat_chapter SET lineage_id=NULL WHERE id=?1",[chapter])?;
        for id in [2,4,6] {
            tx.execute("INSERT INTO chat_history(id,user_id,role_id,chapter_id,message,role,channel,vector_status,
                memory_eligible,created_at,updated_at) VALUES (?1,'first',?2,?3,'合成','assistant','chat',0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                params![id,role,chapter])?;
        }
        Ok(chapter)
    }).unwrap();
    let advance = |chapter, id| {
        assets.advance_read_cursor(
            &json!({"role_id":role,"chapter_id":chapter,"last_read_history_id":id}),
        )
    };
    assert_eq!(advance(chapter, 4).unwrap()["last_read_history_id"], 4);
    assert_eq!(advance(chapter, 2).unwrap()["last_read_history_id"], 4);
    assert!(advance(chapter, 0).is_err());
    let (key, count) = db
        .read(&gate, &stamp, |tx| {
            Ok(tx.query_row(
                "SELECT min(lineage_id),count(*) FROM conversation_read_cursor",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )?)
        })
        .unwrap();
    assert_eq!((key, count), ("".into(), 1));
    let child=db.write(&gate,&stamp,|tx|{
        tx.execute("UPDATE chat_chapter SET status='archived',active_marker=NULL WHERE id=?1",[chapter])?;
        tx.execute("INSERT INTO chat_chapter(user_id,role_id,lineage_id,title,status,active_marker,parent_chapter_id,
            forked_from_history_id,created_at,updated_at) VALUES ('first',?1,'new','新世界','active','active',?2,4,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![role,chapter])?;
        Ok(tx.last_insert_rowid())
    }).unwrap();
    assert!(advance(chapter, 4).is_err());
    assert_eq!(advance(child, 4).unwrap()["lineage_id"], "new");
    assert!(advance(child, 6).is_err());
}

#[test]
fn uploaded_chat_photo_is_owned_and_can_be_encoded_for_the_provider() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let bytes = png(17);
    let saved = assets.upload_chat_photo(role, &bytes).unwrap();
    let key = saved["asset_url"].as_str().unwrap();
    assert_eq!(assets.read_media(key).unwrap(), ("image/png".into(), bytes));
    let (mime, encoded) = assets.read_chat_prompt_image(key).unwrap();
    assert_eq!(mime, "image/jpeg");
    assert_eq!(
        image::guess_format(&encoded).unwrap(),
        image::ImageFormat::Jpeg
    );

    let (other_db, other_stamp) = open(&root, &gate, "second", 2);
    let other = RoleAssets::new(&other_db, &gate, &other_stamp);
    assert!(other.read_media(key).is_err());
    assert!(assets.read_media(key).is_err());
}

#[cfg(windows)]
#[test]
fn windows_role_media_reopens_and_rejects_linked_or_damaged_files() {
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let bytes = png(17);
    let saved = assets.upload_sticker(None, "Windows fixture", &bytes).unwrap();
    let url = saved["asset_url"].as_str().unwrap();
    let path = root.media(url);
    drop(db);

    let (reopened, stamp) = open(&root, &gate, "first", 2);
    let assets = RoleAssets::new(&reopened, &gate, &stamp);
    assert_eq!(assets.read_media(url).unwrap().1, bytes);
    let outside = root.0.join("second-link");
    fs::hard_link(&path, &outside).unwrap();
    assert!(assets.read_media(url).is_err());
    assert!(assets.upload_sticker(Some(role), "Windows fixture", &bytes).is_err());
    assert_eq!(fs::read(&outside).unwrap(), bytes);
    fs::remove_file(outside).unwrap();

    let mut corrupt = bytes.clone();
    *corrupt.last_mut().unwrap() ^= 1;
    fs::write(&path, corrupt).unwrap();
    assert!(assets.read_media(url).is_err());
    fs::write(&path, &bytes).unwrap();
    assert_eq!(assets.read_media(url).unwrap().1, bytes);

    let backend = AccountScope::new("https://other.invalid", "first").unwrap();
    let other = AccountDb::open(&root.0, backend.clone()).unwrap();
    let other_stamp = SessionStamp::new(backend, 3);
    gate.activate(other_stamp.clone(), AccountStatus::Active).unwrap();
    assert!(RoleAssets::new(&other, &gate, &other_stamp).read_media(url).is_err());
    assert!(assets.read_media(url).is_err());
}

#[path = "role_assets_tests/relationships.rs"]
mod relationships;

#[test]
fn recovered_avatar_result_is_applied_only_by_current_lease_and_cancel_wins() {
    use jiff::{SignedDuration, Timestamp};
    use t2_core::{runtime::lease, storage::task_center, workshop::avatar};

    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let role = create(&assets);
    let cancelled_role = assets
        .save_role(&json!({
            "role_name": "取消测试角色", "source_work": "合成来源", "interaction_mode": "remote"
        }))
        .unwrap()["role_id"]
        .as_i64()
        .unwrap();
    let image = png_with_edge(43, 400);
    let receipt = json!({"data": [{"b64_json": STANDARD.encode(&image)}]});
    let old_time = Timestamp::now() - SignedDuration::from_mins(7);
    let ttl = SignedDuration::from_secs(60);
    let original = db
        .write(&gate, &stamp, |tx| {
            avatar::create(tx, "first", role, old_time)?;
            let claim = lease::claim(tx, "first", avatar::LANE, old_time, ttl)?.unwrap();
            avatar::open_claim(tx, "first", &claim, old_time, ttl)?;
            // This is the receipt shape saved by the previous native image worker.
            tx.execute(
                "UPDATE avatar_generation_task SET result_json=?1
                 WHERE owner_user_id='first' AND task_id=?2",
                rusqlite::params![json!({"provider_result":receipt}).to_string(),claim.key],
            )?;
            Ok(claim)
        })
        .unwrap();

    drop(db);
    let (db, stamp) = open(&root, &gate, "first", 2);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let now = Timestamp::now();
    let current = db
        .write(&gate, &stamp, |tx| {
            let claim = lease::claim(tx, "first", avatar::LANE, now, ttl)?.unwrap();
            avatar::open_claim(tx, "first", &claim, now, ttl)?;
            assert_eq!(claim.key, original.key);
            assert_eq!(
                avatar::retained_result(tx, "first", &claim.key)?,
                Some(receipt.clone())
            );
            Ok(claim)
        })
        .unwrap();
    assert!(assets
        .finish_workshop_avatar(&original, role, &image)
        .is_err());
    let applied = assets
        .finish_workshop_avatar(&current, role, &image)
        .unwrap();
    assert_eq!(
        assets.role_config(role).unwrap()["avatar_url"],
        applied["avatar_url"]
    );
    assert_eq!(assets.role_config(role).unwrap()["media_revision"], 1);

    let cancelled = db
        .write(&gate, &stamp, |tx| {
            avatar::create(tx, "first", cancelled_role, now)?;
            let claim = lease::claim(tx, "first", avatar::LANE, now, ttl)?.unwrap();
            avatar::open_claim(tx, "first", &claim, now, ttl)?;
            assert_eq!(
                task_center::avatar_item(tx, "first", &claim.key)?["can_cancel"],
                true
            );
            assert_eq!(
                avatar::cancel(tx, "first", &claim.key, now)?["state"],
                "cancelled"
            );
            assert_eq!(
                avatar::cancel(tx, "first", &claim.key, now)?["state"],
                "cancelled"
            );
            assert_eq!(
                task_center::avatar_item(tx, "first", &claim.key)?["can_cancel"],
                false
            );
            assert!(avatar::cancel(tx, "other-account", &claim.key, now).is_err());
            assert!(lease::claim(tx, "first", avatar::LANE, now + ttl, ttl)?.is_none());
            Ok(claim)
        })
        .unwrap();
    assert!(assets
        .finish_workshop_avatar(&cancelled, cancelled_role, &image)
        .is_err());
    assert!(assets.role_config(cancelled_role).unwrap()["avatar_url"].is_null());
    assert_eq!(
        assets.role_config(cancelled_role).unwrap()["media_revision"],
        0
    );
}

#[test]
fn shared_role_deletion_purges_local_replays_without_touching_other_roles() {
    use t2_core::role_assets::shared;

    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let removed = uuid::Uuid::new_v4();
    let kept = uuid::Uuid::new_v4();
    let snapshot = |id: uuid::Uuid| json!({
        "role_id": id, "name": "合成角色", "timezone": "Asia/Shanghai",
        "profile_revision": 1, "media_revision": 0, "profile": {}
    });
    db.write(&gate, &stamp, |tx| {
        shared::apply_role(tx, "first", &snapshot(removed))?;
        shared::apply_role(tx, "first", &snapshot(kept))?;
        let local = shared::local_role(tx, "first", removed)?.unwrap();
        let queued = json!({"role_id":local,"client_operation_id":"before-role-delete","user_input":"等待联网的消息"});
        shared::enqueue_text(tx, "first", &queued)?;
        assert!(assets.apply_shared_deletion(tx, removed)?);
        assert!(!assets.apply_shared_deletion(tx, removed)?);
        shared::apply_role(tx, "first", &snapshot(removed))?;
        assert!(shared::local_role(tx, "first", removed)?.is_none());
        assert!(shared::local_role(tx, "first", kept)?.is_some());
        for table in ["chat_history", "shared_chat_outbox", "shared_message_cache"] {
            assert_eq!(tx.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get::<_, i64>(0))?, 0);
        }
        Ok(())
    }).unwrap();
    assert_eq!(assets.list_shared_roles().unwrap().as_array().unwrap().len(), 1);
}

#[test]
fn shared_avatar_previews_preserve_revision_original_and_account_scope() {
    use sha2::{Digest, Sha256};
    use t2_core::role_assets::shared::{apply_role, local_role};

    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let assets = RoleAssets::new(&db, &gate, &stamp);
    let remote = Uuid::new_v4();
    let asset = Uuid::new_v4();
    let mut snapshot = json!({"role_id":remote,"name":"合成角色","timezone":"Asia/Taipei",
        "profile_revision":1,"media_revision":6,"archived_at":null,"avatar_asset_id":asset,"profile":{}});
    let apply = |snapshot: &Value| {
        db.write(&gate, &stamp, |tx| {
            apply_role(tx, "first", snapshot)?;
            Ok(local_role(tx, "first", remote)?.unwrap())
        })
        .unwrap()
    };
    let role = apply(&snapshot);
    let portrait = png(31);
    let thumbnail = png(32);
    let original = png(33);
    let portrait_hash = format!("{:x}", Sha256::digest(&portrait));
    let thumbnail_hash = format!("{:x}", Sha256::digest(&thumbnail));
    let original_hash = format!("{:x}", Sha256::digest(&original));
    let pair = [
        (portrait.as_slice(), portrait_hash.as_str(), "image/png"),
        (thumbnail.as_slice(), thumbnail_hash.as_str(), "image/png"),
    ];

    let urls = assets.shared_avatar_previews(role, asset).unwrap();
    assert!(urls.portrait.is_none() && urls.thumbnail.is_none());
    let mut invalid = pair;
    invalid[1].1 = &portrait_hash;
    assert!(assets.cache_shared_media_pair(role, asset, invalid).is_err());
    let urls = assets.shared_avatar_previews(role, asset).unwrap();
    assert!(urls.portrait.is_none() && urls.thumbnail.is_none());

    let original_url = assets
        .cache_shared_avatar_original(role, asset, &original, &original_hash, "image/png")
        .unwrap();
    assets.cache_shared_media_pair(role, asset, pair).unwrap();
    let urls = assets.shared_avatar_previews(role, asset).unwrap();
    assert_eq!(assets.read_media(&urls.portrait.unwrap()).unwrap().1, portrait);
    assert_eq!(assets.read_media(&urls.thumbnail.unwrap()).unwrap().1, thumbnail);
    assert_eq!(assets.read_media(&original_url).unwrap().1, original);
    assert_eq!(assets.shared_avatar_original(role, asset).unwrap(), Some(original_url));
    assert_eq!(assets.role_config(role).unwrap()["media_revision"], 6);

    let next_asset = Uuid::new_v4();
    snapshot["avatar_asset_id"] = json!(next_asset);
    snapshot["media_revision"] = json!(7);
    assert_eq!(apply(&snapshot), role);
    assert!(matches!(
        assets.cache_shared_media_pair(role, asset, pair),
        Err(T2Error::LocalRoleConflict)
    ));
    assert!(assets.shared_avatar_original(role, asset).unwrap().is_none());
    let urls = assets.shared_avatar_previews(role, next_asset).unwrap();
    assert!(urls.portrait.is_none() && urls.thumbnail.is_none());
    assert_eq!(assets.role_config(role).unwrap()["media_revision"], 7);

    let (second, stamp_two) = open(&root, &gate, "second", 2);
    let other = RoleAssets::new(&second, &gate, &stamp_two);
    assert!(matches!(
        assets.shared_avatar_previews(role, next_asset),
        Err(T2Error::LocalSessionChanged)
    ));
    assert!(other.shared_avatar_previews(role, next_asset).is_err());
}

#[test]
fn shared_rules_card_and_workshop() {
    use t2_core::role_assets::shared::workshop_registration;
    let baseline = card();
    let mut results = Vec::new();
    for (field, limit) in [("background", 4000), ("appearance", 4000),
                            ("world_setting", 4000), ("speech_pattern", 3000), ("extra_rules", 2500)] {
        for count in [0, limit - 1, limit, limit + 1] {
            let mut input = baseline.clone();
            input["profile"][field] = json!("角".repeat(count));
            let projected = prepare_shared_card(&serde_json::to_vec(&input).unwrap(), "preview");
            assert_eq!(projected.is_ok(), count <= limit, "{field}:{count}");
            if let Ok((header, payload, None)) = projected {
                assert_eq!(header["initial_memory_count"], 1);
                assert_eq!(payload["profile"][field], input["profile"][field]);
                assert_eq!(payload["profile"]["summaries"][field], "角".repeat(count.min(120)));
                assert_eq!(payload["initial_memories"][0]["source_id"], "card-seed-0");
            }
            results.push(count <= limit);
        }
    }
    for count in [0, 1, 8, 9, 12, 13] {
        let memories: Vec<_> = (0..count)
            .map(|id| json!({"id":format!("seed-{id:02}"),"content":"独立记忆"}))
            .collect();
        let input = json!({"name":"角色","source_work":"作品","creation_token":"shared-rules",
            "profile":{"background":"背景","speech_pattern":"谈吐","world_setting":"世界","extra_rules":"约定"},
            "selected_memories":memories});
        let projected = workshop_registration("owner-a", &input);
        assert_eq!(projected.is_ok(), count <= 12);
        if let Ok(data) = projected {
            assert_eq!(data["initial_memories"].as_array().unwrap().len(), count);
            assert_eq!(data["profile"].as_object().unwrap().len(), 11);
            assert_ne!(data["role_id"], workshop_registration("owner-b", &input).unwrap()["role_id"]);
        }
        results.push(count <= 12);
    }
    println!("SHARED_RULES client-role-card: {}", json!(results));
}

#[test]
fn shared_rules_sqlite_gallery_and_original_replay() {
    use t2_core::role_assets::shared;
    let root = Data::new();
    let gate = AccountGate::default();
    let (db, stamp) = open(&root, &gate, "first", 1);
    let remote = Uuid::from_u128(80);
    db.write(&gate, &stamp, |tx| {
        shared::apply_role(tx, "first", &json!({
            "role_id":remote, "name":"角色", "timezone":"Asia/Taipei",
            "profile_revision":1, "media_revision":0, "profile":{},
        }))?;
        let role = shared::local_role(tx, "first", remote)?.unwrap();
        let mut results = Vec::new();
        for len in 0..=10 {
            for duplicate in [false, true] {
                let mut ids: Vec<_> = (1..=len).map(Uuid::from_u128).collect();
                if duplicate && len >= 2 {
                    ids[len as usize - 1] = ids[0];
                }
                let input = json!({"role_id":role,"client_operation_id":format!("gallery-{len}-{duplicate}"),
                    "parts":[{"type":"photo","attachment_ids":ids,"caption":"  说明  "}]});
                let queued = shared::enqueue_text(tx, "first", &input);
                let accepted = (1..=9).contains(&len) && !(duplicate && len >= 2);
                assert_eq!(queued.is_ok(), accepted);
                if let Ok((row, _, request, true)) = queued {
                    assert!(!shared::enqueue_text(tx, "first", &input)?.3);
                    let payload: String = tx.query_row(
                        "SELECT payload_json FROM shared_chat_outbox WHERE id=?1 AND request_id=?2",
                        params![row,request.to_string()], |row| row.get(0),
                    )?;
                    let payload: Value = serde_json::from_str(&payload)?;
                    assert_eq!(payload["parts"][0]["attachment_ids"], json!(ids));
                    assert_eq!(payload["parts"][0]["caption"], "说明");
                }
                assert!(shared::enqueue_text(tx, "second", &input).is_err());
                results.push(accepted);
            }
        }
        println!("SHARED_RULES client-sqlite-gallery: {}", json!(results));
        Ok(())
    }).unwrap();
}
