use image::{ImageBuffer, ImageFormat, Rgba};
use std::hint::black_box;
use std::io::Cursor;
use std::time::Instant;
use t2_core::domain::image_processing::{inspect_image_header, process_role_image_pair};
use t2_core::storage::vector::{normalized_vector, select_top_k_cosine, select_top_k_dot_product};

fn percentile(sorted_micros: &[f64], p: f64) -> f64 {
    if sorted_micros.is_empty() {
        return 0.0;
    }
    let idx = ((sorted_micros.len() as f64 - 1.0) * p).round() as usize;
    sorted_micros[idx.min(sorted_micros.len() - 1)]
}

fn generate_pseudo_random_vector(dim: usize, seed: u64) -> Vec<f32> {
    let mut state = seed;
    let mut vec = Vec::with_capacity(dim);
    for _ in 0..dim {
        // xorshift64
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let val = (state as f32 / u64::MAX as f32) * 2.0 - 1.0;
        vec.push(val);
    }
    vec
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn create_png_with_dimensions(width: u32, height: u32) -> Vec<u8> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(64, 64);
    let mut png_bytes = Vec::new();
    img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .unwrap();

    png_bytes[16..20].copy_from_slice(&width.to_be_bytes());
    png_bytes[20..24].copy_from_slice(&height.to_be_bytes());
    let crc = crc32(&png_bytes[12..29]);
    png_bytes[29..33].copy_from_slice(&crc.to_be_bytes());
    png_bytes
}

fn run_vector_benchmarks() {
    println!("\n=======================================================");
    println!("1. t2_memory_vector Cosine Search Benchmarks");
    println!("=======================================================");
    println!(
        "| Dim | Vectors | Strategy | Iterations | p50 (μs) | p95 (μs) | p99 (μs) | Mean (μs) |"
    );
    println!("|---|---|---|---|---|---|---|---|");

    let dimensions = [384, 768, 1024, 1536];
    let vector_counts = [100, 500, 1000, 5000];
    let top_k = 10;
    let iterations = 100;

    for &dim in &dimensions {
        for &count in &vector_counts {
            // Generate synthetic vectors
            let raw_vectors: Vec<(String, Vec<f32>)> = (0..count)
                .map(|i| {
                    (
                        format!("vec_{}", i),
                        generate_pseudo_random_vector(dim, 1000 + i as u64),
                    )
                })
                .collect();

            let unit_vectors: Vec<(String, Vec<f32>)> = raw_vectors
                .iter()
                .map(|(id, v)| (id.clone(), normalized_vector(v)))
                .collect();

            let query = generate_pseudo_random_vector(dim, 42);
            let unit_query = normalized_vector(&query);

            let raw_refs: Vec<(String, &[f32])> = raw_vectors
                .iter()
                .map(|(id, v)| (id.clone(), v.as_slice()))
                .collect();

            let unit_refs: Vec<(String, &[f32])> = unit_vectors
                .iter()
                .map(|(id, v)| (id.clone(), v.as_slice()))
                .collect();

            // Benchmark 1: Unnormalized Cosine
            let mut cos_times = Vec::with_capacity(iterations);
            for _ in 0..iterations {
                let start = Instant::now();
                black_box(select_top_k_cosine(raw_refs.clone(), &query, top_k));
                cos_times.push(start.elapsed().as_secs_f64() * 1_000_000.0);
            }
            cos_times.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let cos_mean: f64 = cos_times.iter().sum::<f64>() / iterations as f64;
            let cos_p50 = percentile(&cos_times, 0.50);
            let cos_p95 = percentile(&cos_times, 0.95);
            let cos_p99 = percentile(&cos_times, 0.99);

            println!(
                "| {:4} | {:5} | Cosine (Unnorm) | {:4} | {:8.2} | {:8.2} | {:8.2} | {:8.2} |",
                dim, count, iterations, cos_p50, cos_p95, cos_p99, cos_mean
            );

            // Benchmark 2: Pre-normalized Dot Product
            let mut dot_times = Vec::with_capacity(iterations);
            for _ in 0..iterations {
                let start = Instant::now();
                black_box(select_top_k_dot_product(unit_refs.clone(), &unit_query, top_k));
                dot_times.push(start.elapsed().as_secs_f64() * 1_000_000.0);
            }
            dot_times.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let dot_mean: f64 = dot_times.iter().sum::<f64>() / iterations as f64;
            let dot_p50 = percentile(&dot_times, 0.50);
            let dot_p95 = percentile(&dot_times, 0.95);
            let dot_p99 = percentile(&dot_times, 0.99);

            println!(
                "| {:4} | {:5} | Dot Product (Unit) | {:4} | {:8.2} | {:8.2} | {:8.2} | {:8.2} |",
                dim, count, iterations, dot_p50, dot_p95, dot_p99, dot_mean
            );
        }
    }
}

