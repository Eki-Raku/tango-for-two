//! Validate stored memory and its sources before exposing facts to local readers.
use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::DomainResult;

mod unicode15;

const MAX_CANDIDATES: usize = 32;
const MAX_CORRECTIONS: usize = 12;

#[derive(Clone, Copy)]
pub struct RecallScope<'a> {
    pub owner: &'a str,
    pub role_id: i64,
    pub lineage_id: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecallCandidate {
    pub id: i64,
    pub revision_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecallFact {
    pub id: i64,
    pub revision_id: String,
    pub text: String,
    pub is_correction: bool,
    pub semantics: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecallMode {
    #[default]
    Hybrid,
    FullText,
    Semantic,
}

impl RecallMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hybrid => "hybrid",
            Self::FullText => "full_text",
            Self::Semantic => "semantic",
        }
    }
}

struct Record {
    fact: RecallFact,
    memory_type: String,
    seed: bool,
    history_ids: Vec<i64>,
    memory_ids: Vec<i64>,
    revision_ids: Vec<String>,
    metadata: Value,
    title: Option<String>,
    summary: Option<String>,
    key: String,
}

fn scoped_query(scope: RecallScope<'_>) -> impl rusqlite::Params + '_ {
    (scope.owner, scope.role_id, scope.lineage_id)
}

fn json_value(raw: Option<String>, fallback: Value) -> Option<Value> {
    match raw {
        Some(raw) => serde_json::from_str(&raw).ok(),
        None => Some(fallback),
    }
}

fn ids(raw: Option<String>) -> Option<Vec<i64>> {
    let value = json_value(raw, json!([]))?;
    let Some(values) = value.as_array() else {
        return value.is_null().then(Vec::new);
    };
    values
        .iter()
        .map(|v| {
            v.as_i64()
                .or_else(|| v.as_str()?.parse().ok())
                .filter(|id| *id > 0)
        })
        .collect()
}

fn revisions(raw: Option<String>) -> Option<Vec<String>> {
    let value = json_value(raw, json!([]))?;
    let Some(values) = value.as_array() else {
        return value.is_null().then(Vec::new);
    };
    values
        .iter()
        .map(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned))
        .collect()
}

fn semantics(kind: &str, perspective: &str, seed: bool, metadata: &Value) -> String {
    if metadata["evidence_scope"] == "chat_utterance" {
        return "角色曾说过的表达事件，只证明说过，正文不是事实证明。".into();
    }
    if seed || (kind == "role_self" && perspective != "role") {
        return "角色设定，并非刚发生的共同经历。".into();
    }
    if kind == "role_self" {
        return "角色自己的经历，用户不在场。".into();
    }
    let subject = match perspective {
        "user" => "用户",
        "role" => "角色独自",
        "shared" => "共同",
        "relationship" => "关系",
        _ => "未明确参与者",
    };
    let guidance = match kind {
        "goal" | "commitment" => "计划或承诺，没有完成结果就不能当作已完成经历。",
        "fact" | "shared_narrative" | "relationship_episode" | "emotional_event" => {
            "来源记录，只确认来源所述内容，不补造参与者或执行结果。"
        }
        "preference" => "偏好理解，可被当前明确更正。",
        _ => "理解或回顾，保留不确定性。",
    };
    format!("{subject}{guidance}")
}

fn load(conn: &Connection, scope: RecallScope<'_>, id: i64) -> DomainResult<Option<Record>> {
    load_record(conn, scope, id, false)
}

