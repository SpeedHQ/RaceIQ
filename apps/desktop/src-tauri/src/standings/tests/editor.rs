//! The editor's rules without a real window: box maths, input, layout and the window's thread.

use super::{edit, EDITED};
use crate::standings::board_box::{BoxLimits, Corner};
use crate::standings::canvas::{Canvas, Color, Point, Rect};
use crate::standings::client::EditRequest;
use crate::standings::edit_window::{self, EditWindow, Events};
use crate::standings::editor::{Button, Editor, EditorEvent, Reply};
use crate::standings::layout::{Game, HudPart, PixelRect, Region, Size};
use crate::standings::platform::{
    Cursor, Event, Failure, Input, Key, KeyPress, NativeWindow, TextFlow,
};
use crate::standings::read::Row;
use crate::standings::recognize::OcrText;
use serde_json::json;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const GAMES: [Game; 2] = [Game::Forza, Game::AcEvo];
const FULL_HD: Size = Size {
    width: 1920.0,
    height: 1080.0,
};
const ULTRAWIDE: Size = Size {
    width: 3440.0,
    height: 1440.0,
};

fn assert_close(left: f64, right: f64) {
    assert!((left - right).abs() < 1e-6, "{left} is not {right}");
}

fn assert_same_box(left: &PixelRect, right: &PixelRect) {
    assert_close(left.x, right.x);
    assert_close(left.y, right.y);
    assert_close(left.width, right.width);
    assert_close(left.height, right.height);
}

fn assert_inside(board: &PixelRect, limits: &BoxLimits) {
    assert!(board.x >= 0.0 && board.y >= 0.0, "{board:?}");
    assert!(
        board.x + board.width <= limits.window.width + 1e-6,
        "{board:?}"
    );
    assert!(
        board.y + board.height <= limits.window.height + 1e-6,
        "{board:?}"
    );
    assert_close(board.width / board.height, limits.aspect);
}

#[test]
fn the_box_opens_at_the_default_place() {
    for game in GAMES {
        let limits = BoxLimits::board(game, FULL_HD);
        let region = limits.to_region(&limits.default_box());
        let layout = game.layout();
        assert_close(region.x, layout.region.x / layout.window.width);
        assert_close(region.y, layout.region.y / layout.window.height);
        assert_close(region.width, layout.region.width / layout.window.width);
        assert_close(region.height, layout.region.height / layout.window.height);
    }
}

#[test]
fn the_box_keeps_the_shape_of_the_board_in_every_window() {
    let sizes = [
        ULTRAWIDE,
        Size {
            width: 1280.0,
            height: 1024.0,
        },
        Size {
            width: 800.0,
            height: 1280.0,
        },
    ];
    for game in GAMES {
        let limits = BoxLimits::board(game, FULL_HD);
        let region = limits.to_region(&limits.default_box());
        for window in sizes {
            let other = BoxLimits::board(game, window);
            assert_inside(&other.default_box(), &other);
            assert_inside(&other.fitted(&region), &other);
        }
        let tiny = BoxLimits::board(
            game,
            Size {
                width: 90.0,
                height: 40.0,
            },
        );
        assert_inside(&tiny.default_box(), &tiny);
    }
}

#[test]
fn a_moved_box_stops_at_every_edge() {
    for game in GAMES {
        let limits = BoxLimits::board(game, FULL_HD);
        let start = limits.default_box();
        for distance in [-9999.0, 9999.0] {
            let moved = limits.moved(&start, distance, distance);
            assert_inside(&moved, &limits);
            assert_close(moved.width, start.width);
        }
        let first = limits.moved(&start, -9999.0, -9999.0);
        assert_eq!((first.x, first.y), (0.0, 0.0));
    }
}

