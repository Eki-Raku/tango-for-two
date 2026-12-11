use t2_core::storage::vector::{
    cosine_similarity, dot_product, normalized_vector, select_top_k_cosine,
    select_top_k_dot_product,
};

#[test]
fn test_cosine_similarity_and_normalization() {
    let v1 = vec![1.0, 0.0, 0.0];
    let v2 = vec![0.0, 1.0, 0.0];
    let v3 = vec![1.0, 1.0, 0.0];

    // Orthogonal vectors
    assert!((cosine_similarity(&v1, &v2) - 0.0).abs() < 1e-6);

    // 45 degrees
    let cos_v1_v3 = cosine_similarity(&v1, &v3);
    let expected = 1.0 / 2.0f32.sqrt();
    assert!((cos_v1_v3 - expected).abs() < 1e-6);

    // Pre-normalized dot product equals cosine similarity
    let u1 = normalized_vector(&v1);
    let u3 = normalized_vector(&v3);
    let dot = dot_product(&u1, &u3);
    assert!((dot - expected).abs() < 1e-6);

    // Zero vector safety
    let zero = vec![0.0, 0.0, 0.0];
    assert_eq!(cosine_similarity(&v1, &zero), 0.0);
}

#[test]
fn test_top_k_selection() {
    let query = vec![1.0, 0.0];

    let candidates = vec![
        ("c_90".to_string(), vec![0.0, 1.0]),   // cos = 0.0
        ("c_0".to_string(), vec![1.0, 0.0]),    // cos = 1.0
        ("c_45".to_string(), vec![1.0, 1.0]),   // cos = 0.707
        ("c_30".to_string(), vec![1.732, 1.0]), // cos = 0.866
        ("c_180".to_string(), vec![-1.0, 0.0]), // cos = -1.0
    ];

    let candidate_refs: Vec<(String, &[f32])> = candidates
        .iter()
        .map(|(id, v)| (id.clone(), v.as_slice()))
        .collect();

    // Select Top 3 using unnormalized cosine
    let top3 = select_top_k_cosine(candidate_refs.clone(), &query, 3);
    assert_eq!(top3.len(), 3);
    assert_eq!(top3[0].0, "c_0");
    assert!((top3[0].1 - 1.0).abs() < 1e-5);
    assert_eq!(top3[1].0, "c_30");
    assert_eq!(top3[2].0, "c_45");

    // Select Top 3 using pre-normalized unit dot product
    let norm_query = normalized_vector(&query);
    let norm_candidates: Vec<(String, Vec<f32>)> = candidates
        .into_iter()
        .map(|(id, v)| (id, normalized_vector(&v)))
        .collect();
    let norm_refs: Vec<(String, &[f32])> = norm_candidates
        .iter()
        .map(|(id, v)| (id.clone(), v.as_slice()))
        .collect();

    let top3_dot = select_top_k_dot_product(norm_refs, &norm_query, 3);
    assert_eq!(top3_dot.len(), 3);
    assert_eq!(top3_dot[0].0, "c_0");
    assert_eq!(top3_dot[1].0, "c_30");
    assert_eq!(top3_dot[2].0, "c_45");
}

#[test]
fn test_vector_nan_and_overflow_defenses() {
    let q = vec![1.0f32, 0.0];
    let cand = vec![
        ("c_nan", [f32::NAN, 0.0].as_slice()),
        ("c_inf", [f32::INFINITY, 0.0].as_slice()),
        ("c_low", [0.1, 1.0].as_slice()),
        ("c_high", [0.9, 0.1].as_slice()),
        ("c_mismatch_dim", [0.99, 0.0, 0.0].as_slice()),
    ];

    // NaN/Inf and dimension-mismatched candidates must be skipped without poisoning Top-K
    let top_dot = select_top_k_dot_product(cand.clone(), &q, 2);
    assert_eq!(top_dot.len(), 2);
    assert_eq!(top_dot[0].0, "c_high");
    assert_eq!(top_dot[1].0, "c_low");

    let top_cos = select_top_k_cosine(cand.clone(), &q, 2);
    assert_eq!(top_cos.len(), 2);
    assert_eq!(top_cos[0].0, "c_high");
    assert_eq!(top_cos[1].0, "c_low");

    // k = usize::MAX must not overflow or panic
    let top_max_cos = select_top_k_cosine(cand.clone(), &q, usize::MAX);
    assert_eq!(top_max_cos.len(), 2);
    let top_max_dot = select_top_k_dot_product(cand, &q, usize::MAX);
    assert_eq!(top_max_dot.len(), 2);

    // Self-cosine clamping within [-1.0, 1.0]
    let drift_vec = vec![0.33333334f32; 768];
    let self_cos = cosine_similarity(&drift_vec, &drift_vec);
    assert!(self_cos <= 1.0 && self_cos >= -1.0);
}

#[test]
fn prepared_cosine_matches_independent_three_pass_scoring_bit_for_bit() {
    fn reference(q: &[f32], v: &[f32]) -> f32 {
        if q.len() != v.len() || q.is_empty() {
            return 0.0;
        }
        let norm = |xs: &[f32]| xs.iter().map(|x| x * x).sum::<f32>().sqrt();
        let (a, b) = (norm(q), norm(v));
        if !a.is_finite() || !b.is_finite() || a == 0.0 || b == 0.0 {
            return 0.0;
        }
        let product = q.iter().zip(v).fold(0.0, |s, (x, y)| s + x * y);
        if product.is_finite() {
            (product / (a * b)).clamp(-1.0, 1.0)
        } else {
            0.0
        }
    }
    let mut state = 0x4a15_b1e7u32;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state
    };
    for dim in [0, 1, 2, 3, 8, 31, 256, 1536] {
        let mut vectors: Vec<Vec<f32>> = vec![
            vec![0.0; dim],
            vec![-0.0; dim],
            vec![f32::from_bits(1); dim],
            vec![1.0; dim],
            vec![f32::MAX; dim],
            vec![f32::INFINITY; dim],
            vec![f32::NAN; dim],
            vec![0.5; dim + 1],
        ];
        for _ in 0..16 {
            vectors.push(
                (0..dim)
                    .map(|_| next() as i32 as f32 / i32::MAX as f32)
                    .collect(),
            );
            vectors.push((0..dim).map(|_| f32::from_bits(next())).collect());
        }
        for q in &vectors {
            let prepared = t2_rules::search::CosineQuery::new(q);
            for v in &vectors {
                assert_eq!(prepared.score(v).to_bits(), reference(q, v).to_bits());
            }
        }
    }
}