fn run_image_benchmarks() {
    println!("\n=======================================================");
    println!("2. Image Processing & Bomb Defense Benchmarks");
    println!("=======================================================");

    // 2.1 Decompression bomb defense benchmark
    let bomb_png = create_png_with_dimensions(10000, 10000);
    let iterations = 1000;
    let mut bomb_times = Vec::with_capacity(iterations);

    for _ in 0..iterations {
        let start = Instant::now();
        let _ = inspect_image_header(&bomb_png);
        bomb_times.push(start.elapsed().as_secs_f64() * 1_000_000.0);
    }
    bomb_times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let bomb_p50 = percentile(&bomb_times, 0.50);
    let bomb_p95 = percentile(&bomb_times, 0.95);
    let bomb_p99 = percentile(&bomb_times, 0.99);
    let bomb_mean = bomb_times.iter().sum::<f64>() / iterations as f64;

    println!("2.1 Decompression Bomb Defense (10000x10000 = 100MP header):");
    println!(
        "    p50: {:.2} μs | p95: {:.2} μs | p99: {:.2} μs | Mean: {:.2} μs (Goal: < 100 μs)",
        bomb_p50, bomb_p95, bomb_p99, bomb_mean
    );

    // 2.2 1080p full pipeline benchmark (1920x1080 -> 480x480 & 480x680)
    println!("\n2.2 1080p Full Pipeline (Decode -> EXIF -> Alpha -> Lanczos3 -> JPEG 92):");
    let mut img_1080p: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(1920, 1080);
    for (x, y, pixel) in img_1080p.enumerate_pixels_mut() {
        *pixel = Rgba([(x % 256) as u8, (y % 256) as u8, 200, 255]);
    }
    let mut png_1080p_bytes = Vec::new();
    img_1080p
        .write_to(&mut Cursor::new(&mut png_1080p_bytes), ImageFormat::Png)
        .unwrap();

    let pipe_iterations = 10;
    let mut pipe_times = Vec::with_capacity(pipe_iterations);
    for _ in 0..pipe_iterations {
        let start = Instant::now();
        let _ = process_role_image_pair(&png_1080p_bytes).unwrap();
        pipe_times.push(start.elapsed().as_secs_f64() * 1000.0); // ms
    }
    pipe_times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let pipe_p50 = percentile(&pipe_times, 0.50);
    let pipe_p95 = percentile(&pipe_times, 0.95);
    let pipe_p99 = percentile(&pipe_times, 0.99);
    let pipe_mean = pipe_times.iter().sum::<f64>() / pipe_iterations as f64;

    println!(
        "    p50: {:.2} ms | p95: {:.2} ms | p99: {:.2} ms | Mean: {:.2} ms (Goal: < 120 ms on macOS)",
        pipe_p50, pipe_p95, pipe_p99, pipe_mean
    );
}

fn main() {
    println!("=======================================================");
    println!("Tango for Two (T2-120) Baseline Performance Benchmarks");
    println!("Target: Host macOS aarch64 (Apple Silicon)");
    println!("=======================================================");

    run_vector_benchmarks();
    run_image_benchmarks();

    println!("\n=======================================================");
    println!("All benchmarks completed successfully.");
    println!("=======================================================");
}
