//! Turns one picture of the board into the read that the backend validates.

use super::colors::{self, GapColor};
use super::layout::{Board, Cell, Column, Game, Hud, HudPart};
use super::recognize::{CellText, OcrText, Recognizer};
use image::{Rgb, RgbImage};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    version: u8,
    game_id: Game,
    sequence: u64,
    captured_ago_ms: u64,
    rows: Vec<Row>,
    /// Such as `4/13`.
    lap_count: Option<OcrText>,
    /// The letter of the fitted compound.
    tire: Option<OcrText>,
}

impl Read {
    pub fn new(
        game_id: Game,
        sequence: u64,
        captured_ago: std::time::Duration,
        rows: Vec<Row>,
        [lap_count, tire]: Hud<OcrText>,
    ) -> Self {
        let captured_ago_ms = captured_ago.as_millis().try_into().unwrap_or(u64::MAX);
        Self {
            version: 1,
            game_id,
            sequence,
            captured_ago_ms,
            rows,
            lap_count,
            tire,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub position: Option<OcrText>,
    pub name: Option<OcrText>,
    pub gap: Option<OcrText>,
    pub car_number: Option<OcrText>,
    pub gap_color: Option<GapColor>,
    pub penalty: Option<OcrText>,
    pub pit_stops: Option<OcrText>,
    pub off_lap: Option<bool>,
    pub in_pit: Option<bool>,
    pub is_player: Option<bool>,
}

pub trait Reader {
    fn rows(&mut self, board: &Board) -> Result<Vec<Row>, String>;

    fn hud(&mut self, part: HudPart, image: &RgbImage) -> Result<Option<OcrText>, String>;
}

/// Practice shows the time left and then the lap. The model sees no space between them, but seconds
/// always have two digits: `12:201` is `12:20 1`.
fn lap_after_time(mut text: String) -> String {
    if let Some(lap) = text.rfind(':').map(|colon| colon + 3) {
        if lap < text.len() {
            text.insert(lap, ' ');
        }
    }
    text
}

/// Only the compound's letter: the model can take the ring around it for a part of it.
fn inside_ring(image: &RgbImage) -> RgbImage {
    const RADIUS: f32 = 0.3;
    const MARGIN: f32 = 0.15;
    let (width, height) = (image.width() as f32, image.height() as f32);
    let (left, top) = ((width * MARGIN) as u32, (height * MARGIN) as u32);
    RgbImage::from_fn(
        image.width() - 2 * left,
        image.height() - 2 * top,
        |x, y| {
            let (x, y) = (x + left, y + top);
            let across = (x as f32 + 0.5) / width - 0.5;
            let down = (y as f32 + 0.5) / height - 0.5;
            if across.hypot(down) <= RADIUS {
                *image.get_pixel(x, y)
            } else {
                Rgb([0; 3])
            }
        },
    )
}

impl Reader for Recognizer {
    fn hud(&mut self, part: HudPart, image: &RgbImage) -> Result<Option<OcrText>, String> {
        match part {
            HudPart::LapCounter => {
                let count = self.read(image, CellText::LapCounter)?;
                Ok(count.map(|count| OcrText {
                    text: lap_after_time(count.text),
                    ..count
                }))
            }
            HudPart::Tire => {
                let letter = self.read(&inside_ring(image), CellText::Tire)?;
                Ok(letter.map(|letter| OcrText {
                    text: letter.text.to_uppercase(),
                    ..letter
                }))
            }
        }
    }

    fn rows(&mut self, board: &Board) -> Result<Vec<Row>, String> {
        let layout = board.game.layout();
        let columns = &layout.columns;
        let cells = |column: Column| {
            (0..layout.rows.count)
                .map(|row| board.cell(row, column))
                .collect::<Vec<Cell>>()
        };
        let (positions, names) = (cells(columns.position), cells(columns.name));
        let player = match board.game {
            Game::Forza => colors::blue_name_row(&names),
            Game::AcEvo => colors::red_position_row(&positions),
        };
        positions
            .iter()
            .zip(names)
            .enumerate()
            .map(|(row, (position, name))| {
                let gap = board.cell(row, columns.gap);
                let penalty = board.cell(row, columns.penalty);
                let (gap_color, off_lap, penalty) = match board.game {
                    Game::Forza => {
                        let penalty = colors::has_red_text(&penalty)
                            .then(|| self.read(&penalty.image, CellText::ForzaPenalty));
                        (None, None, penalty)
                    }
                    Game::AcEvo => {
                        let penalty = colors::red_box(&penalty)
                            .map(|penalty| self.read(&penalty, CellText::AcEvoPenalty));
                        (colors::gap_color(&gap), colors::purple_name(&name), penalty)
                    }
                };
                let name = if board.game == Game::Forza {
                    colors::without_crown(name)
                } else {
                    name.image
                };
                let mut number = |column: Option<Column>| {
                    column.map_or(Ok(None), |column| {
                        self.read(&board.cell(row, column).image, CellText::Number)
                    })
                };
                let (car_number, pit_stops) =
                    (number(columns.car_number)?, number(columns.pit_stops)?);
                let in_pit = columns
                    .pit_box
                    .map(|column| colors::has_pit_box(&board.cell(row, column)));
                Ok(Row {
                    position: self.read(&position.image, CellText::Number)?,
                    name: self.read(&name, CellText::Name)?,
                    gap: self.read(&gap.image, CellText::Gap)?,
                    car_number,
                    gap_color,
                    penalty: penalty.transpose()?.flatten(),
                    pit_stops,
                    off_lap,
                    in_pit,
                    is_player: player.map(|player| player == row),
                })
            })
            .collect()
    }
}
