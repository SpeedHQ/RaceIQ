//! What the standings reader needs from an operating system. A new system adds one module here.
#![cfg_attr(
    not(windows),
    allow(
        dead_code,
        reason = "only a supported system creates pictures and events"
    )
)]

pub mod game_window;
#[cfg(not(windows))]
mod unsupported;
#[cfg(windows)]
mod windows;

#[cfg(not(windows))]
pub use self::unsupported::start;
#[cfg(windows)]
pub use self::windows::start;

use super::canvas::{Color, Point, Rect};
use super::client::Problem;
use super::layout::{Areas, Game, Hud};
use image::RgbImage;
use std::time::Instant;

pub struct Shot {
    /// Only the pixels of the board.
    pub image: RgbImage,
    /// The pixels of each part; `None` when the game does not show it.
    pub hud: Hud<RgbImage>,
    /// Size of the game window's client area.
    pub window: (u32, u32),
    /// When this picture was on screen.
    pub at: Instant,
}

#[derive(Debug)]
pub enum Failure {
    WindowNotFound,
    Failed(String),
}

impl Failure {
    pub fn problem(&self) -> Problem {
        match self {
            Self::WindowNotFound => Problem::WindowNotFound,
            Self::Failed(_) => Problem::CaptureFailed,
        }
    }
}

impl From<String> for Failure {
    fn from(reason: String) -> Self {
        Self::Failed(reason)
    }
}

pub trait Screen {
    /// Finds the game window and captures one picture of it, without the windows above it. No
    /// capture stays open afterwards. A part that was never placed is taken from its default place.
    fn shot(&mut self, game: Game, areas: Areas) -> Result<Shot, Failure>;
}

pub trait Platform: Screen + 'static {
    type Window: NativeWindow;

    /// Finds the game window and creates a hidden window for the editor, on the thread that will
    /// use it.
    fn open_window(game: Game) -> Result<Self::Window, Failure>;
}

/// A borderless window with an alpha channel, above the game. Clicks go through transparent
/// pixels. Dropping it removes everything it created. All positions are physical screen pixels.
pub trait NativeWindow: 'static {
    /// Makes `next_event` return a tick. Works on every thread.
    fn waker(&self) -> Box<dyn Fn() + Send>;

    /// The game's client area, or `None` when the game is closed or minimized.
    fn game_area(&self) -> Option<Rect>;

    /// 1.0 for a monitor with 96 dots per inch.
    fn scale(&self) -> f64;

    /// Width and height of the text at the current scale, in lines of `max_width` or in one line.
    fn text_size(&mut self, text: &str, max_width: Option<i32>) -> (i32, i32);

    /// The picture for the next `present`. Pixels of the last picture stay when the size does.
    fn pixels(&mut self, width: i32, height: i32) -> Result<&mut [Color], String>;

    /// Draws into the picture, over opaque pixels. May damage their alpha.
    fn draw_text(&mut self, text: &str, area: &Rect, color: Color, flow: TextFlow);

    /// Puts the picture on the screen.
    fn present(&mut self, position: Point) -> Result<(), String>;

    /// Brings the game to the front, then this window above it with the keyboard focus.
    fn show(&mut self);

    /// Puts the window above all others again, without the focus.
    fn raise(&self);

    fn focus_game(&self);

    fn set_cursor(&self, cursor: Cursor);

    /// Blocks until something happens. Ticks at least four times a second.
    fn next_event(&mut self) -> Event;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextFlow {
    Wrapped,
    /// One line in the middle of the area.
    Centered,
    /// One line that ends with dots when it is too long.
    Line,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cursor {
    Arrow,
    Hand,
    Move,
    /// From the top left to the bottom right.
    ResizeDown,
    /// From the bottom left to the top right.
    ResizeUp,
}

pub enum Event {
    Input(Input),
    Tick,
}

#[derive(Clone, Copy, Debug)]
pub enum Input {
    /// The main button. The window gets all pointer events until the release.
    Press(Point),
    Move(Point),
    Release(Point),
    /// The system took the pointer away before the release.
    PointerLost,
    Key(KeyPress),
    /// The system asks the window to close.
    Close,
}

#[derive(Clone, Copy, Debug)]
pub struct KeyPress {
    pub key: Key,
    pub shift: bool,
    /// Whether the key is held and this press repeats.
    pub is_repeat: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Left,
    Right,
    Up,
    Down,
    Tab,
    Enter,
    Space,
    Escape,
}
