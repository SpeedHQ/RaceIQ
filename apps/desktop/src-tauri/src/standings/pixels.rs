//! Converts captured pixels to 8-bit RGB. HDR frames are tone-mapped.

use image::RgbImage;
use std::sync::LazyLock;

/// White text at 203 nits, the HDR reference white, in units of 80 nits.
const REFERENCE_WHITE: f32 = 203.0 / 80.0;

/// One 8-bit sRGB level for each possible half float.
static HDR_LEVELS: LazyLock<Vec<u8>> = LazyLock::new(|| (0..=u16::MAX).map(hdr_level).collect());

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    not(windows),
    allow(dead_code, reason = "only a supported system captures pictures")
)]
pub enum PixelFormat {
    Rgba8,
    /// Linear scRGB in half floats, where 1.0 is 80 nits.
    HdrRgba16F,
}

/// Reads rows that start `row_pitch` bytes apart.
#[cfg_attr(
    not(windows),
    allow(dead_code, reason = "only a supported system captures pictures")
)]
pub fn to_rgb(
    bytes: &[u8],
    format: PixelFormat,
    width: u32,
    height: u32,
    row_pitch: usize,
) -> Option<RgbImage> {
    let mut rgb = Vec::with_capacity(3 * width as usize * height as usize);
    for row in bytes.chunks(row_pitch).take(height as usize) {
        match format {
            PixelFormat::Rgba8 => {
                for pixel in row.get(..4 * width as usize)?.as_chunks::<4>().0 {
                    rgb.extend_from_slice(&pixel[..3]);
                }
            }
            PixelFormat::HdrRgba16F => {
                let levels = &*HDR_LEVELS;
                for pixel in row.get(..8 * width as usize)?.as_chunks::<8>().0 {
                    rgb.extend(
                        pixel[..6]
                            .as_chunks()
                            .0
                            .iter()
                            .map(|&half| levels[usize::from(u16::from_le_bytes(half))]),
                    );
                }
            }
        }
    }
    RgbImage::from_raw(width, height, rgb)
}

pub fn is_black(image: &RgbImage) -> bool {
    image.iter().all(|&level| level < 8)
}

fn hdr_level(half: u16) -> u8 {
    let linear = half_to_f32(half) / REFERENCE_WHITE;
    if linear.is_nan() || linear <= 0.0 {
        return 0;
    }
    let linear = linear.min(1.0);
    let encoded = if linear <= 0.003_130_8 {
        12.92 * linear
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    };
    (encoded * 255.0).round() as u8
}

fn half_to_f32(half: u16) -> f32 {
    let sign = if half >> 15 == 1 { -1.0 } else { 1.0 };
    let exponent = i32::from(half >> 10 & 0x1f);
    let fraction = f32::from(half & 0x3ff) / 1024.0;
    sign * match exponent {
        0 => fraction * 2f32.powi(-14),
        0x1f if fraction == 0.0 => f32::INFINITY,
        0x1f => f32::NAN,
        _ => (1.0 + fraction) * 2f32.powi(exponent - 15),
    }
}
