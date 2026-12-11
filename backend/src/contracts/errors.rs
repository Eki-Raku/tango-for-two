use thiserror::Error;

pub type DomainResult<T> = Result<T, T2Error>;

/// Comprehensive Domain and Infrastructure Error types.
#[derive(Debug, Error)]
pub enum T2Error {
    #[error("Invalid local account scope")]
    InvalidLocalScope,

    #[error("Local account session changed")]
    LocalSessionChanged,

    #[error("The local account lifecycle restricts this operation")]
    LocalAccountRestricted,

    #[error("Local role has changed or cannot be edited")]
    LocalRoleConflict,

    #[error("Local file exceeds its size limit")]
    LocalPayloadTooLarge,

    #[error("Local storage error: {0}")]
    LocalStorage(&'static str),

    #[error("Storage error: {0}")]
    Storage(String),

    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Decompression bomb detected: {width}x{height} = {pixels} pixels exceeds threshold")]
    DecompressionBomb {
        width: u32,
        height: u32,
        pixels: u64,
    },

    #[error("Invalid image dimensions: {width}x{height} (must be between {min} and {max})")]
    InvalidDimensions {
        width: u32,
        height: u32,
        min: u32,
        max: u32,
    },

    #[error("Unsupported image format: {0}")]
    UnsupportedImageFormat(String),

    #[error("Image processing error: {0}")]
    ImageProcessing(String),

    #[error("Device embedding provider error: {0}")]
    DeviceEmbedding(String),

    #[error("Loopback constraint violation: {0}")]
    LoopbackViolation(String),

    #[error("Serialization error: {0}")]
    Serialization(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl T2Error {
    pub fn error_code(&self) -> i32 {
        match self {
            T2Error::Validation(_) | T2Error::InvalidLocalScope => 40001,
            T2Error::LocalSessionChanged | T2Error::LocalRoleConflict => 40901,
            T2Error::LocalPayloadTooLarge => 41301,
            T2Error::LocalAccountRestricted => 40301,
            T2Error::LocalStorage(_) => 50001,
            T2Error::InvalidDimensions { .. } => 40002,
            T2Error::DecompressionBomb { .. } => 40003,
            T2Error::UnsupportedImageFormat(_) => 40004,
            T2Error::NotFound(_) => 40401,
            T2Error::LoopbackViolation(_) => 40301,
            T2Error::DeviceEmbedding(_) => 50201,
            T2Error::Storage(_) | T2Error::Database(_) => 50001,
            T2Error::ImageProcessing(_) => 50002,
            T2Error::Serialization(_) => 50003,
            T2Error::Internal(_) => 50000,
        }
    }
}

impl From<serde_json::Error> for T2Error {
    fn from(err: serde_json::Error) -> Self {
        T2Error::Serialization(err.to_string())
    }
}

impl From<image::ImageError> for T2Error {
    fn from(err: image::ImageError) -> Self {
        T2Error::ImageProcessing(err.to_string())
    }
}
