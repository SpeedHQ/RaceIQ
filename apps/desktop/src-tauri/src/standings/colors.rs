//! Color and shape rules for board cells. Sizes are in the reference pixels of the layout.

use super::layout::Cell;
use image::{imageops, Rgb, RgbImage};
use serde::Serialize;

const CLEAR_DIFFERENCE: i32 = 50;
const GAP_COLOR_PIXELS: f64 = 8.0;
const PURPLE_PIXELS: f64 = 15.0;
const RED_TEXT_PIXELS: f64 = 12.0;
const PLAYER_CELL_SHARE: f64 = 0.3;
const PIT_BOX_SHARE: f64 = 0.5;
const PLAYER_TEXT_SHARE: f64 = 0.02;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GapColor {
    Green,
    Red,
}

fn channels(&Rgb([red, green, blue]): &Rgb<u8>) -> (i32, i32, i32) {
    (red.into(), green.into(), blue.into())
}

/// Matching pixels, converted to reference pixels.
fn count(cell: &Cell, matches: impl Fn(&Rgb<u8>) -> bool) -> f64 {
    cell.image.pixels().filter(|pixel| matches(pixel)).count() as f64
        / (cell.scale.0 * cell.scale.1)
}

fn share(cell: &Cell, matches: impl Fn(&Rgb<u8>) -> bool) -> f64 {
    let pixels = cell.image.width() * cell.image.height();
    cell.image.pixels().filter(|pixel| matches(pixel)).count() as f64 / f64::from(pixels)
}

fn is_strong_red(pixel: &Rgb<u8>) -> bool {
    let (red, green, blue) = channels(pixel);
    red - green.max(blue) > 80
}

pub fn gap_color(cell: &Cell) -> Option<GapColor> {
    let green = count(cell, |pixel| {
        let (red, green, _) = channels(pixel);
        green - red > CLEAR_DIFFERENCE
    });
    let red = count(cell, |pixel| {
        let (red, green, _) = channels(pixel);
        red - green > CLEAR_DIFFERENCE
    });
    if green > 3.0 * red && green > GAP_COLOR_PIXELS {
        Some(GapColor::Green)
    } else if red > 3.0 * green && red > GAP_COLOR_PIXELS {
        Some(GapColor::Red)
    } else {
        None
    }
}

fn is_purple(pixel: &Rgb<u8>) -> bool {
    let (red, green, blue) = channels(pixel);
    let (highest, lowest) = (red.max(green).max(blue), red.min(green).min(blue));
    let range = highest - lowest;
    if highest <= 120 || range * 255 <= 60 * highest || highest != blue {
        return false;
    }
    let hue = 240.0 + 60.0 * f64::from(red - green) / f64::from(range);
    (224.0..=280.0).contains(&hue)
}

fn is_white(pixel: &Rgb<u8>) -> bool {
    let (red, green, blue) = channels(pixel);
    let lowest = red.min(green).min(blue);
    lowest > 140 && red.max(green).max(blue) - lowest < 40
}

/// Whether AC Evo writes this name in purple; `None` when there is no clear text.
pub fn purple_name(cell: &Cell) -> Option<bool> {
    if count(cell, is_purple) > PURPLE_PIXELS {
        Some(true)
    } else if count(cell, is_white) > PURPLE_PIXELS {
        Some(false)
    } else {
        None
    }
}

/// Marks the row with the highest share, when that share is high enough to be the player.
fn highlighted(shares: impl Iterator<Item = f64>, least: f64) -> Option<usize> {
    shares
        .enumerate()
        .max_by(|(_, a), (_, b)| a.total_cmp(b))
        .filter(|&(_, share)| share >= least)
        .map(|(row, _)| row)
}

/// AC Evo fills the player's position cell with red.
pub fn red_position_row(positions: &[Cell]) -> Option<usize> {
    highlighted(
        positions.iter().map(|cell| share(cell, is_strong_red)),
        PLAYER_CELL_SHARE,
    )
}