#[test]
fn a_dragged_corner_leaves_the_opposite_corner_in_place() {
    for game in GAMES {
        let limits = BoxLimits::board(game, FULL_HD);
        let start = limits.resized(
            &PixelRect {
                x: 700.0,
                y: 400.0,
                ..limits.default_box()
            },
            400.0,
        );
        for corner in Corner::ALL {
            let dx = if corner.is_right() { 60.0 } else { -60.0 };
            let dy = if corner.is_bottom() { 30.0 } else { -30.0 };
            let fixed = |board: &PixelRect| {
                let x = if corner.is_right() {
                    board.x
                } else {
                    board.x + board.width
                };
                let y = if corner.is_bottom() {
                    board.y
                } else {
                    board.y + board.height
                };
                (x, y)
            };
            let grown = limits.corner_dragged(&start, corner, dx, dy);
            assert!(grown.width > start.width, "{corner:?}");
            assert_inside(&grown, &limits);
            assert_close(fixed(&grown).0, fixed(&start).0);
            assert_close(fixed(&grown).1, fixed(&start).1);
            assert_inside(
                &limits.corner_dragged(&start, corner, 100.0 * dx, 100.0 * dy),
                &limits,
            );
            let smallest = limits.corner_dragged(&start, corner, -100.0 * dx, -100.0 * dy);
            assert_close(smallest.width, limits.min_width);
        }
    }
}

#[test]
fn a_new_width_stays_readable_and_inside_the_window() {
    for game in GAMES {
        let limits = BoxLimits::board(game, FULL_HD);
        let corner = limits.moved(&limits.default_box(), 9999.0, 9999.0);
        let wider = limits.resized(&corner, corner.width + 50.0);
        assert_close(wider.width, corner.width + 50.0);
        assert!(wider.x < corner.x);
        assert_inside(&wider, &limits);
        assert_close(limits.resized(&corner, 1.0).width, limits.min_width);
        let largest = limits.resized(&corner, 99999.0);
        assert_inside(&largest, &limits);
        let region = limits.to_region(&largest);
        assert!(
            region.x + region.width <= 1.0 + 1e-9 && region.y + region.height <= 1.0 + 1e-9,
            "{region:?}"
        );
    }
}

#[test]
fn a_saved_region_opens_where_it_was_saved() {
    let limits = BoxLimits::board(Game::AcEvo, ULTRAWIDE);
    let board = limits.moved(&limits.default_box(), 812.0, -340.0);
    assert_same_box(&limits.fitted(&limits.to_region(&board)), &board);
}

fn request(region: Option<Region>) -> EditRequest {
    let mut request = edit("e1");
    request["region"] = json!(region);
    serde_json::from_value(request).unwrap()
}

/// Every character is 8 x 20 pixels.
fn measure(text: &str, max_width: Option<i32>) -> (i32, i32) {
    let width = 8 * text.chars().count() as i32;
    match max_width {
        Some(max_width) => (
            width.min(max_width),
            20 * (width + max_width - 1).div_euclid(max_width).max(1),
        ),
        None => (width, 20),
    }
}

fn arranged(region: Option<Region>, window: Size) -> Editor {
    let mut editor = Editor::new(request(region), window);
    editor.arrange(1.0, &mut measure);
    editor
}

fn key(key: Key) -> Input {
    Input::Key(KeyPress {
        key,
        shift: false,
        is_repeat: false,
    })
}

fn center(rect: &Rect) -> Point {
    Point {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
    }
}

fn click(editor: &mut Editor, button: Button) -> Option<EditorEvent> {
    editor.arrange(1.0, &mut measure);
    let point = center(&editor.view().button(button));
    assert_eq!(editor.input(Input::Press(point)), None);
    editor.input(Input::Release(point))
}

fn shown_texts(editor: &mut Editor) -> Vec<String> {
    editor.arrange(1.0, &mut measure);
    editor
        .view()
        .texts
        .iter()
        .map(|text| text.text.clone())
        .collect()
}

fn board(editor: &Editor, window: Size) -> PixelRect {
    let region = editor.areas().board;
    PixelRect {
        x: region.x * window.width,
        y: region.y * window.height,
        width: region.width * window.width,
        height: region.height * window.height,
    }
}

