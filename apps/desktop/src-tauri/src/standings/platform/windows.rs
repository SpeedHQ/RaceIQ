//! Windows Graphics Capture for the pictures, Win32 and GDI for the editor's window.

mod capture;
mod window;

use super::{Failure, Platform, Screen, Shot};
use crate::standings::layout::{Game, Region};

/// Called on the thread that reads the board, which must never slow the game down.
pub fn start() -> Option<impl Platform> {
    capture::lower_thread_priority();
    Some(Windows)
}

struct Windows;

impl Screen for Windows {
    fn shot(&mut self, game: Game, region: Region) -> Result<Shot, Failure> {
        let window = capture::find_window(game).ok_or(Failure::WindowNotFound)?;
        Ok(capture::capture(window, game, region)?)
    }
}

impl Platform for Windows {
    type Window = window::LayeredWindow;

    fn open_window(game: Game) -> Result<Self::Window, Failure> {
        window::LayeredWindow::open(game)
    }
}
