/// Matches the CJK ranges indexed by the conversation search:
/// - CJK Unified Ideographs Extension A (`\u{3400}`..=`\u{4DBF}`)
/// - CJK Unified Ideographs (`\u{4E00}`..=`\u{9FFF}`)
#[inline]
pub fn is_cjk_char(ch: char) -> bool {
    matches!(ch, '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}')
}

/// Every character in CJK Extension A or CJK Unified is padded with spaces before and after.
pub fn cjk_unigram_tokenize(input: &str) -> String {
    let mut output = String::with_capacity(input.len() * 3);
    for ch in input.chars() {
        if is_cjk_char(ch) {
            output.push(' ');
            output.push(ch);
            output.push(' ');
        } else {
            output.push(ch);
        }
    }
    output
}

/// Dot product of two vectors of equal dimension.
#[inline]
pub fn dot_product(a: &[f32], b: &[f32]) -> f32 {
    let len = a.len().min(b.len());
    let mut sum = 0.0f32;
    for i in 0..len {
        sum += a[i] * b[i];
    }
    sum
}

/// Computes Euclidean L2 norm of a vector.
#[inline]
pub fn l2_norm(vec: &[f32]) -> f32 {
    dot_product(vec, vec).sqrt()
}

/// Computes the cosine similarity between two arbitrary vectors.
/// Returns 0.0 if dimensions mismatch, either vector has a zero norm, or any value is non-finite.
/// Clamps result to `[-1.0, 1.0]` to guard against IEEE-754 floating-point drift.
#[inline]
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    CosineQuery::new(a).score(b)
}

/// A query norm is constant for all candidates in one recall or ranking operation.
pub struct CosineQuery<'a> {
    values: &'a [f32],
    norm: f32,
}

impl<'a> CosineQuery<'a> {
    pub fn new(values: &'a [f32]) -> Self {
        Self {
            values,
            norm: l2_norm(values),
        }
    }

    pub fn score(&self, candidate: &[f32]) -> f32 {
        if candidate.len() != self.values.len() || self.norm == 0.0 || !self.norm.is_finite() {
            return 0.0;
        }
        let mut squared = 0.0f32;
        let mut dot = 0.0f32;
        for (&q, &v) in self.values.iter().zip(candidate) {
            squared += v * v;
            dot += q * v;
        }
        let norm = squared.sqrt();
        if norm == 0.0 || !norm.is_finite() || !dot.is_finite() {
            return 0.0;
        }
        (dot / (self.norm * norm)).clamp(-1.0, 1.0)
    }
}
