use super::client::Client;
use super::colors::{gap_color, red_box, without_crown, GapColor};
use super::layout::{Board, Cell, Game, Region};
use super::pixels::{to_rgb, PixelFormat};
use super::read::{Reader, Row};
use super::recognize::{decode, OcrText, Recognizer, NAME_MODEL};
use super::worker::{Area, Failure, Screen, Shot, Timing, Worker};
use image::{Rgb, RgbImage};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Url;

const WHOLE_WINDOW: Region = Region { x: 0.0, y: 0.0, width: 1.0, height: 1.0 };
const BLACK: Rgb<u8> = Rgb([0, 0, 0]);
const WHITE: Rgb<u8> = Rgb([240, 240, 240]);
const RED: Rgb<u8> = Rgb([225, 10, 20]);

fn fill(image: &mut RgbImage, (left, right): (u32, u32), (top, bottom): (u32, u32), color: Rgb<u8>) {
    for y in top..bottom {
        for x in left..right {
            image.put_pixel(x, y, color);
        }
    }
}

fn cell(image: RgbImage) -> Cell {
    Cell { image, scale: (1.0, 1.0) }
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
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/standings").join(file);
    image::open(path).unwrap().to_rgb8()
}

#[test]
fn the_models_open_again_after_they_were_released() {
    let Some(models) = models() else { return };
    let image = fixture("forza.png");
    let board = Board::new(Game::Forza, &WHOLE_WINDOW, image.dimensions(), &image).unwrap();
    assert!(Recognizer::open(Path::new("no such folder")).is_err());
    for _ in 0..3 {
        let rows = Recognizer::open(&models).unwrap().rows(&board, true).unwrap();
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
            .rows(&board, true)
            .unwrap()
            .iter()
            .map(|row| {
                json!([
                    text(&row.position), text(&row.name), text(&row.car_number), gap(row),
                    row.gap_color, text(&row.penalty), row.off_lap, row.is_player,
                ])
            })
            .collect()
    };
    assert_eq!(
        read(Game::Forza, "forza.png"),
        [
            json!(["1", "Copper Fox", null, "+26.2", null, null, null, false]),
            json!(["8", "NovaPine42", null, "+0.9", null, "+4.00", null, false]),
            json!(["9", "Test Driver", null, null, null, null, null, true]),
            json!(["10", "slowtyre77", null, "-4.0", null, "0.009 MI", null, false]),
        ]
    );
    assert_eq!(
        read(Game::AcEvo, "ac-evo.png"),
        [
            json!(["12", "Robin Sample", "21", "-16.6", "green", "+15.0s", true, false]),
            json!(["2", "Alex Example", "14", "-1.9", "green", null, false, false]),
            json!(["3", "Kim Placeholder", "3", "01:18.411", "green", null, false, false]),
            json!(["4", "Test Driver", "13", "+0.0", null, null, false, true]),
            json!(["5", "Jo Fixture", "7", "+10.1", "red", "DT", false, false]),
            json!(["13", "Max Mustermann", "2", "+13.5", "red", "+5.0s", true, false]),
            json!(["6", "Sam Demo", "18", "+18.2", "red", null, false, false]),
        ]
    );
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
    let region = Region { x: 0.1, y: 0.1, width: 476.0 / 1920.0, height: 191.0 / 1080.0 };
    for window in [(1280, 720), (1920, 1080), (2560, 1440), (3840, 2160)] {
        let area = region.pixels(window).unwrap();
        let mut image = RgbImage::from_pixel(area.width, area.height, WHITE);
        let scale = f64::from(window.0) / 1920.0;
        let edge = |reference: f64| (reference * scale).round() as u32;
        fill(&mut image, (edge(243.0), edge(339.0)), (edge(119.0), edge(146.0)), RED);
        let gap = Board::new(Game::Forza, &region, window, &image).unwrap().cell(2, Game::Forza.layout().columns.gap);
        let (width, height) = gap.image.dimensions();
        assert_eq!(*gap.image.get_pixel(width / 2, height / 2), RED, "{window:?}");
        assert_eq!(*gap.image.get_pixel(0, 0), WHITE, "{window:?}");
        assert_eq!(*gap.image.get_pixel(width - 1, height - 1), WHITE, "{window:?}");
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
    let bytes = [1, 2, 3, 255, 4, 5, 6, 255, 9, 9, 9, 9, 7, 8, 9, 255, 10, 11, 12, 255];
    let image = to_rgb(&bytes, PixelFormat::Rgba8, 2, 2, 12).unwrap();
    assert_eq!(image.into_raw(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
}

#[test]
fn hdr_white_text_is_not_clipped_together_with_darker_colors() {
    let half = |bits: u16| bits.to_le_bytes();
    // Half floats: 0x4113 is 2.54 (203 nits), 0x3c00 is 1.0 (80 nits), 0x5640 is 100.0, 0xbc00 is -1.0.
    let pixels = [[0x4113, 0x3c00, 0x0000, 0x3c00], [0x5640, 0xbc00, 0x7e00, 0x3c00]];
    let mut bytes: Vec<u8> = pixels.iter().flatten().flat_map(|&bits| half(bits)).collect();
    bytes.extend([0xff; 8]);
    let image = to_rgb(&bytes, PixelFormat::HdrRgba16F, 2, 1, 24).unwrap();
    assert_eq!(image.into_raw(), [255, 168, 0, 255, 0, 0]);
}

#[test]
fn a_snapshot_is_shrunk_until_the_backend_accepts_it() {
    let mut state = 1u32;
    let noise = RgbImage::from_fn(600, 300, |_, _| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let [_, red, green, blue] = state.to_be_bytes();
        Rgb([red, green, blue])
    });
    let png = super::snapshot::encode_within(&noise, 2560, 100_000).unwrap();
    assert!(png.len() <= 100_000);
    let sent = image::load_from_memory(&png).unwrap();
    assert_eq!(sent.width(), 2 * sent.height());
}

type Requests = Arc<Mutex<Vec<(String, Value)>>>;

/// A loopback backend. `answer` gets the method with the last part of the path, and all requests so far.
struct FakeBackend {
    url: Url,
    requests: Requests,
}

impl FakeBackend {
    fn start(answer: impl Fn(&str, &[(String, Value)]) -> Value + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/?from=launch", listener.local_addr().unwrap())).unwrap();
        let requests = Requests::default();
        let seen = requests.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = BufReader::new(stream.unwrap());
                let mut line = String::new();
                stream.read_line(&mut line).unwrap();
                let mut parts = line.split(' ');
                let method = parts.next().unwrap().to_owned();
                let path = parts.next().unwrap().strip_prefix("/api/live/screen-standings/").unwrap().to_owned();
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
                let body = serde_json::from_slice(&body).unwrap_or_else(|_| json!(body.len()));
                let request = format!("{method} {path}");
                let mut seen = seen.lock().unwrap();
                seen.push((request.clone(), body));
                let reply = answer(&request, &seen).to_string();
                drop(seen);
                write!(stream.get_mut(), "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len()).unwrap();
            }
        });
        Self { url, requests }
    }

    fn bodies(&self, request: &str) -> Vec<Value> {
        let requests = self.requests.lock().unwrap();
        requests.iter().filter(|(name, _)| name == request).map(|(_, body)| body.clone()).collect()
    }

    fn wait_for(&self, request: &str, count: usize) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while self.bodies(request).len() < count {
            assert!(Instant::now() < deadline, "no {count} x {request}: {:?}", self.requests.lock().unwrap());
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

#[derive(Default)]
struct ScreenLog {
    shots: Vec<Area>,
    is_open: bool,
    is_missing: bool,
}

#[derive(Clone, Default)]
struct FakeScreen(Arc<Mutex<ScreenLog>>);

impl Screen for FakeScreen {
    fn shot(&mut self, _: Game, area: Area) -> Result<Shot, Failure> {
        let mut log = self.0.lock().unwrap();
        log.shots.push(area);
        if log.is_missing {
            return Err(Failure::WindowNotFound);
        }
        log.is_open = true;
        let window = (192, 108);
        let size = match area {
            Area::Board(region) => region.pixels(window).map(|area| (area.width, area.height)).unwrap(),
            Area::Window => window,
        };
        let image = Arc::new(RgbImage::from_pixel(size.0, size.1, WHITE));
        Ok(Shot { image, window, at: Instant::now() })
    }

    fn release(&mut self) {
        self.0.lock().unwrap().is_open = false;
    }
}

struct FakeReader;

impl Reader for FakeReader {
    fn rows(&mut self, _: &Board, with_names: bool) -> Result<Vec<Row>, String> {
        let text = |text: &str| Some(OcrText { text: text.into(), confidence: 0.5 });
        Ok(vec![Row {
            position: text("4"),
            name: with_names.then(|| text("Test Driver")).flatten(),
            gap: text("+0.0"),
            car_number: None,
            gap_color: Some(GapColor::Green),
            penalty: None,
            off_lap: None,
            is_player: Some(true),
        }])
    }
}

fn run_worker<T>(
    backend: &FakeBackend,
    screen: &FakeScreen,
    open_reader: impl FnMut() -> Result<Box<dyn Reader>, String> + Send,
    check: impl FnOnce() -> T,
) -> T {
    let timing = Timing { poll: Duration::from_millis(20), read: Duration::from_millis(5) };
    let (client, screen) = (Client::new(&backend.url), screen.clone());
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| Worker::new(client, screen, open_reader, timing).run(&stop));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(check));
        stop.store(true, Ordering::SeqCst);
        worker.thread().unpark();
        result.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    })
}

