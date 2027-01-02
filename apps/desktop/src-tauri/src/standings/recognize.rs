//! Text recognition with two PaddleOCR models on the CPU.
//!
//! Keep `ort` on its CPU provider: with the crate's `api-22` feature its automatic device
//! selection read `-4.0` as `-40` without an error.

use self::engine::Engine;
use image::{imageops, RgbImage};
use serde::Serialize;
use std::panic::catch_unwind;
use std::path::Path;

/// Reads everything but names: keeps the signs, decimal points and small digits that the other
/// model loses.
pub const NUMBER_MODEL: &str = "en_PP-OCRv5_rec_mobile.onnx";
/// Far better at names.
pub const NAME_MODEL: &str = "ch_PP-OCRv4_rec_infer.onnx";

const INPUT_HEIGHT: u32 = 48;
const WIDTH_STEP: u32 = 8;
const DID_NOT_FINISH: &str = "DNF";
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
    LapCounter,
    Tire,
}

impl CellText {
    fn allowed(self) -> Option<&'static str> {
        match self {
            Self::Name => None,
            Self::Number => Some("0123456789"),
            Self::Gap => Some("+-0123456789.:"),
            Self::ForzaPenalty => Some("+0123456789. MIK"),
            Self::AcEvoPenalty => Some("+0123456789.sDT"),
            Self::LapCounter => Some("0123456789/:"),
            // The model shares its confidence between a letter and its small form.
            Self::Tire => Some("SMHWsmhw"),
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
            Ok(Self {
                numbers: Model::open(directory, NUMBER_MODEL)?,
                names: Model::open(directory, NAME_MODEL)?,
            })
        })
        .unwrap_or_else(|_| Err("ONNX Runtime could not start".into()))
    }

    /// `None` when the cell has no text.
    pub fn read(&mut self, image: &RgbImage, cell: CellText) -> Result<Option<OcrText>, String> {
        let model = if matches!(cell, CellText::Name) {
            &mut self.names
        } else {
            &mut self.numbers
        };
        model.read(image, cell)
    }
}

struct Model {
    engine: Engine,
    characters: Vec<String>,
}

impl Model {
    fn open(directory: &Path, file: &str) -> Result<Self, String> {
        let engine = Engine::open(directory, file)?;
        let mut characters: Vec<String> = engine
            .characters()?
            .ok_or("the recognition model has no character list")?
            .trim_end_matches(['\r', '\n'])
            .split('\n')
            .map(|character| character.trim_end_matches('\r').to_owned())
            .collect();
        characters.push(" ".into());
        Ok(Self { engine, characters })
    }

    fn read(&mut self, image: &RgbImage, cell: CellText) -> Result<Option<OcrText>, String> {
        let classes = self.characters.len() + 1;
        self.engine.run(model_input(image), |shape, scores| {
            if shape.last().copied() != i64::try_from(classes).ok() {
                return Err("the recognition model does not match its character list".into());
            }
            Ok(match cell {
                CellText::Gap => decode_gap(scores, &self.characters),
                _ => decode(scores, &self.characters, cell.allowed()),
            })
        })?
    }
}

/// Four dimensions and their values.
type Input = ([usize; 4], Vec<f32>);

/// Planar blue, green, red values from -1 to 1, 48 pixels high.
fn model_input(image: &RgbImage) -> Input {
    let width = (INPUT_HEIGHT * image.width())
        .div_ceil(image.height() * WIDTH_STEP)
        .max(INPUT_HEIGHT / WIDTH_STEP)
        * WIDTH_STEP;
    let resized = imageops::resize(image, width, INPUT_HEIGHT, imageops::FilterType::CatmullRom);
    let mut values = Vec::with_capacity(3 * (width * INPUT_HEIGHT) as usize);
    for channel in [2, 1, 0] {
        values.extend(
            resized
                .pixels()
                .map(|pixel| f32::from(pixel.0[channel]) / 127.5 - 1.0),
        );
    }
    ([1, 3, INPUT_HEIGHT as usize, width as usize], values)
}

