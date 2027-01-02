use super::board_box::BoxLimits;
use super::client::{Client, EditRequest};
use super::colors::{gap_color, has_pit_box, red_box, without_crown, GapColor};
use super::edit_window::{EditWindow, Events};
use super::editor::{EditorEvent, Reply};
use super::layout::{Areas, Board, Cell, Game, HudPart, PixelRect, Region, Size};
use super::pixels::{to_rgb, PixelFormat};
use super::platform::game_window::{choose, Candidate};
use super::platform::{Failure, Screen, Shot};
use super::read::{Reader, Row};
use super::recognize::{decode, decode_gap, OcrText, Recognizer, NAME_MODEL};
use super::worker::{Timing, Worker};
use image::{Rgb, RgbImage};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Url;

mod editor;

const WHOLE_WINDOW: Region = Region {
    x: 0.0,
    y: 0.0,
    width: 1.0,
    height: 1.0,
};
const BLACK: Rgb<u8> = Rgb([0, 0, 0]);
const WHITE: Rgb<u8> = Rgb([240, 240, 240]);
const RED: Rgb<u8> = Rgb([225, 10, 20]);

fn fill(
    image: &mut RgbImage,
    (left, right): (u32, u32),
    (top, bottom): (u32, u32),
    color: Rgb<u8>,
) {
    for y in top..bottom {
        for x in left..right {
            image.put_pixel(x, y, color);
        }
    }
}

fn cell(image: RgbImage) -> Cell {
    Cell {
        image,
        scale: (1.0, 1.0),
    }
}

/// `None` when the models are not downloaded.
fn models() -> Option<PathBuf> {
    let models = Path::new(env!("CARGO_MANIFEST_DIR")).join("../standings-models");
    if models.join(NAME_MODEL).exists() {
        return Some(models);
    }
    eprintln!("Skipped: run `bun run --cwd apps/desktop standings:files` to download the models");
    None
}

fn fixture(file: &str) -> RgbImage {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/standings")
        .join(file);
    image::open(path).unwrap().to_rgb8()
}

#[test]
fn the_models_open_again_after_they_were_released() {
    let Some(models) = models() else { return };
    let image = fixture("forza.png");
    let board = Board::new(Game::Forza, &WHOLE_WINDOW, image.dimensions(), &image).unwrap();
    assert!(Recognizer::open(Path::new("no such folder")).is_err());
    for _ in 0..3 {
        let rows = Recognizer::open(&models).unwrap().rows(&board).unwrap();
        assert_eq!(rows[3].gap.as_ref().unwrap().text, "-4.0");
        assert_eq!(rows[3].name.as_ref().unwrap().text, "slowtyre77");
    }
}

/// Reads the synthetic boards in `tests/fixtures/standings`: free font, invented names.
#[test]
fn recognizes_every_character_of_both_boards() {
    let Some(models) = models() else { return };
    let mut recognizer = Recognizer::open(&models).unwrap();
    let mut read = |game: Game, file: &str| -> Vec<Value> {
        let image = fixture(file);
        let board = Board::new(game, &WHOLE_WINDOW, image.dimensions(), &image).unwrap();
        let text = |text: &Option<OcrText>| text.as_ref().map(|text| text.text.clone());
        // Forza shows `--` for the player, which can also read as nothing.
        let gap = |row: &Row| text(&row.gap).filter(|gap| gap != "--");
        recognizer
            .rows(&board)
            .unwrap()
            .iter()
            .map(|row| {
                json!([
                    text(&row.position),
                    text(&row.name),
                    text(&row.car_number),
                    gap(row),
                    row.gap_color,
                    text(&row.penalty),
                    text(&row.pit_stops),
                    row.off_lap,
                    row.in_pit,
                    row.is_player,
                ])
            })
            .collect()
    };
    assert_eq!(
        read(Game::Forza, "forza.png"),
        [
            json!([
                "1",
                "Copper Fox",
                null,
                "+26.2",
                null,
                null,
                "0",
                null,
                null,
                false
            ]),
            json!([
                "8",
                "NovaPine42",
                null,
                "+0.9",
                null,
                "+4.00",
                "0",
                null,
                null,
                false
            ]),
            json!([
                "9",
                "Test Driver",
                null,
                null,
                null,
                null,
                "0",
                null,
                null,
                true
            ]),
            json!([
                "10",
                "slowtyre77",
                null,
                "-4.0",
                null,
                "0.009 MI",
                "0",
                null,
                null,
                false
            ]),
        ]
    );
    assert_eq!(
        read(Game::AcEvo, "ac-evo.png"),
        [
            json!([
                "12",
                "Robin Sample",
                "21",
                "-16.6",
                "green",
                "+15.0s",
                null,
                true,
                true,
                false
            ]),
            json!([
                "2",
                "Alex Example",
                "14",
                "-1.9",
                "green",
                null,
                null,
                false,
                false,
                false
            ]),
            json!([
                "3",
                "Kim Placeholder",
                "3",
                "01:18.411",
                "green",
                null,
                null,
                false,
                false,
                false
            ]),
            json!([
                "4",
                "Test Driver",
                "13",
                "+0.0",
                null,
                null,
                null,
                false,
                false,
                true
            ]),
            json!([
                "5",
                "Jo Fixture",
                "7",
                "+10.1",
                "red",
                "DT",
                null,
                false,
                false,
                false
            ]),
            json!([
                "13",
                "Max Mustermann",
                "2",
                "+13.5",
                "red",
                "+5.0s",
                null,
                true,
                false,
                false
            ]),
            json!(["6", "Sam Demo", "18", "+18.2", "red", null, null, false, false, false]),
        ]
    );
}

