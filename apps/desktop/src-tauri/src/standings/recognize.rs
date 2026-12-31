//! Text recognition with two PaddleOCR models on the CPU.
//!
//! Keep `ort` on its CPU provider: with the crate's `api-22` feature its automatic device
//! selection read `-4.0` as `-40` without an error.

use image::{imageops, RgbImage};
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use serde::Serialize;
use std::panic::catch_unwind;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

/// Reads everything but names: keeps the signs, decimal points and small digits that the other
/// model loses.
pub const NUMBER_MODEL: &str = "en_PP-OCRv5_rec_mobile.onnx";
/// Far better at names.
pub const NAME_MODEL: &str = "ch_PP-OCRv4_rec_infer.onnx";
#[cfg(windows)]
const RUNTIME: &str = "onnxruntime.dll";

const INPUT_HEIGHT: u32 = 48;
const WIDTH_STEP: u32 = 8;
const LONGEST_TEXT: usize = 80;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct OcrText {
    pub text: String,
    pub confidence: f32,
}

/// What a cell can contain. Other characters are ignored while decoding.
#[derive(Clone, Copy)]
pub enum CellText {
    Name,
    Number,
    Gap,
    ForzaPenalty,
    AcEvoPenalty,
}

impl CellText {
    fn allowed(self) -> Option<&'static str> {
        match self {
            Self::Name => None,
            Self::Number => Some("0123456789"),
            Self::Gap => Some("+-0123456789.:"),
            Self::ForzaPenalty => Some("+0123456789. MIK"),
            Self::AcEvoPenalty => Some("+0123456789.sDT"),
        }
    }
}

pub struct Recognizer {
    numbers: Model,
    names: Model,
}

impl Recognizer {
    /// `ort` panics on some broken runtime files. That must not end the thread that reports the failure.
    pub fn open(directory: &Path) -> Result<Self, String> {
        catch_unwind(|| {
            let environment = environment(directory)?;
            Ok(Self {
                numbers: Model::open(&environment, &directory.join(NUMBER_MODEL))?,
                names: Model::open(&environment, &directory.join(NAME_MODEL))?,
            })
        })
        .unwrap_or_else(|_| Err("ONNX Runtime could not start".into()))
    }

    /// `None` when the cell has no text.
    pub fn read(&mut self, image: &RgbImage, cell: CellText) -> Result<Option<OcrText>, String> {
        let model = if matches!(cell, CellText::Name) { &mut self.names } else { &mut self.numbers };
        model.read(image, cell.allowed())
    }
}

/// `ort` allows one environment for each process, even after the first one is dropped. A failed
/// start is not kept, so the next call tries again.
fn environment(directory: &Path) -> Result<Environment, String> {
    static ENVIRONMENT: Mutex<Option<Environment>> = Mutex::new(None);
    let mut shared = ENVIRONMENT.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(environment) = &*shared {
        return Ok(environment.clone());
    }
    #[cfg(windows)]
    let builder = ort::init_from(directory.join(RUNTIME)).map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    let builder = {
        let _ = directory;
        ort::init()
    };
    let environment =
        builder.with_name("raceiq-standings").with_telemetry(false).build().map_err(|error| error.to_string())?;
    Ok(shared.insert(environment).clone())
}

struct Model {
    session: Session,
    characters: Vec<String>,
}

impl Model {
    fn open(environment: &Environment, path: &Path) -> Result<Self, String> {
        let session = Session::builder(environment)
            .map_err(|error| error.to_string())?
            .with_intra_threads(1)
            .map_err(|error| error.to_string())?
            .with_inter_threads(1)
            .map_err(|error| error.to_string())?
            .commit_from_file(path)
            .map_err(|error| error.to_string())?;
        let mut characters: Vec<String> = session
            .metadata()
            .map_err(|error| error.to_string())?
            .custom("character")
            .ok_or("the recognition model has no character list")?
            .trim_end_matches(['\r', '\n'])
            .split('\n')
            .map(|character| character.trim_end_matches('\r').to_owned())
            .collect();
        characters.push(" ".into());
        Ok(Self { session, characters })
    }

    fn read(&mut self, image: &RgbImage, allowed: Option<&str>) -> Result<Option<OcrText>, String> {
        let input = Tensor::from_array(model_input(image)).map_err(|error| error.to_string())?;
        let outputs = self.session.run(ort::inputs![input]).map_err(|error| error.to_string())?;
        let (shape, scores) = outputs[0].try_extract_tensor::<f32>().map_err(|error| error.to_string())?;
        let classes = self.characters.len() + 1;
        if shape.last().copied() != i64::try_from(classes).ok() {
            return Err("the recognition model does not match its character list".into());
        }
        Ok(decode(scores, &self.characters, allowed))
    }
}

/// Planar blue, green, red values from -1 to 1, 48 pixels high.
fn model_input(image: &RgbImage) -> ([usize; 4], Vec<f32>) {
    let width = (INPUT_HEIGHT * image.width())
        .div_ceil(image.height() * WIDTH_STEP)
        .max(INPUT_HEIGHT / WIDTH_STEP)
        * WIDTH_STEP;
    let resized = imageops::resize(image, width, INPUT_HEIGHT, imageops::FilterType::CatmullRom);
    let mut values = Vec::with_capacity(3 * (width * INPUT_HEIGHT) as usize);
    for channel in [2, 1, 0] {
        values.extend(resized.pixels().map(|pixel| f32::from(pixel.0[channel]) / 127.5 - 1.0));
    }
    ([1, 3, INPUT_HEIGHT as usize, width as usize], values)
}

/// Greedy CTC decoding. Class 0 is blank and class `n` is `characters[n - 1]`. The confidence is
/// the model's own score for each chosen character, so a forced choice stays visibly weak.
pub fn decode(scores: &[f32], characters: &[String], allowed: Option<&str>) -> Option<OcrText> {
    let classes: Vec<usize> = std::iter::once(0)
        .chain((1..=characters.len()).filter(|&class| {
            allowed.is_none_or(|allowed| {
                let character = &characters[class - 1];
                !character.is_empty() && allowed.contains(character.as_str())
            })
        }))
        .collect();
    let (mut text, mut total, mut emitted, mut previous) = (String::new(), 0.0, 0, 0);
    for step in scores.chunks_exact(characters.len() + 1) {
        let best = classes.iter().copied().fold(0, |best, class| if step[class] > step[best] { class } else { best });
        if best != 0 && best != previous {
            text.push_str(&characters[best - 1]);
            total += step[best];
            emitted += 1;
        }
        previous = best;
    }
    let text: String = text.trim().chars().take(LONGEST_TEXT).collect();
    (!text.is_empty()).then(|| OcrText { text, confidence: (total / emitted as f32).clamp(0.0, 1.0) })
}