/// Forza writes the player's row in blue.
pub fn blue_name_row(names: &[Cell]) -> Option<usize> {
    let is_blue = |pixel: &Rgb<u8>| {
        let (red, green, blue) = channels(pixel);
        blue - red > 80 && green - red > 40
    };
    highlighted(
        names.iter().map(|cell| share(cell, is_blue)),
        PLAYER_TEXT_SHARE,
    )
}

/// Forza writes penalties in red, so a cell without red text has none.
pub fn has_red_text(cell: &Cell) -> bool {
    count(cell, |pixel| {
        let (red, green, blue) = channels(pixel);
        red - green.max(blue) > CLEAR_DIFFERENCE
    }) > RED_TEXT_PIXELS
}

/// AC Evo fills this cell with white behind a `P`.
pub fn has_pit_box(cell: &Cell) -> bool {
    share(cell, is_white) >= PIT_BOX_SHARE
}

/// Cuts the red AC Evo penalty box out of the cell.
pub fn red_box(cell: &Cell) -> Option<RgbImage> {
    let image = &cell.image;
    let is_box_column = |x: u32| {
        let red = (0..image.height())
            .filter(|&y| is_strong_red(image.get_pixel(x, y)))
            .count();
        red as f64 >= 0.6 * f64::from(image.height())
    };
    let first = (0..image.width()).find(|&x| is_box_column(x))?;
    let last = (first..image.width()).rev().find(|&x| is_box_column(x))?;
    let width = last + 1 - first;
    (f64::from(width) >= 10.0 * cell.scale.0)
        .then(|| imageops::crop_imm(image, first, 0, width, image.height()).to_image())
}

/// Cuts a Forza name before the crown icon that can follow it: one shape, lower than the text,
/// with a solid base.
pub fn without_crown(cell: Cell) -> RgbImage {
    match crown_start(&cell) {
        Some(end) => imageops::crop_imm(&cell.image, 0, 0, end, cell.image.height()).to_image(),
        None => cell.image,
    }
}

fn crown_start(cell: &Cell) -> Option<u32> {
    let image = &cell.image;
    let level = |x: u32, y: u32| image.get_pixel(x, y).0.into_iter().max().unwrap_or(0);
    let (lowest, highest) = image
        .pixels()
        .fold((u8::MAX, 0), |(lowest, highest), pixel| {
            let level = pixel.0.into_iter().max().unwrap_or(0);
            (lowest.min(level), highest.max(level))
        });
    let threshold = lowest.midpoint(highest);
    let is_ink = |x: u32, y: u32| level(x, y) > threshold;
    let has_ink = |x: &u32| (0..image.height()).any(|y| is_ink(*x, y));
    let top = |columns: std::ops::Range<u32>| {
        (0..image.height()).find(|&y| columns.clone().any(|x| is_ink(x, y)))
    };

    let end = (0..image.width()).rev().find(has_ink)? + 1;
    let start = (0..end).rev().find(|x| !has_ink(x))? + 1;
    let text_end = (0..start).rev().find(has_ink)? + 1;
    let (across, down) = cell.scale;
    let width = f64::from(end - start) / across;
    let space = f64::from(start - text_end) / across;
    let crown_top = top(start..end)?;
    let bottom = (0..image.height())
        .rev()
        .find(|&y| (start..end).any(|x| is_ink(x, y)))?
        + 1;
    let height = f64::from(bottom - crown_top) / down;
    let lower_than_text = f64::from(crown_top.saturating_sub(top(0..text_end)?)) / down;
    if !(12.0..=24.0).contains(&width)
        || !(8.0..=20.0).contains(&height)
        || space < 3.0
        || lower_than_text < 2.0
    {
        return None;
    }
    let base_width = (crown_top..bottom)
        .rev()
        .take((3.0 * down).ceil() as usize)
        .map(|y| (start..end).filter(|&x| is_ink(x, y)).count())
        .max()?;
    (base_width as f64 >= 0.8 * f64::from(end - start)).then_some(text_end + (start - text_end) / 2)
}