#[test]
fn small_boxes_open_at_the_same_distance_to_their_corner_in_every_window() {
    let place = |part, width, height| {
        let limits = BoxLimits::hud(part, Game::Forza, Size { width, height })?;
        let PixelRect {
            x,
            y,
            width,
            height,
        } = limits.default_box();
        Some([x, y, width, height].map(f64::round))
    };
    use HudPart::{LapCounter, Tire};
    for (part, width, height, shown) in [
        (LapCounter, 1920.0, 1080.0, [1360.0, 64.0, 202.0, 50.0]),
        (LapCounter, 3840.0, 2160.0, [2720.0, 128.0, 404.0, 100.0]),
        (LapCounter, 2560.0, 1080.0, [2000.0, 64.0, 202.0, 50.0]),
        (Tire, 1920.0, 1080.0, [1563.0, 1011.0, 44.0, 44.0]),
        (Tire, 3840.0, 2160.0, [3126.0, 2022.0, 88.0, 88.0]),
        (Tire, 1920.0, 1200.0, [1563.0, 1131.0, 44.0, 44.0]),
    ] {
        assert_eq!(place(part, width, height), Some(shown));
    }
    let full_hd = Size {
        width: 1920.0,
        height: 1080.0,
    };
    for part in HudPart::ALL {
        assert!(BoxLimits::hud(part, Game::AcEvo, full_hd).is_none());
    }
}

#[test]
fn reads_the_lap_counter_the_time_left_of_practice_and_the_tire() {
    let Some(models) = models() else { return };
    let mut recognizer = Recognizer::open(&models).unwrap();
    for (picture, part, text) in [
        ("forza-lap.png", HudPart::LapCounter, "4/13"),
        ("forza-practice.png", HudPart::LapCounter, "12:20 1"),
        ("forza-tire-medium.png", HudPart::Tire, "M"),
        ("forza-tire-wet.png", HudPart::Tire, "W"),
        ("forza-tire-wet-shifted.png", HudPart::Tire, "W"),
    ] {
        let read = recognizer.hud(part, &fixture(picture)).unwrap().unwrap();
        assert_eq!(read.text, text);
        assert!(read.confidence >= 0.7, "{picture} {}", read.confidence);
    }
    let without_badge = fixture("forza-lap.png");
    let read = recognizer.hud(HudPart::Tire, &without_badge).unwrap();
    assert!(read.is_none_or(|read| read.confidence < 0.7));
}

#[test]
fn reads_dnf_in_a_gap_cell_and_keeps_the_other_gaps() {
    let Some(models) = models() else { return };
    let image = fixture("forza-dnf.png");
    let board = Board::new(Game::Forza, &WHOLE_WINDOW, image.dimensions(), &image).unwrap();
    let rows = Recognizer::open(&models).unwrap().rows(&board).unwrap();
    let gaps = [0, 1, 3].map(|row: usize| rows[row].gap.clone().unwrap());
    assert_eq!(
        gaps.each_ref().map(|gap| gap.text.as_str()),
        ["+26.2", "+0.9", "DNF"]
    );
    assert!(gaps[2].confidence >= 0.8, "{}", gaps[2].confidence);
}

#[test]
fn a_gap_is_dnf_only_when_the_letters_are_clearer_than_a_number() {
    let characters: Vec<String> = ["D", "N", "F", "1", "0"].map(String::from).to_vec();
    let read = |letters: f32, digits: f32| {
        let scores = [
            [0.0, letters, 0.0, 0.0, 0.0, digits],
            [0.0, 0.0, letters, 0.0, digits, 0.0],
            [0.0, 0.0, 0.0, letters, 0.0, digits],
        ]
        .concat();
        decode_gap(&scores, &characters).unwrap().text
    };
    assert_eq!(read(0.9, 0.1), "DNF");
    assert_eq!(read(0.4, 0.6), "010");
}

#[test]
fn decoding_ignores_characters_the_cell_cannot_contain_and_keeps_the_models_own_score() {
    let characters: Vec<String> = ["x", "+", "1"].map(String::from).to_vec();
    // Steps: a stray symbol, a weak sign behind the same symbol, then 1, 1 (held), blank, 1.
    let scores = [
        [0.10, 0.90, 0.00, 0.00],
        [0.05, 0.55, 0.40, 0.00],
        [0.00, 0.00, 0.00, 1.00],
        [0.00, 0.00, 0.00, 1.00],
        [1.00, 0.00, 0.00, 0.00],
        [0.00, 0.00, 0.00, 1.00],
    ]
    .concat();

    assert_eq!(decode(&scores, &characters, None).unwrap().text, "x11");
    let gap = decode(&scores, &characters, Some("+1")).unwrap();
    assert_eq!(gap.text, "+11");
    assert!((gap.confidence - 0.8).abs() < 1e-6, "{}", gap.confidence);
    assert_eq!(decode(&scores[..4], &characters, Some("1")), None);
}

#[test]
fn cells_scale_with_the_window() {
    let region = Region {
        x: 0.1,
        y: 0.1,
        width: 476.0 / 1920.0,
        height: 191.0 / 1080.0,
    };
    for window in [(1280, 720), (1920, 1080), (2560, 1440), (3840, 2160)] {
        let area = region.pixels(window).unwrap();
        let mut image = RgbImage::from_pixel(area.width, area.height, WHITE);
        let scale = f64::from(window.0) / 1920.0;
        let edge = |reference: f64| (reference * scale).round() as u32;
        fill(
            &mut image,
            (edge(243.0), edge(339.0)),
            (edge(119.0), edge(146.0)),
            RED,
        );
        let gap = Board::new(Game::Forza, &region, window, &image)
            .unwrap()
            .cell(2, Game::Forza.layout().columns.gap);
        let (width, height) = gap.image.dimensions();
        assert_eq!(
            *gap.image.get_pixel(width / 2, height / 2),
            RED,
            "{window:?}"
        );
        assert_eq!(*gap.image.get_pixel(0, 0), WHITE, "{window:?}");
        assert_eq!(
            *gap.image.get_pixel(width - 1, height - 1),
            WHITE,
            "{window:?}"
        );
    }
    assert_eq!(Region { x: 1.0, ..region }.pixels((1920, 1080)), None);
}

