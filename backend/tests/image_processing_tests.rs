use image::{ImageBuffer, ImageFormat, Rgba};
use std::io::Cursor;
use std::time::Instant;
use t2_core::contracts::errors::T2Error;
use t2_core::domain::image_processing::{
    apply_exif_orientation, composite_onto_rgb_background, inspect_image_header,
    process_role_image_pair, AVATAR_SIZE, BACKGROUND_RGB, PORTRAIT_SIZE,
};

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

#[test]
fn test_instant_decompression_bomb_rejection() {
    // 10000 x 10000 = 100,000,000 pixels (> 32,000,000 limit)
    let bomb_header = create_png_with_dimensions(10000, 10000);

    let start = Instant::now();
    let result = inspect_image_header(&bomb_header);
    let elapsed = start.elapsed();

    // Rejection must be fast (< 50ms in unoptimized debug build, <0.1ms in release)
    assert!(
        elapsed.as_millis() < 50,
        "Bomb rejection took too long: {:?}",
        elapsed
    );

    match result {
        Err(T2Error::InvalidDimensions {
            width, height, max, ..
        }) => {
            assert_eq!(width, 10000);
            assert_eq!(height, 10000);
            assert_eq!(max, 8192);
        }
        Err(T2Error::DecompressionBomb { pixels, .. }) => {
            assert!(pixels > 32_000_000);
        }
        other => panic!(
            "Expected DecompressionBomb or InvalidDimensions, got {:?}",
            other
        ),
    }

    // Now test a 8000 x 5000 = 40,000,000 pixels (each dim <= 8192, but product > 32MP)
    let bomb_pixels = create_png_with_dimensions(8000, 5000);
    let start2 = Instant::now();
    let result2 = inspect_image_header(&bomb_pixels);
    let elapsed2 = start2.elapsed();

    assert!(
        elapsed2.as_millis() < 50,
        "Bomb rejection took too long: {:?}",
        elapsed2
    );

    match result2 {
        Err(T2Error::DecompressionBomb {
            width,
            height,
            pixels,
        }) => {
            assert_eq!(width, 8000);
            assert_eq!(height, 5000);
            assert_eq!(pixels, 40_000_000);
        }
        other => panic!("Expected DecompressionBomb error, got {:?}", other),
    }
}

#[test]
fn test_dimension_boundary_checks() {
    // Too small (< 64): real 32x32 PNG
    let small_img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(32, 32);
    let mut small_bytes = Vec::new();
    small_img
        .write_to(&mut Cursor::new(&mut small_bytes), ImageFormat::Png)
        .unwrap();

    match inspect_image_header(&small_bytes) {
        Err(T2Error::InvalidDimensions {
            width, height, min, ..
        }) => {
            assert_eq!(width, 32);
            assert_eq!(height, 32);
            assert_eq!(min, 64);
        }
        other => panic!("Expected InvalidDimensions, got {:?}", other),
    }

    // Too large (> 8192)
    let large_bytes = create_png_with_dimensions(8193, 100);
    match inspect_image_header(&large_bytes) {
        Err(T2Error::InvalidDimensions {
            width, height, max, ..
        }) => {
            assert_eq!(width, 8193);
            assert_eq!(height, 100);
            assert_eq!(max, 8192);
        }
        other => panic!("Expected InvalidDimensions, got {:?}", other),
    }
}

#[test]
fn test_valid_image_processing_and_alpha_compositing() {
    // Create an in-memory 200x200 RGBA image
    // Upper-left corner: red with 50% opacity (128)
    // Upper-right corner: green fully opaque
    // Lower half: fully transparent (alpha = 0)
    let mut img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(200, 200);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        if y < 100 {
            if x < 100 {
                *pixel = Rgba([255, 0, 0, 128]);
            } else {
                *pixel = Rgba([0, 255, 0, 255]);
            }
        } else {
            *pixel = Rgba([0, 0, 0, 0]); // fully transparent
        }
    }

    let mut png_bytes = Vec::new();
    img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .unwrap();

    let processed = process_role_image_pair(&png_bytes).unwrap();

    assert_eq!(processed.source_width, 200);
    assert_eq!(processed.source_height, 200);
    assert_eq!(processed.policy_version, "top-left-v5");
    assert_eq!(processed.avatar_box, (0, 0, 200, 200));

    // Decode generated avatar JPEG
    let avatar_decoded =
        image::load_from_memory_with_format(&processed.avatar_jpeg, ImageFormat::Jpeg).unwrap();
    assert_eq!(avatar_decoded.width(), AVATAR_SIZE.0);
    assert_eq!(avatar_decoded.height(), AVATAR_SIZE.1);

    // Decode generated portrait JPEG
    let portrait_decoded =
        image::load_from_memory_with_format(&processed.portrait_jpeg, ImageFormat::Jpeg).unwrap();
    assert_eq!(portrait_decoded.width(), PORTRAIT_SIZE.0);
    assert_eq!(portrait_decoded.height(), PORTRAIT_SIZE.1);

    // Test alpha composite result: transparent region must equal BACKGROUND_RGB (245, 244, 241)
    let rgb_img = composite_onto_rgb_background(&image::DynamicImage::ImageRgba8(img));
    let bottom_pixel = rgb_img.get_pixel(150, 150);
    assert_eq!(
        bottom_pixel.0,
        [BACKGROUND_RGB.0, BACKGROUND_RGB.1, BACKGROUND_RGB.2]
    );
}

