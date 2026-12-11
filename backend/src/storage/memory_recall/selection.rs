use super::*;

/// Revalidate candidate references under the caller's read or write snapshot.
/// Relevant corrections precede recent corrections and non-conflicting context.
pub fn compile_recall(
    conn: &Connection,
    scope: RecallScope<'_>,
    candidates: &[RecallCandidate],
    limit: usize,
) -> DomainResult<Vec<RecallFact>> {
    let Some(eligibility) = Eligibility::new(conn, scope)? else {
        return Ok(Vec::new());
    };
    let corrections = correction_records(&eligibility)?;
    let histories = correction_histories(&corrections);
    let mut selected_corrections = Vec::new();
    let mut ordinary = Vec::new();
    let mut seen = HashSet::new();
    for candidate in candidates.iter().take(MAX_CANDIDATES) {
        if let Some(record) = eligibility.record(candidate.id)? {
            if record.fact.revision_id == candidate.revision_id
                && !conflicts_with_correction(&record, &histories)
                && seen.insert(candidate.id)
            {
                if record.fact.is_correction {
                    if selected_corrections.len() < MAX_CORRECTIONS {
                        selected_corrections.push(record.fact);
                    }
                } else if ordinary.len() < limit.min(MAX_CANDIDATES) {
                    ordinary.push(record.fact);
                }
            }
        }
    }
    let remaining = MAX_CORRECTIONS - selected_corrections.len();
    selected_corrections.extend(
        corrections
            .into_iter()
            .filter(|record| !seen.contains(&record.fact.id))
            .take(remaining)
            .map(|record| record.fact),
    );
    Ok(selected_corrections.into_iter().chain(ordinary).collect())
}