#[test]
fn only_a_crown_is_cut_from_the_end_of_a_name() {
    let mut name = RgbImage::from_pixel(184, 35, BLACK);
    fill(&mut name, (4, 40), (6, 28), WHITE);
    assert_eq!(without_crown(cell(name.clone())).width(), 184);

    let mut last_word = name.clone();
    fill(&mut last_word, (50, 66), (6, 24), WHITE);
    assert_eq!(without_crown(cell(last_word)).width(), 184);

    fill(&mut name, (50, 66), (13, 28), WHITE);
    assert_eq!(without_crown(cell(name)).width(), 45);
}

#[test]
fn the_penalty_box_is_found_beside_the_pit_box() {
    let mut penalty = RgbImage::from_pixel(62, 18, BLACK);
    fill(&mut penalty, (2, 10), (0, 18), WHITE);
    assert!(red_box(&cell(penalty.clone())).is_none());

    fill(&mut penalty, (12, 46), (0, 18), RED);
    fill(&mut penalty, (20, 38), (2, 16), WHITE);
    let found = red_box(&cell(penalty)).unwrap();
    assert_eq!(found.width(), 34);
    assert_eq!(*found.get_pixel(0, 0), RED);
}

#[test]
fn a_car_is_in_the_pits_when_its_cell_is_filled_with_white() {
    let mut pit = RgbImage::from_pixel(8, 18, BLACK);
    fill(&mut pit, (3, 5), (4, 14), WHITE);
    assert!(!has_pit_box(&cell(pit.clone())));

    fill(&mut pit, (0, 8), (0, 18), WHITE);
    fill(&mut pit, (3, 5), (4, 14), BLACK);
    assert!(has_pit_box(&cell(pit)));
}

#[test]
fn a_gap_color_is_only_reported_when_one_color_dominates() {
    let gap = |colors: &[Rgb<u8>]| {
        let mut image = RgbImage::from_pixel(50, 18, BLACK);
        for (index, color) in colors.iter().enumerate() {
            let left = 10 * index as u32;
            fill(&mut image, (left, left + 5), (4, 14), *color);
        }
        gap_color(&cell(image))
    };
    let green = Rgb([70, 215, 120]);
    assert_eq!(gap(&[green]), Some(GapColor::Green));
    assert_eq!(gap(&[Rgb([235, 110, 95])]), Some(GapColor::Red));
    assert_eq!(gap(&[green, RED]), None);
    assert_eq!(gap(&[WHITE]), None);
}

