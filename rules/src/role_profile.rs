//! Fields and size limits shared by local role editing and account role publication.

pub const PROFILE_TEXT: [(&str, usize); 5] = [
    ("background", 4_000),
    ("appearance", 4_000),
    ("speech_pattern", 3_000),
    ("world_setting", 4_000),
    ("extra_rules", 2_500),
];
pub const CARD_PROFILE_METADATA: [&str; 6] = [
    "source_work",
    "role_name_en",
    "interaction_mode",
    "summaries",
    "base_values",
    "tags",
];
pub const PROFILE_SUMMARY_LIMIT: usize = 200;
pub const ROLE_SHORT_TEXT_LIMIT: usize = 120;
pub const CARD_NAME_LIMIT: usize = 50;
pub const CARD_TAG_LIMIT: usize = 10;
pub const TAG_LENGTH_LIMIT: usize = 80;
pub const MEMORY_LIMIT: usize = 12;
pub const MEMORY_TITLE_LIMIT: usize = 128;
pub const MEMORY_CONTENT_LIMIT: usize = 4_000;
pub const MEMORY_TAG_LIMIT: usize = 8;

pub fn profile_text_limit(key: &str) -> Option<usize> {
    PROFILE_TEXT
        .iter()
        .find(|(name, _)| *name == key)
        .map(|(_, limit)| *limit)
}
