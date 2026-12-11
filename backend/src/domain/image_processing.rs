use crate::contracts::errors::{DomainResult, T2Error};
use image::{
    codecs::jpeg::JpegEncoder,
    imageops::{self, FilterType},
    metadata::Orientation,
    DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader, RgbImage,
};
use std::io::Cursor;

pub const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024; // 16 MB
pub const MIN_DIMENSION: u32 = 64;
pub const MAX_DIMENSION: u32 = 8192;
pub const MAX_TOTAL_PIXELS: u64 = 32_000_000; // 32 MP decompression bomb threshold

pub const BACKGROUND_RGB: (u8, u8, u8) = (245, 244, 241);
pub const AVATAR_SIZE: (u32, u32) = (480, 480);
pub const PORTRAIT_SIZE: (u32, u32) = (480, 680);
pub const JPEG_QUALITY: u8 = 92;
pub const CROP_POLICY_VERSION: &str = "top-left-v5";

#[derive(Debug, Clone, PartialEq)]
pub struct ProcessedImagePair {
    pub avatar_jpeg: Vec<u8>,
    pub portrait_jpeg: Vec<u8>,
    pub source_width: u32,
    pub source_height: u32,
    pub avatar_box: (u32, u32, u32, u32),
    pub portrait_box: (u32, u32, u32, u32),
    pub policy_version: String,
}

/// Uses the format decoder to read orientation metadata before decoding pixels.
pub fn decode_oriented_image(data: &[u8], format: ImageFormat) -> DomainResult<DynamicImage> {
    let mut decoder = ImageReader::with_format(Cursor::new(data), format)
        .into_decoder()
        .map_err(|error| T2Error::ImageProcessing(error.to_string()))?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder)
        .map_err(|error| T2Error::ImageProcessing(error.to_string()))?;
    image.apply_orientation(orientation);
    Ok(image)
}

/// Applies an already validated EXIF orientation value.
pub fn apply_exif_orientation(mut img: DynamicImage, orientation: u32) -> DynamicImage {
    if let Some(value) = u8::try_from(orientation)
        .ok()
        .and_then(Orientation::from_exif)
    {
        img.apply_orientation(value);
    }
    img
}

/// Composites an image with an Alpha channel onto a solid background of (245, 244, 241).
pub fn composite_onto_rgb_background(img: &DynamicImage) -> RgbImage {
    if !img.color().has_alpha() {
        return img.to_rgb8();
    }
    let converted;
    let rgba = match img.as_rgba8() {
        Some(pixels) => pixels,
        None => {
            converted = img.to_rgba8();
            &converted
        }
    };
    let background = [BACKGROUND_RGB.0, BACKGROUND_RGB.1, BACKGROUND_RGB.2];
    let mut canvas = RgbImage::new(img.width(), img.height());
    for (pixel, out) in rgba.pixels().zip(canvas.pixels_mut()) {
        let [r, g, b, alpha] = pixel.0;
        out.0 = match alpha {
            255 => [r, g, b],
            0 => background,
            value => {
                let a = u32::from(value);
                std::array::from_fn(|i| {
                    ((u32::from(pixel[i]) * a + u32::from(background[i]) * (255 - a) + 127) / 255)
                        as u8
                })
            }
        };
    }
    canvas
}

/// Encodes an RGB image into a JPEG buffer with specified quality.
pub fn encode_jpeg(img: &RgbImage, quality: u8) -> DomainResult<Vec<u8>> {
    let mut buffer = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut buffer, quality);
    encoder
        .encode(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| T2Error::ImageProcessing(format!("JPEG encoding failed: {}", e)))?;
    Ok(buffer)
}