#[test]
fn row_padding_is_not_part_of_the_picture() {
    let bytes = [
        1, 2, 3, 255, 4, 5, 6, 255, 9, 9, 9, 9, 7, 8, 9, 255, 10, 11, 12, 255,
    ];
    let image = to_rgb(&bytes, PixelFormat::Rgba8, 2, 2, 12).unwrap();
    assert_eq!(image.into_raw(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
}

#[test]
fn hdr_white_text_is_not_clipped_together_with_darker_colors() {
    let half = |bits: u16| bits.to_le_bytes();
    // Half floats: 0x4113 is 2.54 (203 nits), 0x3c00 is 1.0 (80 nits), 0x5640 is 100.0, 0xbc00 is -1.0.
    let pixels = [
        [0x4113, 0x3c00, 0x0000, 0x3c00],
        [0x5640, 0xbc00, 0x7e00, 0x3c00],
    ];
    let mut bytes: Vec<u8> = pixels
        .iter()
        .flatten()
        .flat_map(|&bits| half(bits))
        .collect();
    bytes.extend([0xff; 8]);
    let image = to_rgb(&bytes, PixelFormat::HdrRgba16F, 2, 1, 24).unwrap();
    assert_eq!(image.into_raw(), [255, 168, 0, 255, 0, 0]);
}

type Requests = Arc<Mutex<Vec<(String, Value)>>>;

const HOLD: Duration = Duration::from_millis(30);

/// A loopback backend. `answer` gets the method with the last part of the path, and all requests so
/// far; its `status` replaces 200. Like the real one, it holds a config request with `after` until the config changes.
struct FakeBackend {
    url: Url,
    requests: Requests,
}

impl FakeBackend {
    fn start(answer: impl Fn(&str, &[(String, Value)]) -> Value + Send + Sync + 'static) -> Self {
        Self::holding(HOLD, answer)
    }

    fn holding(
        hold: Duration,
        answer: impl Fn(&str, &[(String, Value)]) -> Value + Send + Sync + 'static,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!(
            "http://{}/?from=launch",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let requests = Requests::default();
        let (seen, answer, last_config) = (
            requests.clone(),
            Arc::new(answer),
            Arc::new(Mutex::new(Value::Null)),
        );
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (seen, answer, last_config) =
                    (seen.clone(), answer.clone(), last_config.clone());
                std::thread::spawn(move || {
                    let mut stream = BufReader::new(stream.unwrap());
                    let (request, body) = receive(&mut stream);
                    let hold = if request == "GET config" && !body.is_null() {
                        hold
                    } else {
                        Duration::ZERO
                    };
                    seen.lock().unwrap().push((request.clone(), body));
                    let deadline = Instant::now() + hold;
                    let mut reply = answer(&request, &seen.lock().unwrap());
                    while Instant::now() < deadline && reply == *last_config.lock().unwrap() {
                        std::thread::sleep(Duration::from_millis(1));
                        reply = answer(&request, &seen.lock().unwrap());
                    }
                    if request == "GET config" {
                        *last_config.lock().unwrap() = reply.clone();
                    }
                    let status = reply["status"].as_u64().unwrap_or(200);
                    let reply = reply.to_string();
                    // The worker may have stopped while its request was held.
                    let _ = write!(stream.get_mut(), "HTTP/1.1 {status} Status\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
                });
            }
        });
        Self { url, requests }
    }

    fn bodies(&self, request: &str) -> Vec<Value> {
        let requests = self.requests.lock().unwrap();
        requests
            .iter()
            .filter(|(name, _)| name == request)
            .map(|(_, body)| body.clone())
            .collect()
    }

    fn wait_for(&self, request: &str, count: usize) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while self.bodies(request).len() < count {
            assert!(
                Instant::now() < deadline,
                "no {count} x {request}: {:?}",
                self.requests.lock().unwrap()
            );
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

/// Returns the method with the last part of the path, and the body, or `after` for a config request.
fn receive(stream: &mut impl BufRead) -> (String, Value) {
    let mut line = String::new();
    stream.read_line(&mut line).unwrap();
    let mut parts = line.split(' ');
    let method = parts.next().unwrap();
    let path = parts
        .next()
        .unwrap()
        .strip_prefix("/api/live/screen-standings/")
        .unwrap();
    let (path, after) = path
        .split_once("?after=")
        .map_or((path, None), |(path, after)| (path, Some(after)));
    let mut length = 0;
    loop {
        let mut header = String::new();
        stream.read_line(&mut header).unwrap();
        if header.trim().is_empty() {
            break;
        }
        let (name, value) = header.split_once(':').unwrap();
        if name.eq_ignore_ascii_case("content-length") {
            length = value.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body).unwrap();
    let body = if path == "config" {
        after.map_or(Value::Null, |after| json!(after.parse::<u64>().unwrap()))
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!(length))
    };
    (format!("{method} {path}"), body)
}

#[derive(Default)]
struct ScreenLog {
    shots: Vec<(Game, Areas)>,
    taken: Vec<Instant>,
    is_missing: bool,
    is_resizing: bool,
}

#[derive(Clone, Default)]
struct FakeScreen(Arc<Mutex<ScreenLog>>);

impl Screen for FakeScreen {
    fn shot(&mut self, game: Game, areas: Areas) -> Result<Shot, Failure> {
        let mut log = self.0.lock().unwrap();
        log.shots.push((game, areas));
        log.taken.push(Instant::now());
        if log.is_missing {
            return Err(Failure::WindowNotFound);
        }
        if log.is_resizing {
            return Err("the window is changing size".to_owned().into());
        }
        let window = (192, 108);
        let area = areas.board.pixels(window).unwrap();
        let image = RgbImage::from_pixel(area.width, area.height, WHITE);
        Ok(Shot {
            image,
            hud: [(); 2].map(|()| Some(RgbImage::from_pixel(1, 1, WHITE))),
            window,
            at: Instant::now(),
        })
    }
}

struct FakeReader;

impl Reader for FakeReader {
    fn hud(&mut self, part: HudPart, _: &RgbImage) -> Result<Option<OcrText>, String> {
        let text = match part {
            HudPart::LapCounter => "4/13",
            HudPart::Tire => "M",
        };
        Ok(Some(OcrText {
            text: text.into(),
            confidence: 0.5,
        }))
    }

    fn rows(&mut self, _: &Board) -> Result<Vec<Row>, String> {
        let text = |text: &str| {
            Some(OcrText {
                text: text.into(),
                confidence: 0.5,
            })
        };
        Ok(vec![Row {
            position: text("4"),
            name: text("Test Driver"),
            gap: text("+0.0"),
            car_number: None,
            gap_color: Some(GapColor::Green),
            penalty: None,
            pit_stops: None,
            off_lap: None,
            in_pit: None,
            is_player: Some(true),
        }])
    }
}

const QUICK: Timing = Timing {
    check: Duration::from_millis(40),
    live_test: Duration::from_millis(5),
    retry: Duration::from_millis(20),
    unchanged: Duration::from_millis(5),
};
/// The next regular check never comes, so any further check was asked for.
const ONE_CHECK: Timing = Timing {
    check: Duration::from_secs(3600),
    ..QUICK
};

fn run_worker<T>(
    backend: &FakeBackend,
    screen: &FakeScreen,
    open_reader: impl FnMut() -> Result<Box<dyn Reader>, String> + Send,
    check: impl FnOnce() -> T,
) -> T {
    run_worker_with(QUICK, backend, screen, open_reader, check)
}

fn run_worker_with<T>(
    timing: Timing,
    backend: &FakeBackend,
    screen: &FakeScreen,
    open_reader: impl FnMut() -> Result<Box<dyn Reader>, String> + Send,
    check: impl FnOnce() -> T,
) -> T {
    run_editing_worker(
        timing,
        backend,
        screen,
        open_reader,
        &FakeEditor::default(),
        check,
    )
}

fn run_editing_worker<T>(
    timing: Timing,
    backend: &FakeBackend,
    screen: &FakeScreen,
    open_reader: impl FnMut() -> Result<Box<dyn Reader>, String> + Send,
    editor: &FakeEditor,
    check: impl FnOnce() -> T,
) -> T {
    let (client, screen, editor) = (Client::new(&backend.url), screen.clone(), editor.clone());
    let open_editor = move |request, events| editor.open(request, events);
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let worker = scope
            .spawn(|| Worker::new(client, screen, open_reader, open_editor, timing).run(&stop));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(check));
        stop.store(true, Ordering::SeqCst);
        worker.thread().unpark();
        result.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    })
}

fn open_fake_reader() -> Result<Box<dyn Reader>, String> {
    Ok(Box::new(FakeReader))
}

fn config(capture: bool, edit: Value) -> Value {
    let region = json!({ "x": 0.0, "y": 0.5, "width": 0.25, "height": 0.25 });
    json!({ "gameId": "ac-evo", "capture": capture, "readRequest": 0, "region": region, "lapRegion": LAP_REGION, "tireRegion": TIRE_REGION, "edit": edit })
}

#[test]
fn nothing_is_captured_or_loaded_while_the_gate_is_closed() {
    let backend = FakeBackend::start(|_, _| config(false, Value::Null));
    let screen = FakeScreen::default();
    let no_reader = || -> Result<Box<dyn Reader>, String> { panic!("a model was loaded") };
    run_worker(&backend, &screen, no_reader, || {
        backend.wait_for("GET config", 4)
    });
    assert!(screen.0.lock().unwrap().shots.is_empty());
}

