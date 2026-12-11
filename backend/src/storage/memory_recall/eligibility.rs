use super::*;

impl<'a> Eligibility<'a> {
    pub(super) fn new(conn: &'a Connection, scope: RecallScope<'a>) -> DomainResult<Option<Self>> {
        Self::read(conn, scope, false)
    }

    pub(super) fn read(
        conn: &'a Connection,
        scope: RecallScope<'a>,
        include_archived: bool,
    ) -> DomainResult<Option<Self>> {
        let mut chapter = conn.query_row(
            "SELECT c.id FROM chat_chapter c JOIN role_character r ON r.owner_user_id=c.user_id AND r.role_id=c.role_id
             WHERE c.user_id=?1 AND c.role_id=?2 AND c.lineage_id=?3 AND c.status='active'
               AND c.active_marker='active' AND (?4 OR r.archived_at IS NULL)",
            params![scope.owner,scope.role_id,scope.lineage_id,include_archived], |r|r.get::<_,i64>(0)).optional()?;
        let mut chapters = Vec::new();
        let mut cutoff: Option<i64> = None;
        while let Some(id) = chapter {
            if chapters.len() >= 32 || chapters.iter().any(|(previous, _)| *previous == id) {
                return Ok(None);
            }
            let Some((parent,fork)) = conn.query_row(
                "SELECT parent_chapter_id,forked_from_history_id FROM chat_chapter WHERE id=?1 AND user_id=?2 AND role_id=?3",
                params![id,scope.owner,scope.role_id], |r|Ok((r.get::<_,Option<i64>>(0)?,r.get::<_,Option<i64>>(1)?))).optional()?
                else {return Ok(None);};
            chapters.push((id, cutoff));
            cutoff = match (cutoff, fork) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            chapter = parent.filter(|_| fork.is_some());
        }
        if chapters.is_empty() {
            return Ok(None);
        }
        let mut stmt = conn.prepare("SELECT semantic_fingerprint,source_history_ids,source_memory_ids,suppression_identities
            FROM memory_tombstone WHERE owner_user_id=?1 AND role_id=?2")?;
        let rows = stmt.query_map(params![scope.owner, scope.role_id], |r| {
            let identities = json_value(r.get(3)?, json!([]));
            let history_ids = ids(r.get(1)?);
            let memory_ids = ids(r.get(2)?);
            let (Some(identities), Some(history_ids), Some(memory_ids)) =
                (identities, history_ids, memory_ids)
            else {
                return Ok(None);
            };
            let identities = match identities {
                Value::Array(items) => items,
                Value::Null => Vec::new(),
                _ => return Ok(None),
            };
            Ok(Some((
                r.get::<_, String>(0)?,
                history_ids,
                memory_ids,
                identities,
            )))
        })?;
        let mut tombstones = ForgottenMemories::default();
        for row in rows {
            let Some((fingerprint, history, memories, identities)) = row? else {
                return Ok(None);
            };
            tombstones.fingerprints.insert(fingerprint);
            tombstones.history_ids.extend(history);
            tombstones.memory_ids.extend(memories);
            for identity in &identities {
                tombstones.add_identity(identity);
            }
        }
        let romantic_allowed = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM bond WHERE user_id=?1 AND character_id=?2
                AND lineage_id=?3 AND relationship_track='romantic' AND allow_intimate_relationship=1)",
            scoped_query(scope), |row| row.get(0),
        )?;
        Ok(Some(Self {
            romantic_allowed,
            conn,
            scope,
            chapters,
            tombstones,
        }))
    }

    pub(super) fn history_eligible(&self, id: i64) -> DomainResult<bool> {
        let chapter = self
            .conn
            .query_row(
                concat!(
                    "SELECT h.chapter_id FROM chat_history h
                    WHERE h.id=?1 AND h.user_id=?2 AND h.role_id=?3 AND h.memory_eligible=1 AND ",
                    include_str!("history_source.sql")
                ),
                params![id, self.scope.owner, self.scope.role_id],
                |r| r.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
        Ok(self
            .chapters
            .iter()
            .any(|(branch, cutoff)| chapter == Some(*branch) && cutoff.is_none_or(|end| id <= end)))
    }

    /// Both callers constrain the query to the active chapter, whose history has no fork cutoff.
    pub(super) fn visible_messages(
        &self,
        query: &mut rusqlite::Statement<'_>,
        params: impl rusqlite::Params,
        limit: usize,
    ) -> DomainResult<Vec<Value>> {
        let mut rows = query.query(params)?;
        let mut messages = Vec::new();
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            if row.get::<_, Option<bool>>(3)? != Some(true)
                || self.tombstones.history_ids.contains(&id)
            {
                continue;
            }
            let text: String = row.get(2)?;
            if self.romantic_allowed || !asserts_romantic_relationship(&text) {
                messages.push(json!({"id": id, "role": row.get::<_, String>(1)?, "text": text}));
                if messages.len() == limit {
                    break;
                }
            }
        }
        Ok(messages)
    }

    pub(super) fn record(&self, id: i64) -> DomainResult<Option<Record>> {
        self.resolve(id, 4, &mut HashSet::new())
    }

    pub(super) fn resolve(
        &self,
        id: i64,
        remaining: usize,
        stack: &mut HashSet<i64>,
    ) -> DomainResult<Option<Record>> {
        if remaining == 0 || !stack.insert(id) {
            return Ok(None);
        }
        let result = self.resolve_inner(id, remaining, stack);
        stack.remove(&id);
        result
    }

    fn resolve_inner(
        &self,
        id: i64,
        remaining: usize,
        stack: &mut HashSet<i64>,
    ) -> DomainResult<Option<Record>> {
        let Some(record) = load(self.conn, self.scope, id)? else {
            return Ok(None);
        };
        if !self.romantic_allowed
            && [
                record.title.as_deref().unwrap_or(""),
                record.summary.as_deref().unwrap_or(""),
                &record.fact.text,
            ]
            .into_iter()
            .any(asserts_romantic_relationship)
        {
            return Ok(None);
        }
        if self.tombstones.matches(&record, self.scope) {
            return Ok(None);
        }
        for history in &record.history_ids {
            if !self.history_eligible(*history)? {
                return Ok(None);
            }
        }
        let mut checked = HashSet::new();
        for revision in &record.revision_ids {
            let source = self.conn.query_row(
                "SELECT memory_record_id FROM memory_revision WHERE revision_id=?1 AND owner_user_id=?2 AND role_id=?3 AND lineage_id=?4",
                params![revision,self.scope.owner,self.scope.role_id,self.scope.lineage_id], |r|r.get::<_,i64>(0)).optional()?;
            let Some(source) = source else {
                return Ok(None);
            };
            let Some(parent) = self.resolve(source, remaining - 1, stack)? else {
                return Ok(None);
            };
            if parent.fact.revision_id != *revision {
                return Ok(None);
            }
            checked.insert(source);
        }
        for source in &record.memory_ids {
            if !checked.contains(source) && self.resolve(*source, remaining - 1, stack)?.is_none() {
                return Ok(None);
            }
        }
        let life = &record.metadata["life_activity"]["node_id"];
        if !life.is_null() {
            let Some(node) = life.as_i64().or_else(|| life.as_str()?.parse().ok()) else {
                return Ok(None);
            };
            let committed: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM role_life_node WHERE id=?1 AND user_id=?2 AND role_id=?3 AND lineage_id=?4
                  AND status='committed' AND invalidated_at IS NULL)",
                params![node,self.scope.owner,self.scope.role_id,self.scope.lineage_id],|r|r.get(0))?;
            if !committed {
                return Ok(None);
            }
        }
        if record.seed
            || !record.history_ids.is_empty()
            || !checked.is_empty()
            || !record.memory_ids.is_empty()
            || !life.is_null()
        {
            Ok(Some(record))
        } else {
            Ok(None)
        }
    }
}

