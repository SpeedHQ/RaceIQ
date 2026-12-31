//! Systems on which the board cannot be read.

use super::{Cursor, Event, Failure, NativeWindow, Platform, Screen, Shot, TextFlow};
use crate::standings::canvas::{Color, Point, Rect};
use crate::standings::layout::{Game, Region};

pub fn start() -> Option<impl Platform> {
    None::<Nothing>
}

enum Nothing {}

impl Screen for Nothing {
    fn shot(&mut self, _: Game, _: Region) -> Result<Shot, Failure> {
        match *self {}
    }
}

impl Platform for Nothing {
    type Window = Self;

    fn open_window(_: Game) -> Result<Self, Failure> {
        Err(Failure::WindowNotFound)
    }
}

impl NativeWindow for Nothing {
    fn waker(&self) -> Box<dyn Fn() + Send> {
        match *self {}
    }

    fn game_area(&self) -> Option<Rect> {
        match *self {}
    }

    fn scale(&self) -> f64 {
        match *self {}
    }

    fn text_size(&mut self, _: &str, _: Option<i32>) -> (i32, i32) {
        match *self {}
    }

    fn pixels(&mut self, _: i32, _: i32) -> Result<&mut [Color], String> {
        match *self {}
    }

    fn draw_text(&mut self, _: &str, _: &Rect, _: Color, _: TextFlow) {
        match *self {}
    }

    fn present(&mut self, _: Point) -> Result<(), String> {
        match *self {}
    }

    fn show(&mut self) {
        match *self {}
    }

    fn raise(&self) {
        match *self {}
    }

    fn focus_game(&self) {
        match *self {}
    }

    fn set_cursor(&self, _: Cursor) {
        match *self {}
    }

    fn next_event(&mut self) -> Event {
        match *self {}
    }
}