/// A gap cell holds a number or `DNF`. The letters are decoded apart from the digits, so that they
/// can never replace one inside a number.
pub fn decode_gap(scores: &[f32], characters: &[String]) -> Option<OcrText> {
    let number = decode(scores, characters, CellText::Gap.allowed());
    let confidence = number.as_ref().map_or(0.0, |number| number.confidence);
    decode(scores, characters, Some(DID_NOT_FINISH))
        .filter(|dnf| dnf.text == DID_NOT_FINISH && dnf.confidence > confidence)
        .or(number)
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
        let best = classes.iter().copied().fold(0, |best, class| {
            if step[class] > step[best] {
                class
            } else {
                best
            }
        });
        if best != 0 && best != previous {
            text.push_str(&characters[best - 1]);
            total += step[best];
            emitted += 1;
        }
        previous = best;
    }
    let text: String = text.trim().chars().take(LONGEST_TEXT).collect();
    (!text.is_empty()).then(|| OcrText {
        text,
        confidence: (total / emitted as f32).clamp(0.0, 1.0),
    })
}

#[cfg(any(windows, test))]
mod engine {
    use super::Input;
    use ort::environment::Environment;
    use ort::session::Session;
    use ort::value::Tensor;
    use std::path::Path;
    use std::sync::{Mutex, PoisonError};

    #[cfg(windows)]
    const RUNTIME: &str = "onnxruntime.dll";

    pub struct Engine(Session);

    impl Engine {
        pub fn open(directory: &Path, file: &str) -> Result<Self, String> {
            Session::builder(&environment(directory)?)
                .map_err(|error| error.to_string())?
                .with_intra_threads(1)
                .map_err(|error| error.to_string())?
                .with_inter_threads(1)
                .map_err(|error| error.to_string())?
                .commit_from_file(directory.join(file))
                .map(Self)
                .map_err(|error| error.to_string())
        }

        /// One character on each line.
        pub fn characters(&self) -> Result<Option<String>, String> {
            Ok(self
                .0
                .metadata()
                .map_err(|error| error.to_string())?
                .custom("character"))
        }

        /// Gives `use_scores` the shape and the values of the first output.
        pub fn run<T>(
            &mut self,
            input: Input,
            use_scores: impl FnOnce(&[i64], &[f32]) -> T,
        ) -> Result<T, String> {
            let input = Tensor::from_array(input).map_err(|error| error.to_string())?;
            let outputs = self
                .0
                .run(ort::inputs![input])
                .map_err(|error| error.to_string())?;
            let (shape, scores) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|error| error.to_string())?;
            Ok(use_scores(shape, scores))
        }
    }

    /// `ort` loads the file without looking next to it for the Visual C++ runtime that it needs, and
    /// not every PC has that installed. Windows gives `ort` the module that is already loaded.
    #[cfg(windows)]
    fn preload(runtime: &Path) -> Result<(), String> {
        use windows::core::HSTRING;
        use windows::Win32::System::LibraryLoader::{
            LoadLibraryExW, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
        };
        // SAFETY: loads the app's own file by its absolute path, and it stays loaded.
        unsafe {
            LoadLibraryExW(
                &HSTRING::from(runtime.as_os_str()),
                None,
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            )
        }
        .map(drop)
        .map_err(|error| format!("could not load {}: {error}", runtime.display()))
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
        let builder = {
            let runtime =
                std::path::absolute(directory.join(RUNTIME)).map_err(|error| error.to_string())?;
            preload(&runtime)?;
            ort::init_from(runtime).map_err(|error| error.to_string())?
        };
        #[cfg(not(windows))]
        let builder = {
            let _ = directory;
            ort::init()
        };
        let environment = builder
            .with_name("raceiq-standings")
            .with_telemetry(false)
            .build()
            .map_err(|error| error.to_string())?;
        Ok(shared.insert(environment).clone())
    }
}

/// The app has `ort` only where it can read the screen. Elsewhere it is a test dependency, because
/// the tests' `download-binaries` cannot be combined with the app's `load-dynamic`.
#[cfg(not(any(windows, test)))]
mod engine {
    use super::Input;
    use std::path::Path;

    pub enum Engine {}

    impl Engine {
        pub fn open(_: &Path, _: &str) -> Result<Self, String> {
            Err("this system has no text recognition".into())
        }

        pub fn characters(&self) -> Result<Option<String>, String> {
            match *self {}
        }

        pub fn run<T>(
            &mut self,
            _: Input,
            _: impl FnOnce(&[i64], &[f32]) -> T,
        ) -> Result<T, String> {
            match *self {}
        }
    }
}
