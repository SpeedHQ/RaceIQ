//! Whole-pixel rectangles, and filling them in a picture.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub fn right(&self) -> i32 {
        self.x + self.width
    }

    pub fn bottom(&self) -> i32 {
        self.y + self.height
    }

    pub fn contains(&self, point: Point) -> bool {
        (self.x..self.right()).contains(&point.x) && (self.y..self.bottom()).contains(&point.y)
    }

    pub fn inflated(&self, by: i32) -> Self {
        Self {
            x: self.x - by,
            y: self.y - by,
            width: self.width + 2 * by,
            height: self.height + 2 * by,
        }
    }

    pub fn union(&self, other: &Self) -> Self {
        let (x, y) = (self.x.min(other.x), self.y.min(other.y));
        Self {
            x,
            y,
            width: self.right().max(other.right()) - x,
            height: self.bottom().max(other.bottom()) - y,
        }
    }

    pub fn moved(&self, dx: i32, dy: i32) -> Self {
        Self {
            x: self.x + dx,
            y: self.y + dy,
            ..*self
        }
    }
}

/// `0xAARRGGBB`, with the color already multiplied by the alpha.
pub type Color = u32;

pub struct Canvas<'a> {
    pixels: &'a mut [Color],
    /// What the pixels show.
    area: Rect,
}

impl<'a> Canvas<'a> {
    pub fn new(pixels: &'a mut [Color], area: Rect) -> Self {
        Self { pixels, area }
    }

    fn change(&mut self, rect: &Rect, change: impl Fn(&mut [Color])) {
        let column = |x: i32| (x - self.area.x).clamp(0, self.area.width) as usize;
        let row = |y: i32| (y - self.area.y).clamp(0, self.area.height) as usize;
        let (columns, rows) = (
            column(rect.x)..column(rect.right()),
            row(rect.y)..row(rect.bottom()),
        );
        let width = self.area.width as usize;
        for line in rows {
            change(&mut self.pixels[line * width..][columns.clone()]);
        }
    }

    /// Replaces what was there.
    pub fn fill(&mut self, rect: &Rect, color: Color) {
        self.change(rect, |pixels| pixels.fill(color));
    }

    /// Draws lines along the inside of the rectangle's edges.
    pub fn frame(&mut self, rect: &Rect, thickness: i32, color: Color) {
        self.fill(
            &Rect {
                height: thickness,
                ..*rect
            },
            color,
        );
        self.fill(
            &Rect {
                y: rect.bottom() - thickness,
                height: thickness,
                ..*rect
            },
            color,
        );
        self.fill(
            &Rect {
                width: thickness,
                ..*rect
            },
            color,
        );
        self.fill(
            &Rect {
                x: rect.right() - thickness,
                width: thickness,
                ..*rect
            },
            color,
        );
    }

    pub fn make_opaque(&mut self, rect: &Rect) {
        self.change(rect, |pixels| {
            pixels.iter_mut().for_each(|pixel| *pixel |= 0xff00_0000)
        });
    }
}
