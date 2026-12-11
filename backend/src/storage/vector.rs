use std::cmp::Ordering;
use std::collections::BinaryHeap;

pub use t2_rules::search::{cosine_similarity, dot_product, l2_norm};

/// Normalizes a vector in-place to have unit L2 norm.
pub fn normalize_vector(vec: &mut [f32]) {
    let norm = l2_norm(vec);
    if norm > 0.0 && norm.is_finite() {
        let inv = 1.0 / norm;
        for val in vec.iter_mut() {
            *val *= inv;
        }
    }
}

/// Returns a new vector normalized to unit L2 norm.
pub fn normalized_vector(vec: &[f32]) -> Vec<f32> {
    let mut copy = vec.to_vec();
    normalize_vector(&mut copy);
    copy
}

/// Helper struct for min-heap bounded Top-K selection.
#[derive(Debug, Clone)]
struct ScoredCandidate<T> {
    pub score: f32,
    pub item: T,
}

impl<T> PartialEq for ScoredCandidate<T> {
    fn eq(&self, other: &Self) -> bool {
        self.score == other.score
    }
}

impl<T> Eq for ScoredCandidate<T> {}

impl<T> PartialOrd for ScoredCandidate<T> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl<T> Ord for ScoredCandidate<T> {
    fn cmp(&self, other: &Self) -> Ordering {
        // Reverse ordering so BinaryHeap acts as a min-heap
        other
            .score
            .partial_cmp(&self.score)
            .unwrap_or(Ordering::Equal)
    }
}

/// Selects Top-K highest scored items from candidates using unnormalized cosine similarity.
/// Non-finite scores, non-finite vectors, and dimension mismatches are skipped.
pub fn select_top_k_cosine<'a, T: Clone>(
    candidates: impl IntoIterator<Item = (T, &'a [f32])>,
    query: &[f32],
    k: usize,
) -> Vec<(T, f32)> {
    if k == 0 {
        return Vec::new();
    }
    let cosine = t2_rules::search::CosineQuery::new(query);
    select_top_k(candidates, query, k, |candidate| cosine.score(candidate))
}

/// Selects Top-K highest scored items from candidates using pre-normalized dot product.
/// Non-finite scores, non-finite vectors, and dimension mismatches are skipped.
pub fn select_top_k_dot_product<'a, T: Clone>(
    candidates: impl IntoIterator<Item = (T, &'a [f32])>,
    unit_query: &[f32],
    k: usize,
) -> Vec<(T, f32)> {
    select_top_k(candidates, unit_query, k, |candidate| {
        dot_product(unit_query, candidate)
    })
}

fn select_top_k<'a, T>(
    candidates: impl IntoIterator<Item = (T, &'a [f32])>,
    query: &[f32],
    k: usize,
    similarity: impl Fn(&[f32]) -> f32,
) -> Vec<(T, f32)> {
    if k == 0 || query.is_empty() || query.iter().any(|v| !v.is_finite()) {
        return Vec::new();
    }
    let iter = candidates.into_iter();
    let (lower, upper) = iter.size_hint();
    let est = upper.unwrap_or(lower);
    let heap_cap = k.saturating_add(1).min(est.saturating_add(1)).min(65_536);
    let mut heap: BinaryHeap<ScoredCandidate<T>> = BinaryHeap::with_capacity(heap_cap);

    for (item, emb) in iter {
        if emb.len() != query.len() || emb.iter().any(|v| !v.is_finite()) {
            continue;
        }
        let score = similarity(emb);
        if !score.is_finite() {
            continue;
        }
        if heap.len() < k {
            heap.push(ScoredCandidate { score, item });
        } else if let Some(min) = heap.peek() {
            if score > min.score {
                heap.pop();
                heap.push(ScoredCandidate { score, item });
            }
        }
    }

    let mut results: Vec<(T, f32)> = heap.into_iter().map(|sc| (sc.item, sc.score)).collect();
    results.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(Ordering::Equal));
    results
}