#[test]
fn incomplete_jpeg_data_is_rejected_before_image_processing() {
    let rgb = image::RgbImage::new(96, 96);
    let jpeg = t2_core::domain::image_processing::encode_jpeg(&rgb, 85).unwrap();
    for prefix in [0, 1, 2, 8, 16] {
        assert!(process_role_image_pair(&jpeg[..prefix]).is_err());
    }
}

#[test]
fn test_exif_orientations_transform() {
    let (w, h) = (7, 5);
    let source = ImageBuffer::from_fn(w, h, |x, y| Rgba([x as u8, y as u8, 0, 255]));
    let original = image::DynamicImage::ImageRgba8(source.clone());
    for orientation in 0..=9 {
        let result = apply_exif_orientation(original.clone(), orientation).to_rgba8();
        let size = if (5..=8).contains(&orientation) {
            (h, w)
        } else {
            (w, h)
        };
        assert_eq!(result.dimensions(), size);
        for (x, y, pixel) in source.enumerate_pixels() {
            let (u, v) = match orientation {
                2 => (w - 1 - x, y),
                3 => (w - 1 - x, h - 1 - y),
                4 => (x, h - 1 - y),
                5 => (y, x),
                6 => (h - 1 - y, x),
                7 => (h - 1 - y, w - 1 - x),
                8 => (y, w - 1 - x),
                _ => (x, y),
            };
            assert_eq!(result.get_pixel(u, v), pixel, "orientation {orientation}");
        }
    }
}

#[test]
fn every_byte_and_alpha_pair_matches_nearest_integer_blending() {
    let pixels = ImageBuffer::from_fn(256, 256, |channel, alpha| {
        Rgba([
            channel as u8,
            255 - channel as u8,
            (channel as u8).rotate_left(1),
            alpha as u8,
        ])
    });
    let model = image::DynamicImage::ImageRgba8(pixels);
    let rgb = composite_onto_rgb_background(&model);
    let bg = [BACKGROUND_RGB.0, BACKGROUND_RGB.1, BACKGROUND_RGB.2];
    for (x, y, actual) in rgb.enumerate_pixels() {
        let pixel = model.as_rgba8().unwrap().get_pixel(x, y);
        for i in 0..3 {
            let opacity = f64::from(pixel[3]) / 255.0;
            let expected =
                (f64::from(bg[i]) * (1.0 - opacity) + f64::from(pixel[i]) * opacity).round();
            assert_eq!(actual[i], expected as u8);
        }
    }
    let opaque = image::DynamicImage::ImageRgb8(rgb.clone());
    assert_eq!(composite_onto_rgb_background(&opaque), rgb);
}

#[test]
fn image_pair_pixels_match_owned_crop_reference_for_different_aspects() {
    use image::imageops::{crop_imm, resize, FilterType};
    for (w, h) in [(64, 128), (129, 64), (81, 81), (67, 95)] {
        let original = ImageBuffer::from_fn(w, h, |x, y| {
            Rgba([(x * 17) as u8, (y * 3) as u8, (x + y) as u8, (x ^ y) as u8])
        });
        let image = image::DynamicImage::ImageRgba8(original);
        let mut bytes = Cursor::new(Vec::new());
        image.write_to(&mut bytes, ImageFormat::Png).unwrap();
        let got = process_role_image_pair(bytes.get_ref()).unwrap();
        let canvas = composite_onto_rgb_background(&image);
        let square = w.min(h);
        let portrait_w = w.min(h * 480 / 680);
        let portrait_h = h.min(w * 680 / 480);
        for (rect, size, jpeg) in [
            ((0, 0, square, square), AVATAR_SIZE, got.avatar_jpeg),
            (
                (0, 0, portrait_w, portrait_h),
                PORTRAIT_SIZE,
                got.portrait_jpeg,
            ),
        ] {
            let (x, y, width, height) = rect;
            let owned = crop_imm(&canvas, x, y, width, height).to_image();
            let expected = resize(&owned, size.0, size.1, FilterType::Lanczos3);
            let encoded = t2_core::domain::image_processing::encode_jpeg(&expected, 92).unwrap();
            assert_eq!(jpeg, encoded);
        }
    }
}

#[test]
fn grayscale_high_depth_and_float_formats_preserve_the_rgba8_conversion() {
    use image::DynamicImage::*;
    let source = ImageRgba8(ImageBuffer::from_fn(19, 17, |x, y| {
        Rgba([
            (x * 13) as u8,
            (y * 15) as u8,
            (x * y) as u8,
            (x ^ (y * 9)) as u8,
        ])
    }));
    for variant in [
        ImageLuma8(source.to_luma8()),
        ImageLumaA8(source.to_luma_alpha8()),
        ImageRgb8(source.to_rgb8()),
        ImageRgb16(source.to_rgb16()),
        ImageLuma16(source.to_luma16()),
        ImageLumaA16(source.to_luma_alpha16()),
        ImageRgba16(source.to_rgba16()),
        ImageRgb32F(source.to_rgb32f()),
        ImageRgba32F(source.to_rgba32f()),
    ] {
        let old_input = ImageRgba8(variant.to_rgba8());
        assert_eq!(
            composite_onto_rgb_background(&variant),
            composite_onto_rgb_background(&old_input),
            "input {:?}",
            variant.color()
        );
    }
}
