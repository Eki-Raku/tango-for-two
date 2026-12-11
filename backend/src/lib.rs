//! Tango for Two Core Library (t2-core)
//!
//! Provides the cross-platform Rust runtime foundation for the local-first architecture:
//! - contracts: Error types, API response standard format
//! - storage: SQLite FTS5 CJK unigram tokenization, binary vector storage & cosine ranking
//! - domain: Image decompression bomb protection, EXIF orientation, Lanczos3 cropping
//! - providers: Loopback device embedding client with security boundaries

pub mod contracts;
pub mod domain;
pub mod life;
pub mod providers;
pub mod runtime;
pub mod storage;
pub mod workshop;
#[cfg(windows)]
pub mod windows_private;

pub use contracts::*;
pub use domain::*;
pub use providers::*;
pub use storage::*;

pub mod personal_settings;
pub mod role_assets;

pub use t2_rules as rules;