fn load_record(
    conn: &Connection,
    scope: RecallScope<'_>,
    id: i64,
    include_inactive: bool,
) -> DomainResult<Option<Record>> {
    let record = conn.query_row(
        "SELECT r.current_revision_id,v.content,r.memory_kind,r.perspective,r.memory_type,
                r.is_seed,r.source_history_ids,r.source_memory_ids,
                v.source_history_ids,v.source_memory_revision_ids,r.metadata_json,r.title,r.summary,r.memory_key
         FROM memory_record r JOIN memory_revision v ON v.revision_id=r.current_revision_id
         AND v.memory_record_id=r.id AND v.revision_no=r.current_revision_no
         AND v.owner_user_id=r.user_id AND v.role_id=r.role_id AND v.lineage_id=r.lineage_id
         WHERE r.user_id=?1 AND r.role_id=?2 AND r.lineage_id=?3 AND r.id=?4
           AND r.validity_status!='forgotten'
           AND (?5 OR (r.is_archived=0 AND r.validity_status='active' AND v.validity_status='active'
           AND r.memory_type IN ('short_term','long_term','diary')
           AND (r.valid_from IS NULL OR r.valid_from<=unixepoch('now','subsec'))
           AND (r.expires_at IS NULL OR r.expires_at>=unixepoch('now','subsec'))
           AND (v.valid_from IS NULL OR v.valid_from<=unixepoch('now','subsec'))
           AND (v.valid_to IS NULL OR v.valid_to>=unixepoch('now','subsec'))))",
        params![scope.owner,scope.role_id,scope.lineage_id,id,include_inactive],
        |row| {
            let metadata = json_value(row.get(10)?,json!({}));
            let history = ids(row.get(6)?);
            let revision_history = ids(row.get(8)?);
            let dependencies = ids(row.get(7)?);
            let revision_ids = revisions(row.get(9)?);
            let (Some(metadata),Some(mut history_ids),Some(revision_history),Some(memory_ids),Some(revision_ids)) =
                (metadata,history,revision_history,dependencies,revision_ids) else { return Ok(None); };
            if !metadata.is_object() && !metadata.is_null() {
                return Ok(None);
            }
            history_ids.extend(revision_history);
            let mut seen = HashSet::new();
            history_ids.retain(|id| seen.insert(*id));
            let is_correction = metadata["user_confirmed_fact"] == true;
            let text: String = row.get(1)?;
            if !include_inactive && (text.trim().is_empty()
                || ["forgotten_by_user","continuity_hidden","user_marked_incorrect","superseded_by_correction"]
                    .iter().any(|key| metadata.get(*key).is_some_and(|v| !v.is_null() && v != false))) {
                return Ok(None);
            }
            let kind: String = row.get(2)?;
            let perspective: String = row.get(3)?;
            let seed = row.get(5)?;
            let semantics = semantics(&kind, &perspective, seed, &metadata);
            Ok(Some(Record{
                fact:RecallFact{id, revision_id:row.get(0)?, text,is_correction,semantics},
                memory_type:row.get(4)?,
                seed, history_ids,memory_ids,revision_ids,metadata,title:row.get(11)?,
                summary:row.get(12)?,key:row.get(13)?,
            }))
        },
    ).optional()?;
    Ok(record.flatten())
}

#[derive(Default)]
struct ForgottenMemories {
    fingerprints: HashSet<String>,
    history_ids: HashSet<i64>,
    memory_ids: HashSet<i64>,
    full_hashes: HashSet<String>,
    preferences: HashSet<[String; 4]>,
}

fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn primary(record: &Record) -> &str {
    [
        &*record.fact.text,
        record.summary.as_deref().unwrap_or(""),
        record.title.as_deref().unwrap_or(""),
        &*record.key,
    ]
    .into_iter()
    .find(|v| !v.trim().is_empty())
    .unwrap_or_default()
}

fn canonical_text(record: &Record) -> String {
    unicode15::casefold(primary(record))
        .split(unicode15::is_whitespace)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn suppression_tokens(canonical: &str, scope: RecallScope<'_>) -> (String, Option<[String; 4]>) {
    static PREFERENCE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"^(我们|你们|他们|她们|它们|我|你|他|她|它)\s*",
            r"(?:特别|非常|很|十分|最|比较|相当|格外|挺)?\s*",
            r"(并没有|并不是|不怎么|从来不|并不|没有|不再|不太|并未|不|未)?\s*",
            r"(?:特别|非常|很|十分|比较|相当|格外|挺)?\s*",
            r"(?:喜欢|喜爱|钟爱|钟情|热爱)\s*([^。！？?!；;，,：:]+)$",
        ))
        .expect("valid preference pattern")
    });
    let scoped = |token: String| digest(&format!("{}:{}:{token}", scope.owner, scope.role_id));
    let full = scoped(format!("full:{canonical}"));
    let slots = (|| {
        let text = canonical.trim_end_matches(['。', '！', '!', '？', '?', '.']);
        let parsed = PREFERENCE.captures(text)?;
        let subject = parsed.get(1)?.as_str();
        let polarity = if parsed.get(2).is_some() {
            "negative"
        } else {
            "affirmative"
        };
        let object = parsed.get(3)?.as_str().trim();
        if object.is_empty() || !object.chars().any(unicode15::is_alphanumeric) {
            return None;
        }
        let normalized = ["在下雨天", "下雨天", "在雨天", "雨天里", "雨天"]
            .into_iter()
            .find_map(|prefix| object.strip_prefix(prefix))
            .and_then(|rest| {
                ["饮用", "饮", "喝"]
                    .into_iter()
                    .find_map(|verb| rest.trim().strip_prefix(verb))
            })
            .map(str::trim)
            .filter(|drink| !drink.is_empty() && *drink != "料")
            .map(|drink| format!("雨天喝{drink}"));
        let object = normalized.as_deref().unwrap_or(object);
        Some(
            [
                ("subject", subject),
                ("polarity", polarity),
                ("predicate", "喜欢"),
                ("object", object),
            ]
            .map(|(field, value)| scoped(format!("v2:{field}:{value}"))),
        )
    })();
    (full, slots)
}