#[test]
fn the_pointer_moves_and_resizes_the_box() {
    let mut editor = arranged(None, FULL_HD);
    let start = board(&editor, FULL_HD);
    let middle = center(&editor.view().board());
    assert_eq!(editor.cursor(middle), Cursor::Move);
    editor.input(Input::Press(middle));
    editor.input(Input::Move(Point {
        x: middle.x + 300,
        y: middle.y + 200,
    }));
    editor.input(Input::Release(middle));
    let moved = board(&editor, FULL_HD);
    assert_same_box(
        &moved,
        &PixelRect {
            x: start.x + 300.0,
            y: start.y + 200.0,
            ..start
        },
    );

    editor.arrange(1.0, &mut measure);
    let shown = editor.view().board();
    let corner = Point {
        x: shown.right() + 5,
        y: shown.bottom() + 5,
    };
    assert_eq!(editor.cursor(corner), Cursor::ResizeDown);
    assert_eq!(
        editor.cursor(Point {
            x: shown.right() + 5,
            y: shown.y - 5
        }),
        Cursor::ResizeUp
    );
    editor.input(Input::Press(corner));
    editor.input(Input::Move(Point {
        x: corner.x + 100,
        y: corner.y + 40,
    }));
    let resized = board(&editor, FULL_HD);
    assert_close(resized.x, moved.x);
    assert!(resized.width > moved.width + 50.0);
    editor.input(Input::PointerLost);
    assert_same_box(&board(&editor, FULL_HD), &moved);
}

#[test]
fn keys_move_resize_save_and_cancel() {
    let mut editor = arranged(None, FULL_HD);
    let start = board(&editor, FULL_HD);
    editor.input(key(Key::Right));
    editor.input(Input::Key(KeyPress {
        key: Key::Down,
        shift: false,
        is_repeat: true,
    }));
    let moved = board(&editor, FULL_HD);
    assert_same_box(
        &moved,
        &PixelRect {
            x: start.x + 1.0,
            y: start.y + 10.0,
            ..start
        },
    );
    editor.input(Input::Key(KeyPress {
        key: Key::Right,
        shift: true,
        is_repeat: false,
    }));
    assert_close(board(&editor, FULL_HD).width, start.width + 1.0);

    assert_eq!(
        editor.input(Input::Key(KeyPress {
            key: Key::Enter,
            shift: false,
            is_repeat: true
        })),
        None
    );
    assert_eq!(editor.input(key(Key::Escape)), Some(EditorEvent::Cancelled));
    let region = editor.areas();
    assert_eq!(
        editor.input(key(Key::Enter)),
        Some(EditorEvent::Save(region))
    );
}

#[test]
fn tab_reaches_every_button_in_both_directions() {
    let mut editor = arranged(None, FULL_HD);
    let region = editor.areas();
    assert_eq!(editor.input(key(Key::Space)), None);
    for _ in 0..4 {
        editor.input(key(Key::Tab));
    }
    assert_eq!(editor.input(key(Key::Enter)), Some(EditorEvent::Cancelled));
    editor.input(key(Key::Tab));
    editor.input(key(Key::Tab));
    editor.input(Input::Key(KeyPress {
        key: Key::Tab,
        shift: true,
        is_repeat: false,
    }));
    assert_eq!(
        editor.input(key(Key::Space)),
        Some(EditorEvent::Save(region))
    );
}

#[test]
fn buttons_work_on_release_and_only_once_while_pending() {
    let mut editor = arranged(Some(EDITED), FULL_HD);
    let save = center(&editor.view().button(Button::Save));
    editor.input(Input::Press(save));
    assert_eq!(editor.input(Input::Release(Point { x: 0, y: 0 })), None);

    assert_eq!(click(&mut editor, Button::Reset), None);
    let reset = editor.areas();
    assert_eq!(reset, arranged(None, FULL_HD).areas());
    assert_eq!(
        click(&mut editor, Button::Save),
        Some(EditorEvent::Save(reset))
    );
    assert_eq!(click(&mut editor, Button::Save), None);
    assert_eq!(editor.input(key(Key::Escape)), None);
    editor.reply(Reply::SaveFailed);
    assert!(shown_texts(&mut editor).contains(&"Not saved".into()));
    assert_eq!(
        click(&mut editor, Button::Save),
        Some(EditorEvent::Save(reset))
    );
}

fn row(position: &str, name: &str) -> Row {
    let text = |text: &str| {
        (!text.is_empty()).then(|| OcrText {
            text: text.into(),
            confidence: 1.0,
        })
    };
    Row {
        position: text(position),
        name: text(name),
        gap: None,
        car_number: None,
        gap_color: None,
        penalty: None,
        pit_stops: None,
        off_lap: None,
        in_pit: None,
        is_player: None,
    }
}

