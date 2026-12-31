//! Where the board box may be in the game window, and how it moves. All sizes are window pixels.

use super::layout::{Game, PixelRect, Region, Size};

/// Text in lower rows cannot be read.
const MIN_ROW_HEIGHT: f64 = 10.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl Corner {
    pub const ALL: [Self; 4] = [
        Self::TopLeft,
        Self::TopRight,
        Self::BottomLeft,
        Self::BottomRight,
    ];

    pub fn is_right(self) -> bool {
        matches!(self, Self::TopRight | Self::BottomRight)
    }

    pub fn is_bottom(self) -> bool {
        matches!(self, Self::BottomLeft | Self::BottomRight)
    }
}

/// Unlike `f64::clamp`, accepts a `max` that rounding put just below `min`.
fn clamp(value: f64, min: f64, max: f64) -> f64 {
    value.min(max).max(min)
}

/// What a box may look like in one game window.
#[derive(Clone, Copy)]
pub struct BoxLimits {
    game: Game,
    pub window: Size,
    pub aspect: f64,
    pub min_width: f64,
    max_width: f64,
}

impl BoxLimits {
    pub fn new(game: Game, window: Size) -> Self {
        let layout = game.layout();
        let aspect = layout.region.width / layout.region.height;
        let max_width = window.width.min(window.height * aspect);
        let min_width = max_width.min(layout.region.width * MIN_ROW_HEIGHT / layout.rows.height);
        Self {
            game,
            window,
            aspect,
            min_width,
            max_width,
        }
    }

    fn place(&self, x: f64, y: f64, width: f64) -> PixelRect {
        let width = clamp(width, self.min_width, self.max_width);
        let height = width / self.aspect;
        PixelRect {
            x: clamp(x, 0.0, self.window.width - width),
            y: clamp(y, 0.0, self.window.height - height),
            width,
            height,
        }
    }

    /// The game's default place. Windows of another shape keep the board's distance to the nearest edges.
    pub fn default_box(&self) -> PixelRect {
        let layout = self.game.layout();
        let (reference, region) = (layout.window, layout.region);
        let scale =
            (self.window.width / reference.width).min(self.window.height / reference.height);
        let (width, height) = (region.width * scale, region.height * scale);
        self.place(
            region.x / (reference.width - region.width) * (self.window.width - width),
            region.y / (reference.height - region.height) * (self.window.height - height),
            width,
        )
    }

    /// Restores the board's shape when the window had another one when the region was saved.
    pub fn fitted(&self, region: &Region) -> PixelRect {
        let width = (region.width * self.window.width)
            .min(region.height * self.window.height * self.aspect);
        self.place(
            region.x * self.window.width,
            region.y * self.window.height,
            width,
        )
    }

    pub fn to_region(self, board: &PixelRect) -> Region {
        Region {
            x: board.x / self.window.width,
            y: board.y / self.window.height,
            width: (board.width / self.window.width).min(1.0),
            height: (board.height / self.window.height).min(1.0),
        }
    }

    pub fn moved(&self, board: &PixelRect, dx: f64, dy: f64) -> PixelRect {
        self.place(board.x + dx, board.y + dy, board.width)
    }

    /// Keeps the top left corner, and moves the box only when it would leave the window.
    pub fn resized(&self, board: &PixelRect, width: f64) -> PixelRect {
        self.place(board.x, board.y, width)
    }

    /// Drags one corner while the opposite corner stays where it is.
    pub fn corner_dragged(&self, start: &PixelRect, corner: Corner, dx: f64, dy: f64) -> PixelRect {
        let (right, bottom) = (start.x + start.width, start.y + start.height);
        let outward_x = if corner.is_right() { dx } else { -dx };
        let outward_y = if corner.is_bottom() { dy } else { -dy };
        let diagonal = start.width.powi(2) + start.height.powi(2);
        let growth = (outward_x * start.width + outward_y * start.height) / diagonal;
        let room_x = if corner.is_right() {
            self.window.width - start.x
        } else {
            right
        };
        let room_y = if corner.is_bottom() {
            self.window.height - start.y
        } else {
            bottom
        };
        let width = clamp(
            start.width * (1.0 + growth),
            self.min_width,
            room_x.min(room_y * self.aspect),
        );
        self.place(
            if corner.is_right() {
                start.x
            } else {
                right - width
            },
            if corner.is_bottom() {
                start.y
            } else {
                bottom - width / self.aspect
            },
            width,
        )
    }
}