/// The gate stays open. The number is the config's `readRequest`.
fn open_backend() -> (FakeBackend, Arc<AtomicU64>) {
    let read_request = Arc::new(AtomicU64::new(7));
    let current = read_request.clone();
    let backend = FakeBackend::start(move |request, _| {
        if request == "POST reads" {
            return json!({ "capture": true });
        }
        let mut config = config(true, Value::Null);
        config["readRequest"] = json!(current.load(Ordering::SeqCst));
        config
    });
    (backend, read_request)
}

impl FakeBackend {
    /// Waits until the worker had time to act on the current config.
    fn settle(&self) {
        self.wait_for("GET config", self.bodies("GET config").len() + 4);
    }
}

#[test]
fn each_check_is_one_read_and_then_a_pause() {
    let (backend, _) = open_backend();
    let screen = FakeScreen::default();
    let timing = Timing {
        check: Duration::from_millis(200),
        ..QUICK
    };
    run_worker_with(timing, &backend, &screen, open_fake_reader, || {
        backend.wait_for("POST reads", 2)
    });
    let taken = screen.0.lock().unwrap().taken.clone();
    assert!(
        taken[1] - taken[0] >= Duration::from_millis(195),
        "{taken:?}"
    );

    let reads = backend.bodies("POST reads");
    assert_eq!(
        reads
            .iter()
            .map(|read| read["sequence"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        [0, 1]
    );
    let captured_ago = reads[1]["capturedAgoMs"].clone();
    let text = |text: &str| json!({ "text": text, "confidence": 0.5 });
    assert_eq!(
        reads[1],
        json!({
            "version": 1, "gameId": "ac-evo", "sequence": 1, "capturedAgoMs": captured_ago,
            "rows": [{
                "position": text("4"), "name": text("Test Driver"), "gap": text("+0.0"), "carNumber": null,
                "gapColor": "green", "penalty": null, "pitStops": null, "offLap": null, "inPit": null, "isPlayer": true,
            }],
            "lapCount": text("4/13"), "tire": text("M"),
        })
    );
}

#[test]
fn a_reply_that_closes_the_gate_stops_the_reads() {
    // The held config still says that the gate is open.
    let backend = FakeBackend::holding(Duration::from_secs(60), |request, _| match request {
        "POST reads" => json!({ "capture": false }),
        _ => config(true, Value::Null),
    });
    let screen = FakeScreen::default();
    run_worker(&backend, &screen, open_fake_reader, || {
        backend.wait_for("POST reads", 1);
        std::thread::sleep(Duration::from_millis(200));
    });
    assert_eq!(screen.0.lock().unwrap().shots.len(), 1);
}

#[test]
fn a_config_that_closes_the_gate_stops_the_reads() {
    let backend = FakeBackend::start(|request, seen| {
        let was_read = seen.iter().any(|(name, _)| name == "POST reads");
        if request == "POST reads" {
            json!({ "capture": true })
        } else {
            config(!was_read, Value::Null)
        }
    });
    let screen = FakeScreen::default();
    let timing = Timing {
        check: Duration::from_millis(500),
        ..QUICK
    };
    run_worker_with(timing, &backend, &screen, open_fake_reader, || {
        backend.wait_for("POST reads", 1);
        std::thread::sleep(Duration::from_millis(700));
    });
    assert_eq!(screen.0.lock().unwrap().shots.len(), 1);
}

#[test]
fn a_read_request_starts_a_check_at_once() {
    let (backend, read_request) = open_backend();
    run_worker_with(
        ONE_CHECK,
        &backend,
        &FakeScreen::default(),
        open_fake_reader,
        || {
            backend.wait_for("POST reads", 1);
            backend.settle();
            assert_eq!(backend.bodies("POST reads").len(), 1);
            read_request.store(8, Ordering::SeqCst);
            backend.wait_for("POST reads", 2);
            backend.settle();
        },
    );
    assert_eq!(backend.bodies("POST reads").len(), 2);
    let configs = backend.bodies("GET config");
    assert_eq!(
        (&configs[0], &configs[1], configs.last()),
        (&Value::Null, &json!(7), Some(&json!(8)))
    );
}

#[test]
fn config_errors_are_retried_after_a_wait() {
    let backend = FakeBackend::start(|_, _| Value::Null);
    let timing = Timing {
        retry: Duration::from_millis(50),
        ..QUICK
    };
    let started = Instant::now();
    run_worker_with(
        timing,
        &backend,
        &FakeScreen::default(),
        open_fake_reader,
        || backend.wait_for("GET config", 4),
    );
    assert!(started.elapsed() >= Duration::from_millis(150));
    assert!(backend.bodies("GET config").iter().all(Value::is_null));
}

#[test]
fn a_held_config_request_does_not_delay_the_shutdown() {
    let hold = Duration::from_secs(1);
    let backend = FakeBackend::holding(hold, |_, _| config(false, Value::Null));
    let stopping = run_worker(&backend, &FakeScreen::default(), open_fake_reader, || {
        backend.wait_for("GET config", 2);
        Instant::now()
    });
    assert!(stopping.elapsed() < hold / 2, "{:?}", stopping.elapsed());
    std::thread::sleep(hold + Duration::from_millis(200));
    assert_eq!(backend.bodies("GET config").len(), 2);
}

#[test]
fn a_missing_window_is_reported_until_it_returns() {
    let backend = FakeBackend::start(|request, _| match request {
        "POST reads" => json!({ "capture": true }),
        _ => config(true, Value::Null),
    });
    let screen = FakeScreen::default();
    screen.0.lock().unwrap().is_missing = true;
    run_worker(&backend, &screen, open_fake_reader, || {
        backend.wait_for("GET config", 4);
        assert!(backend.bodies("POST reads").is_empty());
        screen.0.lock().unwrap().is_missing = false;
        backend.wait_for("POST reads", 2);
    });
    let mut problems = backend.bodies("PUT problem");
    // The first poll runs before the first capture and may report that all is well.
    problems.dedup();
    assert_eq!(
        problems[problems.len() - 2..],
        [
            json!({ "problem": "window-not-found" }),
            json!({ "problem": null })
        ]
    );
}

#[test]
fn a_missing_model_is_reported_and_the_worker_keeps_running() {
    let backend = FakeBackend::start(|_, _| config(true, Value::Null));
    let screen = FakeScreen::default();
    run_worker(
        &backend,
        &screen,
        || Err("no model".into()),
        || {
            backend.wait_for("PUT problem", 1);
            backend.wait_for("GET config", 5);
        },
    );
    assert_eq!(
        backend.bodies("PUT problem").last(),
        Some(&json!({ "problem": "capture-failed" }))
    );
    assert!(screen.0.lock().unwrap().shots.is_empty());
}

/// Lets a capture fail, closes the gate, and returns what was reported after that.
fn problems_after_closing(
    screen: &FakeScreen,
    open_reader: impl FnMut() -> Result<Box<dyn Reader>, String> + Send,
) -> Vec<Value> {
    let is_open = Arc::new(AtomicBool::new(true));
    let gate = is_open.clone();
    let backend = FakeBackend::start(move |_, _| config(gate.load(Ordering::SeqCst), Value::Null));
    let failed = json!({ "problem": "capture-failed" });
    let before = run_worker(&backend, screen, open_reader, || {
        backend.settle();
        let before = backend.bodies("PUT problem");
        assert_eq!(before.last(), Some(&failed));
        is_open.store(false, Ordering::SeqCst);
        backend.settle();
        before.len()
    });
    backend.bodies("PUT problem").split_off(before)
}

#[test]
fn a_passing_capture_failure_ends_with_the_capture() {
    let screen = FakeScreen::default();
    screen.0.lock().unwrap().is_resizing = true;
    assert_eq!(
        problems_after_closing(&screen, open_fake_reader),
        [json!({ "problem": null })]
    );
}

#[test]
fn a_missing_model_stays_reported_after_the_capture() {
    let later = problems_after_closing(&FakeScreen::default(), || Err("no model".into()));
    assert!(later.is_empty(), "{later:?}");
}

#[test]
fn a_backend_that_answers_at_once_without_news_is_asked_after_a_pause() {
    let backend = FakeBackend::holding(Duration::ZERO, |_, _| config(false, Value::Null));
    let timing = Timing {
        unchanged: Duration::from_millis(50),
        ..QUICK
    };
    let started = Instant::now();
    run_worker_with(
        timing,
        &backend,
        &FakeScreen::default(),
        open_fake_reader,
        || backend.wait_for("GET config", 5),
    );
    assert!(started.elapsed() >= Duration::from_millis(150));
}

#[test]
fn news_is_never_delayed() {
    let backend = FakeBackend::holding(Duration::ZERO, |_, seen| {
        let mut config = config(false, Value::Null);
        config["readRequest"] = json!(seen.len());
        config
    });
    let timing = Timing {
        unchanged: Duration::from_secs(3600),
        ..QUICK
    };
    run_worker_with(
        timing,
        &backend,
        &FakeScreen::default(),
        open_fake_reader,
        || backend.wait_for("GET config", 5),
    );
}

/// Every window is its title, the name of its program and its size.
fn chosen_window(windows: &[(&'static str, Option<&str>, u64)]) -> Option<&'static str> {
    let candidates = windows
        .iter()
        .map(|&(title, process, size)| Candidate {
            window: title,
            process: process.map(str::to_owned),
            size,
        })
        .collect();
    choose(Game::AcEvo, candidates, |title| (*title).to_owned())
}

#[test]
fn a_window_of_the_game_program_wins_over_a_larger_one_with_the_title() {
    let game = ("AC Evo Shipping", Some("AssettoCorsaEVO.exe"), 100);
    assert_eq!(
        chosen_window(&[
            ("Assetto Corsa EVO", Some("viewer.exe"), 900),
            ("Assetto Corsa EVO - hidden", None, 800),
            ("Splash", Some("AssettoCorsaEVO.exe"), 10),
            game,
        ]),
        Some(game.0)
    );
}

#[test]
fn without_the_game_program_the_title_decides() {
    assert_eq!(
        chosen_window(&[
            ("Assetto Corsa EVO", Some("explorer.exe"), 900),
            ("Assetto Corsa EVO - Wiki", Some("browser.exe"), 800),
            (" Assetto Corsa EVO ", Some("renamed.exe"), 100),
        ]),
        Some(" Assetto Corsa EVO ")
    );
    assert_eq!(
        chosen_window(&[("Assetto Corsa EVO 1.0", None, 100)]),
        Some("Assetto Corsa EVO 1.0")
    );
    assert_eq!(chosen_window(&[("Notes", Some("notes.exe"), 100)]), None);
}

#[test]
fn other_systems_report_unsupported_once() {
    let backend = FakeBackend::start(|_, _| json!({}));
    super::report_unsupported(
        &Client::new(&backend.url),
        &AtomicBool::new(false),
        Duration::from_millis(5),
    );
    assert_eq!(
        backend.bodies("PUT problem"),
        [json!({ "problem": "unsupported" })]
    );
}

#[derive(Default)]
struct EditorLog {
    /// Every opened window, with the edit's saved region.
    opened: Vec<(String, Game, Option<Region>)>,
    /// How many windows are open.
    open: usize,
    replies: Vec<Reply>,
    /// Of the newest window.
    events: Option<Events>,
    failure: Option<Failure>,
}

#[derive(Clone, Default)]
struct FakeEditor(Arc<Mutex<EditorLog>>);

impl FakeEditor {
    fn open(&self, request: EditRequest, events: Events) -> Result<Box<dyn EditWindow>, Failure> {
        let mut log = self.0.lock().unwrap();
        if let Some(failure) = log.failure.take() {
            return Err(failure);
        }
        assert_eq!(log.open, 0, "two windows are open");
        log.opened
            .push((request.edit_id, request.game_id, request.region));
        log.open += 1;
        log.events = Some(events);
        Ok(Box::new(FakeWindow(self.clone())))
    }

    fn send(&self, event: EditorEvent) {
        self.0.lock().unwrap().events.as_ref().unwrap().send(event);
    }

    fn wait_until(&self, is_done: impl Fn(&EditorLog) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !is_done(&self.0.lock().unwrap()) {
            assert!(Instant::now() < deadline, "the editor did not get there");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn opened(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .opened
            .iter()
            .map(|(edit_id, ..)| edit_id.clone())
            .collect()
    }
}

struct FakeWindow(FakeEditor);

impl EditWindow for FakeWindow {
    fn reply(&self, reply: Reply) {
        self.0 .0.lock().unwrap().replies.push(reply);
    }
}

impl Drop for FakeWindow {
    fn drop(&mut self) {
        self.0 .0.lock().unwrap().open -= 1;
    }
}

const EDITED: Region = Region {
    x: 0.5,
    y: 0.25,
    width: 0.25,
    height: 0.125,
};
const LAP_REGION: Region = Region {
    x: 0.75,
    y: 0.0625,
    width: 0.125,
    height: 0.0625,
};
const TIRE_REGION: Region = Region {
    y: 0.875,
    ..LAP_REGION
};
const PLACED: Areas = Areas {
    board: EDITED,
    hud: [Some(LAP_REGION), Some(TIRE_REGION)],
};

fn labels() -> Value {
    json!({
        "help": "Drag the box", "testing": "Reading", "testEmpty": "Nothing read",
        "testError": "Could not read", "reset": "Reset", "cancel": "Cancel", "save": "Save", "saveError": "Not saved",
    })
}

fn edit(edit_id: &str) -> Value {
    json!({ "editId": edit_id, "gameId": "fm-2023", "region": null, "labels": labels() })
}

/// Serves the config that is set at the moment, and `status` for the number of a report.
fn edit_backend(
    first: Value,
    status: impl Fn(usize) -> u64 + Send + Sync + 'static,
) -> (FakeBackend, Arc<Mutex<Value>>) {
    let current = Arc::new(Mutex::new(first));
    let served = current.clone();
    let backend = FakeBackend::start(move |request, seen| {
        if request == "GET config" {
            served.lock().unwrap().clone()
        } else if request.starts_with("PUT edit/") {
            json!({ "status": status(seen.iter().filter(|(name, _)| name == request).count()) })
        } else {
            json!({ "capture": true })
        }
    });
    (backend, current)
}

fn edit_with<T>(backend: &FakeBackend, editor: &FakeEditor, check: impl FnOnce() -> T) -> T {
    run_editing_worker(
        QUICK,
        backend,
        &FakeScreen::default(),
        open_fake_reader,
        editor,
        check,
    )
}

#[test]
fn a_saved_edit_closes_and_does_not_open_again() {
    let mut request = edit("e1");
    request["region"] = json!(EDITED);
    let (backend, _) = edit_backend(config(false, request), |_| 204);
    let editor = FakeEditor::default();
    edit_with(&backend, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        backend.settle();
        editor.send(EditorEvent::Save(PLACED));
        editor.wait_until(|log| log.open == 0);
        backend.settle();
    });
    let saved = json!({ "state": "saved", "region": EDITED, "lapRegion": LAP_REGION, "tireRegion": TIRE_REGION });
    assert_eq!(
        backend.bodies("PUT edit/e1"),
        [json!({ "state": "open" }), saved]
    );
    let log = editor.0.lock().unwrap();
    assert_eq!(log.opened, [("e1".into(), Game::Forza, Some(EDITED))]);
    assert_eq!(log.replies, [Reply::Saved]);
}

#[test]
fn a_cancelled_edit_closes_and_its_report_is_sent_until_it_arrives() {
    let (backend, _) = edit_backend(config(false, edit("e1")), |count| {
        if count == 2 {
            500
        } else {
            204
        }
    });
    let editor = FakeEditor::default();
    edit_with(&backend, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        editor.send(EditorEvent::Cancelled);
        editor.wait_until(|log| log.open == 0);
        backend.wait_for("PUT edit/e1", 3);
        backend.settle();
    });
    let cancelled = json!({ "state": "cancelled" });
    assert_eq!(
        backend.bodies("PUT edit/e1"),
        [json!({ "state": "open" }), cancelled.clone(), cancelled]
    );
    assert_eq!(editor.opened(), ["e1"]);
}

#[test]
fn an_editor_that_cannot_open_reports_why() {
    for (failure, problem) in [
        (Failure::WindowNotFound, "window-not-found"),
        (Failure::Failed("no window".into()), "capture-failed"),
    ] {
        let (backend, _) = edit_backend(config(false, edit("e1")), |_| 204);
        let editor = FakeEditor::default();
        editor.0.lock().unwrap().failure = Some(failure);
        edit_with(&backend, &editor, || {
            backend.wait_for("PUT edit/e1", 1);
            backend.settle();
        });
        assert_eq!(
            backend.bodies("PUT edit/e1"),
            [json!({ "state": "failed", "problem": problem })]
        );
        assert!(editor.opened().is_empty());
    }
}

#[test]
fn a_new_edit_replaces_the_window_and_no_edit_closes_it() {
    let (backend, current) = edit_backend(config(false, edit("e1")), |_| 204);
    let editor = FakeEditor::default();
    edit_with(&backend, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        *current.lock().unwrap() = config(false, edit("e2"));
        backend.wait_for("PUT edit/e2", 1);
        assert_eq!(editor.0.lock().unwrap().open, 1);
        *current.lock().unwrap() = config(false, Value::Null);
        editor.wait_until(|log| log.open == 0);
    });
    assert_eq!(editor.opened(), ["e1", "e2"]);
    assert_eq!(
        backend.bodies("PUT edit/e1").len() + backend.bodies("PUT edit/e2").len(),
        2
    );
}

#[test]
fn a_failed_config_request_keeps_the_window_open() {
    let (backend, current) = edit_backend(config(false, edit("e1")), |_| 204);
    let editor = FakeEditor::default();
    edit_with(&backend, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        *current.lock().unwrap() = json!({ "status": 500 });
        backend.settle();
        assert_eq!(editor.0.lock().unwrap().open, 1);
        *current.lock().unwrap() = config(false, edit("e1"));
        backend.settle();
        assert_eq!(editor.0.lock().unwrap().open, 1);
    });
    assert_eq!(editor.opened(), ["e1"]);
    assert_eq!(
        editor.0.lock().unwrap().open,
        0,
        "stopping the worker closes the window"
    );
}

#[test]
fn a_save_error_keeps_the_window_open_for_another_try() {
    let (backend, _) = edit_backend(config(false, edit("e1")), |count| {
        if count == 2 {
            500
        } else {
            204
        }
    });
    let editor = FakeEditor::default();
    edit_with(&backend, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        editor.send(EditorEvent::Save(PLACED));
        editor.wait_until(|log| log.replies == [Reply::SaveFailed]);
        assert_eq!(editor.0.lock().unwrap().open, 1);
        editor.send(EditorEvent::Save(PLACED));
        editor.wait_until(|log| log.open == 0);
    });
    assert_eq!(
        editor.0.lock().unwrap().replies,
        [Reply::SaveFailed, Reply::Saved]
    );
}

#[test]
fn an_edit_that_the_backend_forgot_closes() {
    for forgotten_report in [1, 2] {
        let status = move |count| if count == forgotten_report { 404 } else { 204 };
        let (backend, _) = edit_backend(config(false, edit("e1")), status);
        let editor = FakeEditor::default();
        edit_with(&backend, &editor, || {
            backend.wait_for("PUT edit/e1", 1);
            if forgotten_report == 2 {
                editor.send(EditorEvent::Save(PLACED));
            }
            editor.wait_until(|log| log.open == 0);
            backend.settle();
        });
        assert_eq!(backend.bodies("PUT edit/e1").len(), forgotten_report);
        assert!(editor.0.lock().unwrap().replies.is_empty());
    }
}

#[test]
fn an_open_editor_is_tested_live_where_its_box_is() {
    let (backend, current) = edit_backend(config(false, edit("e1")), |_| 204);
    let (editor, screen) = (FakeEditor::default(), FakeScreen::default());
    let loaded = AtomicU64::new(0);
    let open_reader = || {
        loaded.fetch_add(1, Ordering::SeqCst);
        open_fake_reader()
    };
    let moved = Areas {
        hud: [
            Some(LAP_REGION),
            Some(Region {
                x: 0.25,
                ..TIRE_REGION
            }),
        ],
        ..PLACED
    };
    run_editing_worker(ONE_CHECK, &backend, &screen, open_reader, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        editor.send(EditorEvent::Moved(PLACED));
        editor.wait_until(|log| log.replies.len() >= 3);
        editor.send(EditorEvent::Moved(moved));
        editor.wait_until(|_| screen.0.lock().unwrap().shots.last() == Some(&(Game::Forza, moved)));
        screen.0.lock().unwrap().is_missing = true;
        editor.wait_until(|log| log.replies.last() == Some(&Reply::TestFailed));
        screen.0.lock().unwrap().is_missing = false;
        editor.wait_until(|log| matches!(log.replies.last(), Some(Reply::TestRead { .. })));
        // The config is asked for again and again meanwhile, and must not drop the reader.
        backend.settle();
        assert_eq!(loaded.load(Ordering::SeqCst), 1);

        editor.send(EditorEvent::Cancelled);
        editor.wait_until(|log| log.open == 0);
        let shots = screen.0.lock().unwrap().shots.len();
        backend.settle();
        assert_eq!(screen.0.lock().unwrap().shots.len(), shots);

        *current.lock().unwrap() = config(false, edit("e2"));
        backend.wait_for("PUT edit/e2", 1);
        editor.send(EditorEvent::Moved(PLACED));
        editor.wait_until(|_| screen.0.lock().unwrap().shots.len() > shots);
        assert_eq!(
            loaded.load(Ordering::SeqCst),
            2,
            "a closed editor releases the reader"
        );
    });
    let log = editor.0.lock().unwrap();
    let Reply::TestRead { rows, hud } = &log.replies[0] else {
        panic!("{:?}", log.replies)
    };
    assert_eq!(rows[0].name.as_ref().unwrap().text, "Test Driver");
    let hud = hud
        .each_ref()
        .map(|text| text.as_ref().unwrap().text.as_str());
    assert_eq!(hud, ["4/13", "M"]);
    assert!(backend.bodies("POST reads").is_empty());
}

#[test]
fn live_reading_goes_on_with_the_saved_region_while_editing() {
    let (backend, _) = edit_backend(config(true, edit("e1")), |_| 204);
    let (editor, screen) = (FakeEditor::default(), FakeScreen::default());
    run_editing_worker(QUICK, &backend, &screen, open_fake_reader, &editor, || {
        backend.wait_for("PUT edit/e1", 1);
        let before = backend.bodies("POST reads").len();
        backend.wait_for("POST reads", before + 3);
    });
    let saved = Areas {
        board: Region {
            x: 0.0,
            y: 0.5,
            width: 0.25,
            height: 0.25,
        },
        hud: [Some(LAP_REGION), Some(TIRE_REGION)],
    };
    assert!(screen
        .0
        .lock()
        .unwrap()
        .shots
        .iter()
        .all(|&shot| shot == (Game::AcEvo, saved)));
}