fn open_fake_reader() -> Result<Box<dyn Reader>, String> {
    Ok(Box::new(FakeReader))
}

fn config(capture: bool, snapshot: Value, test: Value) -> Value {
    let region = json!({ "x": 0.0, "y": 0.5, "width": 0.25, "height": 0.25 });
    json!({ "gameId": "ac-evo", "capture": capture, "region": region, "snapshot": snapshot, "test": test })
}

#[test]
fn nothing_is_captured_or_loaded_while_the_gate_is_closed() {
    let backend = FakeBackend::start(|_, _| config(false, Value::Null, Value::Null));
    let screen = FakeScreen::default();
    let no_reader = || -> Result<Box<dyn Reader>, String> { panic!("a model was loaded") };
    run_worker(&backend, &screen, no_reader, || backend.wait_for("GET config", 4));
    assert!(screen.0.lock().unwrap().shots.is_empty());
}

#[test]
fn reads_until_a_reply_closes_the_gate() {
    let backend = FakeBackend::start(|request, seen| {
        let reads = seen.iter().filter(|(name, _)| name == "POST reads").count();
        if request == "POST reads" {
            json!({ "capture": reads < 3 })
        } else {
            config(reads < 3, Value::Null, Value::Null)
        }
    });
    let screen = FakeScreen::default();
    run_worker(&backend, &screen, open_fake_reader, || {
        backend.wait_for("POST reads", 3);
        let polls = backend.bodies("GET config").len();
        backend.wait_for("GET config", polls + 3);
        assert!(!screen.0.lock().unwrap().is_open);
    });
    let reads = backend.bodies("POST reads");
    assert_eq!(reads.len(), 3);
    assert_eq!(reads.iter().map(|read| read["sequence"].as_u64().unwrap()).collect::<Vec<_>>(), [0, 1, 2]);
    assert_eq!(reads.iter().map(|read| read["rows"][0]["name"].is_null()).collect::<Vec<_>>(), [false, true, false]);
    let captured_ago = reads[1]["capturedAgoMs"].clone();
    let text = |text: &str| json!({ "text": text, "confidence": 0.5 });
    assert_eq!(
        reads[1],
        json!({
            "version": 1, "gameId": "ac-evo", "sequence": 1, "capturedAgoMs": captured_ago,
            "rows": [{
                "position": text("4"), "name": null, "gap": text("+0.0"), "carNumber": null,
                "gapColor": "green", "penalty": null, "offLap": null, "isPlayer": true,
            }],
        })
    );
}

