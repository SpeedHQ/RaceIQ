//! PNG encoding of the setup snapshot. The picture never touches the disk.

use image::codecs::png::{CompressionType, FilterType as PngFilter, PngEncoder};
use image::{imageops, RgbImage};

const LONGEST_SIDE: u32 = 2560;
const MOST_BYTES: usize = 10 * 1024 * 1024;

/// The driver only places a box on this picture, so a large window is sent smaller; tests still
/// read the full-size picture that the shell keeps.
pub fn encode(image: &RgbImage) -> Result<Vec<u8>, String> {
    encode_within(image, LONGEST_SIDE, MOST_BYTES)
}

pub fn encode_within(image: &RgbImage, mut longest_side: u32, most_bytes: usize) -> Result<Vec<u8>, String> {
    loop {
        let largest = image.width().max(image.height());
        let png = if largest > longest_side {
            let scaled = |side: u32| (side * longest_side / largest).max(1);
            png(&imageops::resize(image, scaled(image.width()), scaled(image.height()), imageops::FilterType::Triangle))?
        } else {
            png(image)?
        };
        if png.len() <= most_bytes {
            return Ok(png);
        }
        longest_side = longest_side.min(largest) * 3 / 4;
        if longest_side == 0 {
            return Err("the snapshot does not fit".into());
        }
    }
}

fn png(image: &RgbImage) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    image
        .write_with_encoder(PngEncoder::new_with_quality(&mut bytes, CompressionType::Fast, PngFilter::Adaptive))
        .map_err(|error| error.to_string())?;
    Ok(bytes)
}