/// Validates image header and guards against decompression bombs BEFORE allocating pixel buffers.
pub fn inspect_image_header(data: &[u8]) -> DomainResult<(ImageFormat, u32, u32)> {
    if data.is_empty() {
        return Err(T2Error::Validation("Image data is empty".to_string()));
    }
    if data.len() > MAX_IMAGE_BYTES {
        return Err(T2Error::Validation(format!(
            "Image size {} exceeds maximum allowed {} bytes",
            data.len(),
            MAX_IMAGE_BYTES
        )));
    }

    let cursor = Cursor::new(data);
    let reader = ImageReader::new(cursor)
        .with_guessed_format()
        .map_err(|e| T2Error::UnsupportedImageFormat(format!("Failed to detect format: {}", e)))?;

    let format = reader
        .format()
        .ok_or_else(|| T2Error::UnsupportedImageFormat("Unknown image format".to_string()))?;

    if !matches!(
        format,
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP
    ) {
        return Err(T2Error::UnsupportedImageFormat(format!(
            "Unsupported format {:?}, must be PNG, JPEG, or WebP",
            format
        )));
    }

    let (width, height) = reader
        .into_dimensions()
        .map_err(|e| T2Error::ImageProcessing(format!("Failed to read image dimensions: {}", e)))?;

    if width < MIN_DIMENSION
        || height < MIN_DIMENSION
        || width > MAX_DIMENSION
        || height > MAX_DIMENSION
    {
        return Err(T2Error::InvalidDimensions {
            width,
            height,
            min: MIN_DIMENSION,
            max: MAX_DIMENSION,
        });
    }

    let total_pixels = width as u64 * height as u64;
    if total_pixels > MAX_TOTAL_PIXELS {
        return Err(T2Error::DecompressionBomb {
            width,
            height,
            pixels: total_pixels,
        });
    }

    Ok((format, width, height))
}

/// Full end-to-end processing pipeline for avatar/portrait generation:
/// 1. Pre-decompression dimension checks (intercepting decompression bombs in <0.1ms)
/// 2. Format validation (PNG, JPEG, WebP)
/// 3. Decompression & EXIF orientation normalization
/// 4. Alpha channel compositing over background (245, 244, 241)
/// 5. Top-left-v5 cropping & Lanczos3 resizing to Avatar (480x480) and Portrait (480x680)
/// 6. JPEG 92 encoding
pub fn process_role_image_pair(data: &[u8]) -> DomainResult<ProcessedImagePair> {
    let (format, _, _) = inspect_image_header(data)?;
    let oriented = decode_oriented_image(data, format)?;
    let (width, height) = oriented.dimensions();

    // Re-verify dimensions post-orientation
    if (width as u64 * height as u64) > MAX_TOTAL_PIXELS {
        return Err(T2Error::DecompressionBomb {
            width,
            height,
            pixels: width as u64 * height as u64,
        });
    }

    // Step 5: Composite alpha onto solid background
    let rgb_canvas = composite_onto_rgb_background(&oriented);

    // Step 6: Top-left-v5 cropping calculations
    let avatar_edge = width.min(height);
    let avatar_box = (0, 0, avatar_edge, avatar_edge);

    let (portrait_w, portrait_h) =
        if width as u64 * PORTRAIT_SIZE.1 as u64 <= height as u64 * PORTRAIT_SIZE.0 as u64 {
            let h = (width as u64 * PORTRAIT_SIZE.1 as u64 / PORTRAIT_SIZE.0 as u64) as u32;
            (width, h)
        } else {
            let w = (height as u64 * PORTRAIT_SIZE.0 as u64 / PORTRAIT_SIZE.1 as u64) as u32;
            (w, height)
        };
    let portrait_box = (0, 0, portrait_w, portrait_h);

    let crop_jpeg = |(x, y, w, h), (target_w, target_h)| {
        let crop = imageops::crop_imm(&rgb_canvas, x, y, w, h);
        let resized = imageops::resize(&*crop, target_w, target_h, FilterType::Lanczos3);
        encode_jpeg(&resized, JPEG_QUALITY)
    };
    let avatar_jpeg = crop_jpeg(avatar_box, AVATAR_SIZE)?;
    let portrait_jpeg = crop_jpeg(portrait_box, PORTRAIT_SIZE)?;

    Ok(ProcessedImagePair {
        avatar_jpeg,
        portrait_jpeg,
        source_width: width,
        source_height: height,
        avatar_box,
        portrait_box,
        policy_version: CROP_POLICY_VERSION.to_string(),
    })
}