fn read(rows: Vec<Row>) -> Reply {
    Reply::TestRead {
        rows,
        hud: [None, None],
    }
}

#[test]
fn live_results_replace_each_other_without_moving_the_buttons() {
    let mut editor = arranged(None, FULL_HD);
    assert!(shown_texts(&mut editor).contains(&"Reading".into()));
    let save = editor.view().button(Button::Save);
    let rows = vec![
        row("7", "Alex Example"),
        row("", ""),
        row("8", "Sam Sample"),
    ];
    for (reply, shown) in [
        (read(rows), "Alex Example"),
        (read(vec![row("", "")]), "Nothing read"),
        (Reply::TestFailed, "Could not read"),
        (read(vec![row("7", "Alex Example")]), "Alex Example"),
    ] {
        editor.reply(reply);
        let texts = shown_texts(&mut editor);
        assert!(texts.contains(&shown.into()), "{texts:?}");
        assert!(!texts.contains(&"Reading".into()));
        assert_eq!(editor.view().button(Button::Save), save);
    }
}

#[test]
fn the_box_keeps_its_fractions_when_the_game_window_changes() {
    let mut editor = arranged(None, FULL_HD);
    editor.input(key(Key::Down));
    let region = editor.areas().board;
    editor.set_window(Size {
        width: 1280.0,
        height: 720.0,
    });
    let smaller = editor.areas().board;
    assert_close(smaller.x, region.x);
    assert_close(smaller.y, region.y);
    assert_close(smaller.width, region.width);
    editor.set_window(Size {
        width: 800.0,
        height: 1280.0,
    });
    editor.set_window(FULL_HD);
    let restored = editor.areas().board;
    assert_close(restored.x, region.x);
    assert_close(restored.y, region.y);
    assert_close(restored.width, region.width);
}

#[test]
fn every_small_box_moves_alone_and_shows_its_reading_beside_it() {
    for (index, part) in HudPart::ALL.into_iter().enumerate() {
        let mut editor = arranged(None, FULL_HD);
        let start = editor.areas();
        let middle = center(&editor.view().small_box(part));
        assert_eq!(editor.cursor(middle), Cursor::Move);
        editor.input(Input::Press(middle));
        editor.input(Input::Move(Point {
            x: middle.x - 300,
            y: 500,
        }));
        editor.input(Input::Release(middle));
        editor.input(key(Key::Right));
        let moved = editor.areas();
        assert_eq!(moved.board, start.board);
        assert_eq!(moved.hud[1 - index], start.hud[1 - index]);
        let (from, to) = (start.hud[index].unwrap(), moved.hud[index].unwrap());
        assert_close((to.x - from.x) * FULL_HD.width, -299.0);
        assert_close((to.y - from.y) * FULL_HD.height, f64::from(500 - middle.y));

        editor.reply(Reply::TestRead {
            rows: Vec::new(),
            hud: ["4/13", "M"].map(|text| {
                Some(OcrText {
                    text: text.into(),
                    confidence: 1.0,
                })
            }),
        });
        let texts = shown_texts(&mut editor);
        assert!(texts.contains(&"4/13".into()) && texts.contains(&"M".into()));
        let view = editor.view();
        let (tag, small) = (view.tags[index], view.small_box(part));
        assert!(tag.bottom() <= small.y || tag.y >= small.bottom());
        assert!(is_inside(&tag, &view.window) && is_inside(&small, &view.window));

        click(&mut editor, Button::Reset);
        assert_eq!(editor.areas(), start);
    }
}

#[test]
fn tab_reaches_every_box_and_saved_boxes_open_where_they_were() {
    let mut editor = arranged(None, FULL_HD);
    let start = editor.areas();
    for _ in HudPart::ALL {
        editor.input(key(Key::Tab));
        editor.input(key(Key::Up));
    }
    let moved = editor.areas();
    assert_eq!(moved.board, start.board);
    let [lap_region, tire_region] = moved.hud;
    let saved = EditRequest {
        lap_region,
        tire_region,
        ..request(None)
    };
    let opened = Editor::new(saved, FULL_HD).areas();
    for index in [0, 1] {
        assert_ne!(moved.hud[index], start.hud[index]);
        assert_close(opened.hud[index].unwrap().y, moved.hud[index].unwrap().y);
    }

    let mut ac_evo = edit("e2");
    ac_evo["gameId"] = json!("ac-evo");
    let editor = Editor::new(serde_json::from_value(ac_evo).unwrap(), FULL_HD);
    assert_eq!(editor.areas().hud, [None, None]);
}

