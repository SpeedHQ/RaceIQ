//! Where each game puts the cells of its standings board.

use image::{imageops, RgbImage};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;

static LAYOUTS: LazyLock<HashMap<Game, Layout>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../../packages/shared/telemetry/live/screen-standings-layouts.json"
    ))
    .expect("the bundled standings layouts are valid")
});

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Game {
    #[serde(rename = "fm-2023")]
    Forza,
    #[serde(rename = "ac-evo")]
    AcEvo,
}

impl Game {
    pub fn layout(self) -> &'static Layout {
        &LAYOUTS[&self]
    }
}

/// Left and right edges in reference pixels from the left of the region.
pub type Column = [f64; 2];

#[derive(Deserialize)]
pub struct Layout {
    /// The game window for which the other sizes are given.
    pub window: Size,
    pub region: PixelRect,
    pub rows: Rows,
    pub columns: Columns,
    /// In the window.
    #[serde(flatten)]
    hud: HudLayout,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HudLayout {
    lap_counter: Option<PixelRect>,
    tire: Option<PixelRect>,
}

/// What is read beside the board.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HudPart {
    /// The current lap and the race length, or the time left of practice.
    LapCounter,
    /// The letter of the fitted tire compound.
    Tire,
}

impl HudPart {
    pub const ALL: [Self; 2] = [Self::LapCounter, Self::Tire];
}

/// One value for each of `HudPart::ALL`.
pub type Hud<T> = [Option<T>; 2];

impl Layout {
    /// `None` when the game does not show this part.
    pub fn hud(&self, part: HudPart) -> Option<PixelRect> {
        match part {
            HudPart::LapCounter => self.hud.lap_counter,
            HudPart::Tire => self.hud.tire,
        }
    }

    /// Every cell, from the top left of the region.
    pub fn cells(&self) -> impl Iterator<Item = PixelRect> + '_ {
        let Columns {
            position,
            name,
            gap,
            penalty,
            car_number,
            pit_stops,
            pit_box,
        } = self.columns;
        let columns = [
            Some(position),
            Some(name),
            car_number,
            Some(gap),
            Some(penalty),
            pit_stops,
            pit_box,
        ];
        (0..self.rows.count).flat_map(move |row| {
            let (y, height) = (
                self.rows.top + self.rows.step * row as f64,
                self.rows.height,
            );
            let cell = move |[left, right]: Column| PixelRect {
                x: left,
                y,
                width: right - left,
                height,
            };
            columns.into_iter().flatten().map(cell)
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct PixelRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize)]
pub struct Rows {
    top: f64,
    pub height: f64,
    step: f64,
    pub count: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Columns {
    pub position: Column,
    pub name: Column,
    pub gap: Column,
    pub penalty: Column,
    pub car_number: Option<Column>,
    pub pit_stops: Option<Column>,
    /// A white `P` box for a car in the pits.
    pub pit_box: Option<Column>,
}

/// Fractions of the game window's client area.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What is read from the game window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Areas {
    pub board: Region,
    /// `None` when the game does not show this part, or the driver never placed it.
    pub hud: Hud<Region>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PixelArea {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl Region {
    /// The whole pixels that cover this region, or `None` when nothing of the window is left.
    pub fn pixels(&self, (width, height): (u32, u32)) -> Option<PixelArea> {
        let span = |start: f64, length: f64, size: u32| {
            let first = (start * f64::from(size)).floor() as u32;
            let end = (((start + length) * f64::from(size)).ceil() as u32).min(size);
            (end > first).then(|| (first, end - first))
        };
        let (x, width) = span(self.x, self.width, width)?;
        let (y, height) = span(self.y, self.height, height)?;
        Some(PixelArea {
            x,
            y,
            width,
            height,
        })
    }
}

pub struct Board<'a> {
    pub game: Game,
    /// The pixels of `Region::pixels`.
    image: &'a RgbImage,
    offset: (f64, f64),
    scale: (f64, f64),
}

impl<'a> Board<'a> {
    pub fn new(
        game: Game,
        region: &Region,
        window: (u32, u32),
        image: &'a RgbImage,
    ) -> Option<Self> {
        let area = region.pixels(window)?;
        let (width, height) = (f64::from(window.0), f64::from(window.1));
        let size = &game.layout().region;
        Some(Self {
            game,
            image,
            offset: (
                region.x * width - f64::from(area.x),
                region.y * height - f64::from(area.y),
            ),
            scale: (
                region.width * width / size.width,
                region.height * height / size.height,
            ),
        })
    }

    pub fn cell(&self, row: usize, [left, right]: Column) -> Cell {
        let rows = &self.game.layout().rows;
        let top = rows.top + rows.step * row as f64;
        let span = |start: f64, end: f64, offset: f64, scale: f64, limit: u32| {
            let first = ((offset + start * scale).round() as u32).min(limit.saturating_sub(1));
            let end =
                ((offset + end * scale).round() as u32).clamp(first + 1, limit.max(first + 1));
            (first, end - first)
        };
        let (x, width) = span(left, right, self.offset.0, self.scale.0, self.image.width());
        let (y, height) = span(
            top,
            top + rows.height,
            self.offset.1,
            self.scale.1,
            self.image.height(),
        );
        Cell {
            image: imageops::crop_imm(self.image, x, y, width, height).to_image(),
            scale: self.scale,
        }
    }
}

pub struct Cell {
    pub image: RgbImage,
    /// Pixels for each reference pixel, across and down.
    pub scale: (f64, f64),
}