#[test]
fn a_test_reads_the_kept_snapshot_without_a_second_capture() {
    let backend = FakeBackend::start(|_, seen| {
        let has = |request: &str| seen.iter().any(|(name, _)| name == request);
        let region = json!({ "x": 0.5, "y": 0.5, "width": 0.25, "height": 0.25 });
        let request = json!({ "requestId": "s1", "gameId": "fm-2023" });
        let test = json!({ "testId": "t1", "requestId": "s1", "gameId": "fm-2023", "region": region });
        if !has("PUT snapshot/s1") {
            config(false, request, Value::Null)
        } else {
            config(false, Value::Null, if has("PUT tests/t1") { Value::Null } else { test })
        }
    });
    let screen = FakeScreen::default();
    run_worker(&backend, &screen, open_fake_reader, || backend.wait_for("PUT tests/t1", 1));
    let read = &backend.bodies("PUT tests/t1")[0];
    assert_eq!(read["gameId"], "fm-2023");
    assert_eq!(read["rows"][0]["name"]["text"], "Test Driver");
    let log = screen.0.lock().unwrap();
    assert_eq!(log.shots, [Area::Window]);
    assert!(!log.is_open);
}

#[test]
fn a_missing_window_is_reported_until_it_returns() {
    let backend = FakeBackend::start(|request, _| match request {
        "POST reads" => json!({ "capture": true }),
        _ => config(true, Value::Null, Value::Null),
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
    assert_eq!(problems[problems.len() - 2..], [json!({ "problem": "window-not-found" }), json!({ "problem": null })]);
}

#[test]
fn a_missing_model_is_reported_and_the_worker_keeps_running() {
    let backend = FakeBackend::start(|_, _| config(true, Value::Null, Value::Null));
    let screen = FakeScreen::default();
    run_worker(&backend, &screen, || Err("no model".into()), || {
        backend.wait_for("PUT problem", 1);
        backend.wait_for("GET config", 5);
    });
    assert_eq!(backend.bodies("PUT problem").last(), Some(&json!({ "problem": "capture-failed" })));
    assert!(screen.0.lock().unwrap().shots.is_empty());
}

#[test]
fn other_systems_report_unsupported_once() {
    let backend = FakeBackend::start(|_, _| json!({}));
    super::report_unsupported(&Client::new(&backend.url), &AtomicBool::new(false), Duration::from_millis(5));
    assert_eq!(backend.bodies("PUT problem"), [json!({ "problem": "unsupported" })]);
}