pub(super) fn correction_records(eligibility: &Eligibility<'_>) -> DomainResult<Vec<Record>> {
    let mut stmt = eligibility.conn.prepare(
        "SELECT id FROM memory_record
         WHERE user_id=?1 AND role_id=?2 AND lineage_id=?3 AND is_archived=0 AND validity_status='active'
           AND json_type(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE NULL END,'$.user_confirmed_fact')='true'
         ORDER BY updated_at DESC,id DESC",
    )?;
    let rows = stmt.query_map(scoped_query(eligibility.scope), |row| row.get(0))?;
    let mut facts = Vec::new();
    for id in rows {
        if let Some(record) = eligibility.record(id?)? {
            facts.push(record);
        }
    }
    Ok(facts)
}

pub(super) fn correction_histories(corrections: &[Record]) -> HashSet<i64> {
    corrections
        .iter()
        .flat_map(|correction| {
            correction.history_ids.iter().copied().chain(
                correction.metadata["superseded_correction_history_ids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|item| item.as_i64().or_else(|| item.as_str()?.parse().ok())),
            )
        })
        .collect()
}

pub(super) fn conflicts_with_correction(record: &Record, histories: &HashSet<i64>) -> bool {
    !record.fact.is_correction && record.history_ids.iter().any(|id| histories.contains(id))
}