fn is_inside(inner: &Rect, outer: &Rect) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.right() <= outer.right()
        && inner.bottom() <= outer.bottom()
}

#[test]
fn the_panel_stays_beside_the_box_and_inside_the_game() {
    let client = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    for y in [0.0, 0.4, 0.8] {
        for x in [0.0, 0.8] {
            for scale in [1.0, 1.5] {
                let mut editor = Editor::new(request(Some(Region { x, y, ..EDITED })), FULL_HD);
                editor.arrange(scale, &mut measure);
                let view = editor.view();
                assert!(is_inside(&view.panel, &client), "{:?}", view.panel);
                let is_beside =
                    view.panel.bottom() <= view.board().y || view.panel.y >= view.board().bottom();
                assert!(is_beside, "{:?} {:?}", view.panel, view.board());
                assert!(is_inside(&view.panel, &view.window));
                for button in Button::ALL {
                    assert!(is_inside(&view.button(button), &view.panel));
                }
            }
        }
    }
}

#[test]
fn the_box_catches_the_pointer_and_shows_the_game() {
    let editor = arranged(None, FULL_HD);
    let view = editor.view();
    let mut pixels = vec![0; (view.window.width * view.window.height) as usize];
    view.paint(&mut Canvas::new(&mut pixels, view.window));
    let alpha = |x: i32, y: i32| {
        pixels[((y - view.window.y) * view.window.width + x - view.window.x) as usize] >> 24
    };
    let board = view.board();
    let mut clear = 0;
    for y in board.y..board.bottom() {
        for x in board.x..board.right() {
            assert!(alpha(x, y) >= 1, "{x}, {y}");
            clear += usize::from(alpha(x, y) == 1);
        }
    }
    assert!(clear > (board.width * board.height / 2) as usize);
    let panel = center(&view.panel);
    assert_eq!(alpha(panel.x, panel.y), 255);
}

struct NativeLog {
    area: Option<Rect>,
    presented: Vec<Point>,
    calls: Vec<&'static str>,
}

struct FakeNative {
    log: Arc<Mutex<NativeLog>>,
    waker: Sender<Event>,
    events: Receiver<Event>,
    pixels: Vec<Color>,
}

impl FakeNative {
    fn log(&self, call: &'static str) {
        self.log.lock().unwrap().calls.push(call);
    }
}

impl NativeWindow for FakeNative {
    fn waker(&self) -> Box<dyn Fn() + Send> {
        let waker = self.waker.clone();
        Box::new(move || {
            let _ = waker.send(Event::Tick);
        })
    }

    fn game_area(&self) -> Option<Rect> {
        self.log.lock().unwrap().area
    }

    fn scale(&self) -> f64 {
        1.0
    }

    fn text_size(&mut self, text: &str, max_width: Option<i32>) -> (i32, i32) {
        measure(text, max_width)
    }

    fn pixels(&mut self, width: i32, height: i32) -> Result<&mut [Color], String> {
        self.pixels.resize((width * height) as usize, 0);
        Ok(&mut self.pixels)
    }

    fn draw_text(&mut self, _: &str, _: &Rect, _: Color, _: TextFlow) {}

    fn present(&mut self, position: Point) -> Result<(), String> {
        self.log.lock().unwrap().presented.push(position);
        Ok(())
    }

    fn show(&mut self) {
        self.log("show");
    }

    fn raise(&self) {}

    fn focus_game(&self) {
        self.log("focus game");
    }

    fn set_cursor(&self, _: Cursor) {}

    fn next_event(&mut self) -> Event {
        self.events.recv().unwrap()
    }
}

impl Drop for FakeNative {
    fn drop(&mut self) {
        self.log("closed");
    }
}

struct OpenEditor {
    window: Box<dyn EditWindow>,
    events: Receiver<EditorEvent>,
    input: Sender<Event>,
    log: Arc<Mutex<NativeLog>>,
}

const GAME_AREA: Rect = Rect {
    x: -1920,
    y: 40,
    width: 1920,
    height: 1080,
};