impl ForgottenMemories {
    fn add_identity(&mut self, identity: &Value) {
        if let Some(full) = identity["full_hash"].as_str() {
            self.full_hashes.insert(full.to_owned());
        }
        if identity["kind"] != "source_free_semantic_v2" {
            return;
        }
        let fields = [
            "subject_hash",
            "polarity_hash",
            "predicate_hash",
            "object_hash",
        ];
        if let [Some(subject), Some(polarity), Some(predicate), Some(object)] =
            fields.map(|field| identity[field].as_str())
        {
            // The four hashes must belong to the same stored statement.
            self.preferences
                .insert([subject, polarity, predicate, object].map(str::to_owned));
        }
    }

    fn matches(&self, record: &Record, scope: RecallScope<'_>) -> bool {
        if self.memory_ids.contains(&record.fact.id)
            || record
                .history_ids
                .iter()
                .any(|id| self.history_ids.contains(id))
            || record
                .memory_ids
                .iter()
                .any(|id| self.memory_ids.contains(id))
        {
            return true;
        }
        if self.fingerprints.is_empty() {
            return false;
        }
        let content = canonical_text(record);
        let fingerprint = digest(&json!({"content":content,"scope":{"owner_user_id":scope.owner,"role_id":scope.role_id}}).to_string());
        if self.fingerprints.contains(&fingerprint) {
            return true;
        }
        if self.full_hashes.is_empty() && self.preferences.is_empty() {
            return false;
        }
        let (full, slots) = suppression_tokens(&content, scope);
        self.full_hashes.contains(&full)
            || slots.is_some_and(|parts| self.preferences.contains(&parts))
    }
}

pub(crate) fn asserts_romantic_relationship(text: &str) -> bool {
    static PATTERNS: std::sync::LazyLock<Vec<regex::Regex>> = std::sync::LazyLock::new(|| {
        [
            r"(?:我们|咱们)\s*(?:已经|早已|正式)?\s*(?:是|成为(?:了)?)\s*(?:彼此的)?(?:恋人|情侣|伴侣)",
            r"(?:我们|咱们)\s*(?:(?:已经|已|早已|正式)\s*)?(?:(?:认真|明确)\s*)?(?:确认|确定|认定)\s*(?:彼此(?:的)?\s*)?(?:是|成为(?:了)?)\s*(?:彼此的)?(?:恋人|情侣|伴侣)",
            r"(?:我们|咱们)\s*(?:正在|在)\s*谈恋爱",
            r"你是我的(?:恋人|伴侣)",
            r"(?:作为|身为|我是|你是|成为|叫我|叫你|称呼你为|称呼我为)\s*(?:你|我|彼此)?的?\s*(?:男朋友|女朋友|老公|老婆|恋人|情侣|爱人|宝贝)",
            r"(?:我们|咱们|彼此|与你)\s*(?:正|仍|还|处于|正处于|在)?\s*(?:热恋|恋爱关系)",
            r"(?:恋人|情侣|恋爱)(?:之间的)?(?:默契|爱称|身份|约定)",
            r"(?i)\bwe\s+(?:are|are\s+now|became)\s+(?:lovers?|partners?)\b",
            r"(?i)\byou\s+are\s+my\s+(?:lover|partner)\b",
        ].into_iter().map(|pattern| regex::Regex::new(pattern).expect("valid relationship pattern")).collect()
    });
    PATTERNS.iter().any(|pattern| {
        pattern.find_iter(text).any(|matched| {
            let preceding = &text[..matched.start()];
            let start = preceding.char_indices().rev().nth(15).map_or(0, |(i, _)| i);
            !["不", "未", "非", "自动意味着"]
                .iter()
                .any(|marker| preceding[start..].contains(marker))
        })
    })
}

struct Eligibility<'a> {
    conn: &'a Connection,
    scope: RecallScope<'a>,
    chapters: Vec<(i64, Option<i64>)>,
    tombstones: ForgottenMemories,
    romantic_allowed: bool,
}

#[cfg(test)]
mod tests;

mod eligibility;
use eligibility::{conflicts_with_correction, correction_histories, correction_records};
mod selection;
pub use selection::compile_recall;
mod sources;
pub use sources::{diary_sources, source_memory_page, source_message_page};
pub(crate) use sources::is_current_source;
mod views;
pub(crate) use views::trace_memory_state;
pub use views::{consolidation_sources, memory_dashboard, memory_history, memory_provenance};
mod mutations;
pub use mutations::{correct_memory, forget_memory, set_memory_control};