fn open_editor() -> OpenEditor {
    let log = Arc::new(Mutex::new(NativeLog {
        area: Some(GAME_AREA),
        presented: Vec::new(),
        calls: Vec::new(),
    }));
    let (input, native_events) = channel();
    let native = FakeNative {
        log: log.clone(),
        waker: input.clone(),
        events: native_events,
        pixels: Vec::new(),
    };
    let (sender, events) = Events::new(std::thread::current());
    let window = edit_window::open(request(None), sender, move |_| Ok(native)).unwrap();
    let editor = OpenEditor {
        window,
        events,
        input,
        log,
    };
    let opened_at = arranged(None, FULL_HD).areas();
    assert_eq!(editor.next(), EditorEvent::Moved(opened_at));
    editor
}

impl OpenEditor {
    fn next(&self) -> EditorEvent {
        self.events.recv_timeout(Duration::from_secs(10)).unwrap()
    }
}

#[test]
fn a_window_that_cannot_open_says_why() {
    let (sender, _events) = Events::new(std::thread::current());
    let result = edit_window::open(request(None), sender, |_| {
        Err::<FakeNative, _>(Failure::WindowNotFound)
    });
    assert!(matches!(result, Err(Failure::WindowNotFound)));
}

#[test]
fn the_window_reads_the_pointer_from_the_top_left_of_the_game() {
    let editor = open_editor();
    let expected = arranged(None, FULL_HD);
    let button = center(&expected.view().button(Button::Save));
    let on_screen = Point {
        x: GAME_AREA.x + button.x,
        y: GAME_AREA.y + button.y,
    };
    editor
        .input
        .send(Event::Input(Input::Press(on_screen)))
        .unwrap();
    editor
        .input
        .send(Event::Input(Input::Release(on_screen)))
        .unwrap();
    assert_eq!(editor.next(), EditorEvent::Save(expected.areas()));
    let view = expected.view().window;
    let first = editor.log.lock().unwrap().presented[0];
    assert_eq!(
        first,
        Point {
            x: GAME_AREA.x + view.x,
            y: GAME_AREA.y + view.y
        }
    );
}

#[test]
fn the_window_says_where_its_box_is_only_when_it_moves() {
    let editor = open_editor();
    let mut expected = arranged(None, FULL_HD);
    expected.input(key(Key::Down));
    editor.input.send(Event::Tick).unwrap();
    editor.input.send(Event::Input(key(Key::Down))).unwrap();
    assert_eq!(editor.next(), EditorEvent::Moved(expected.areas()));
    editor.input.send(Event::Input(key(Key::Enter))).unwrap();
    assert_eq!(editor.next(), EditorEvent::Save(expected.areas()));
}

#[test]
fn the_window_follows_the_game_and_cancels_when_it_is_gone() {
    let editor = open_editor();
    editor.log.lock().unwrap().area = Some(Rect {
        x: 100,
        ..GAME_AREA
    });
    editor.input.send(Event::Tick).unwrap();
    editor.input.send(Event::Input(key(Key::Enter))).unwrap();
    assert!(matches!(editor.next(), EditorEvent::Save(_)));
    let presented = editor.log.lock().unwrap().presented.clone();
    assert_eq!(presented[1].x - presented[0].x, 100 - GAME_AREA.x);
    editor.log.lock().unwrap().area = None;
    editor.input.send(Event::Tick).unwrap();
    assert_eq!(editor.next(), EditorEvent::Cancelled);
}

#[test]
fn a_saved_or_cancelled_window_gives_the_game_the_focus() {
    let saved = open_editor();
    saved.window.reply(Reply::Saved);
    drop(saved.window);
    assert_eq!(
        saved.log.lock().unwrap().calls,
        ["show", "focus game", "closed"]
    );

    let cancelled = open_editor();
    cancelled
        .input
        .send(Event::Input(key(Key::Escape)))
        .unwrap();
    assert_eq!(cancelled.next(), EditorEvent::Cancelled);
    drop(cancelled.window);
    assert_eq!(
        cancelled.log.lock().unwrap().calls,
        ["show", "focus game", "closed"]
    );

    let replaced = open_editor();
    drop(replaced.window);
    assert_eq!(replaced.log.lock().unwrap().calls, ["show", "closed"]);
}
