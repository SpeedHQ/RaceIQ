//! The board editor: its state, what input does to it, and how it looks. Positions are pixels from
//! the top left of the game's client area.

use super::board_box::{BoxLimits, Corner};
use super::canvas::{Canvas, Color, Point, Rect};
use super::client::{EditRequest, Labels};
use super::layout::{Game, PixelRect, Region, Size};
use super::platform::{Cursor, Input, Key, KeyPress, TextFlow};
use super::read::Row;
use super::recognize::OcrText;

/// A held key repeats, and would need minutes to cross the window one pixel at a time.
const HELD_KEY_STEP: f64 = 10.0;

const ACCENT: Color = 0xff22_d3ee;
const DARK_EDGE: Color = 0xd000_0000;
/// Looks transparent, but still catches the pointer.
const CATCHES_POINTER: Color = 0x0100_0000;
const PANEL: Color = 0xff0d_0d0d;
const PANEL_EDGE: Color = 0xff7b_7b7b;
const BUTTON: Color = 0xff2a_2a2a;
const TEXT: Color = 0xfff5_f5f5;
const MUTED: Color = 0xffaa_aaaa;
const ERROR: Color = 0xfff8_7171;
const ON_ACCENT: Color = 0xff00_0000;
const FOCUS: Color = 0xffff_ffff;

/// Shown sizes before scaling.
const HANDLE: f64 = 12.0;
const HANDLE_REACH: f64 = 24.0;
const PADDING: f64 = 12.0;
const GAP: f64 = 8.0;
const PANEL_WIDTH: f64 = 340.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum EditorEvent {
    Test(Region),
    Save(Region),
    /// The driver cancelled, or the game window went away.
    Cancelled,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Reply {
    TestRows(Vec<Row>),
    TestFailed,
    SaveFailed,
    Saved,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Button {
    Test,
    Reset,
    Cancel,
    Save,
}

impl Button {
    pub const ALL: [Self; 4] = [Self::Test, Self::Reset, Self::Cancel, Self::Save];

    fn label(self, labels: &Labels) -> &str {
        match self {
            Self::Test => &labels.test,
            Self::Reset => &labels.reset,
            Self::Cancel => &labels.cancel,
            Self::Save => &labels.save,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Target {
    Box,
    Corner(Corner),
    Button(Button),
}

struct Grab {
    target: Target,
    from: Point,
    start: PixelRect,
}

/// Position, name, gap, penalty and pit stops.
type RowText = [String; 5];

enum TestResult {
    None,
    Rows(Vec<RowText>),
    Failed,
}

pub struct Text {
    pub text: String,
    pub area: Rect,
    pub color: Color,
    pub flow: TextFlow,
}

struct ButtonView {
    button: Button,
    area: Rect,
    is_enabled: bool,
    has_focus: bool,
}

/// Where everything is. The panel is above the box, so it also gets the pointer first.
#[derive(Default)]
pub struct View {
    /// The smallest rectangle that holds everything.
    pub window: Rect,
    pub panel: Rect,
    pub texts: Vec<Text>,
    board: Rect,
    board_has_focus: bool,
    cells: Vec<Rect>,
    /// Larger than what is drawn.
    corners: Vec<(Corner, Rect)>,
    buttons: Vec<ButtonView>,
    scale: f64,
}

/// Measures a text in lines of the given width, or in one line.
type Measure<'a> = &'a mut dyn FnMut(&str, Option<i32>) -> (i32, i32);

fn scaled(length: f64, scale: f64) -> i32 {
    ((length * scale).round() as i32).max(1)
}

/// Neighbouring rectangles stay neighbours.
fn whole_pixels(rect: &PixelRect) -> Rect {
    let (x, y) = (rect.x.round() as i32, rect.y.round() as i32);
    Rect {
        x,
        y,
        width: (rect.x + rect.width).round() as i32 - x,
        height: (rect.y + rect.height).round() as i32 - y,
    }
}

pub struct Editor {
    game: Game,
    labels: Labels,
    limits: BoxLimits,
    board: PixelRect,
    /// The driver's last choice. Fitting it to another window never changes it.
    chosen: Region,
    grab: Option<Grab>,
    /// `None` when the box has the keyboard focus.
    focused: Option<Button>,
    /// The region that is being read.
    pending_test: Option<Region>,
    test: TestResult,
    is_saving: bool,
    has_save_error: bool,
    view: View,
}

impl Editor {
    pub fn new(request: EditRequest, window: Size) -> Self {
        let limits = BoxLimits::new(request.game_id, window);
        let board = request
            .region
            .map_or_else(|| limits.default_box(), |region| limits.fitted(&region));
        Self {
            game: request.game_id,
            labels: request.labels,
            limits,
            board,
            chosen: request.region.unwrap_or_else(|| limits.to_region(&board)),
            grab: None,
            focused: None,
            pending_test: None,
            test: TestResult::None,
            is_saving: false,
            has_save_error: false,
            view: View::default(),
        }
    }

    pub fn view(&self) -> &View {
        &self.view
    }

    pub fn region(&self) -> Region {
        self.limits.to_region(&self.board)
    }

    pub fn is_dragging(&self) -> bool {
        self.grab.is_some()
    }

    /// The game window has another size. The box keeps its place and size in proportion.
    pub fn set_window(&mut self, window: Size) {
        if window == self.limits.window {
            return;
        }
        self.limits = BoxLimits::new(self.game, window);
        self.board = self.limits.fitted(&self.chosen);
        self.grab = None;
        self.test = TestResult::None;
    }

    fn place(&mut self, board: PixelRect) {
        if board == self.board {
            return;
        }
        self.board = board;
        self.chosen = self.region();
        self.test = TestResult::None;
        self.has_save_error = false;
    }

    fn target(&self, point: Point) -> Option<Target> {
        let view = &self.view;
        if view.panel.contains(point) {
            return view
                .buttons
                .iter()
                .find(|view| view.area.contains(point))
                .map(|view| Target::Button(view.button));
        }
        let corner = view.corners.iter().find(|(_, area)| area.contains(point));
        corner
            .map(|&(corner, _)| Target::Corner(corner))
            .or_else(|| view.board.contains(point).then_some(Target::Box))
    }

    pub fn cursor(&self, point: Point) -> Cursor {
        match self
            .grab
            .as_ref()
            .map(|grab| grab.target)
            .or_else(|| self.target(point))
        {
            None => Cursor::Arrow,
            Some(Target::Box) => Cursor::Move,
            Some(Target::Button(_)) => Cursor::Hand,
            Some(Target::Corner(Corner::TopLeft | Corner::BottomRight)) => Cursor::ResizeDown,
            Some(Target::Corner(_)) => Cursor::ResizeUp,
        }
    }

    /// While the backend stores the region, nothing may change it.
    pub fn input(&mut self, input: Input) -> Option<EditorEvent> {
        if self.is_saving {
            return None;
        }
        match input {
            Input::Press(from) => {
                self.focused = None;
                self.grab = self.target(from).map(|target| Grab {
                    target,
                    from,
                    start: self.board,
                });
                None
            }
            Input::Move(point) => {
                self.drag(point);
                None
            }
            Input::Release(point) => match self.grab.take()?.target {
                Target::Button(button) if self.target(point) == Some(Target::Button(button)) => {
                    self.press(button)
                }
                _ => None,
            },
            Input::PointerLost => {
                if let Some(grab) = self.grab.take() {
                    self.place(grab.start);
                }
                None
            }
            Input::Key(press) => self.key(press),
            Input::Close => Some(EditorEvent::Cancelled),
        }
    }

    fn drag(&mut self, point: Point) {
        let Some(Grab {
            target,
            from,
            start,
        }) = &self.grab
        else {
            return;
        };
        let (dx, dy) = (f64::from(point.x - from.x), f64::from(point.y - from.y));
        let board = match *target {
            Target::Box => self.limits.moved(start, dx, dy),
            Target::Corner(corner) => self.limits.corner_dragged(start, corner, dx, dy),
            Target::Button(_) => return,
        };
        self.place(board);
    }

    fn key(
        &mut self,
        KeyPress {
            key,
            shift,
            is_repeat,
        }: KeyPress,
    ) -> Option<EditorEvent> {
        if key == Key::Escape {
            return Some(EditorEvent::Cancelled);
        }
        if self.is_dragging() {
            return None;
        }
        let (dx, dy) = match key {
            Key::Left => (-1.0, 0.0),
            Key::Right => (1.0, 0.0),
            Key::Up => (0.0, -1.0),
            Key::Down => (0.0, 1.0),
            Key::Tab => {
                self.move_focus(shift);
                return None;
            }
            Key::Enter if !is_repeat => return self.press(self.focused.unwrap_or(Button::Save)),
            Key::Space if !is_repeat => return self.press(self.focused?),
            _ => return None,
        };
        let step = if is_repeat { HELD_KEY_STEP } else { 1.0 };
        let (dx, dy) = (dx * step, dy * step);
        self.place(if shift {
            self.limits
                .resized(&self.board, self.board.width + dx + dy * self.limits.aspect)
        } else {
            self.limits.moved(&self.board, dx, dy)
        });
        None
    }

    fn move_focus(&mut self, backwards: bool) {
        let stops = [
            None,
            Some(Button::Test),
            Some(Button::Reset),
            Some(Button::Cancel),
            Some(Button::Save),
        ];
        let current = stops
            .iter()
            .position(|&stop| stop == self.focused)
            .unwrap_or(0);
        let step = if backwards { stops.len() - 1 } else { 1 };
        self.focused = stops[(current + step) % stops.len()];
    }

    fn is_enabled(&self, button: Button) -> bool {
        !self.is_saving && (button != Button::Test || self.pending_test.is_none())
    }

    fn press(&mut self, button: Button) -> Option<EditorEvent> {
        if !self.is_enabled(button) {
            return None;
        }
        match button {
            Button::Test => {
                let region = self.region();
                self.pending_test = Some(region);
                self.test = TestResult::None;
                Some(EditorEvent::Test(region))
            }
            Button::Reset => {
                self.place(self.limits.default_box());
                None
            }
            Button::Cancel => Some(EditorEvent::Cancelled),
            Button::Save => {
                self.is_saving = true;
                self.has_save_error = false;
                Some(EditorEvent::Save(self.region()))
            }
        }
    }

    pub fn reply(&mut self, reply: Reply) {
        match reply {
            Reply::TestRows(rows) => self.finish_test(TestResult::Rows(row_texts(rows))),
            Reply::TestFailed => self.finish_test(TestResult::Failed),
            Reply::SaveFailed => {
                self.is_saving = false;
                self.has_save_error = true;
            }
            Reply::Saved => self.is_saving = false,
        }
    }

    /// The box may have moved since the test started.
    fn finish_test(&mut self, result: TestResult) {
        if self.pending_test.take() == Some(self.region()) {
            self.test = result;
        }
    }

    pub fn arrange(&mut self, scale: f64, measure: Measure) {
        let board = whole_pixels(&self.board);
        let reach = scaled(HANDLE_REACH, scale);
        let corners = Corner::ALL.map(|corner| {
            let x = if corner.is_right() {
                board.right()
            } else {
                board.x
            };
            let y = if corner.is_bottom() {
                board.bottom()
            } else {
                board.y
            };
            (
                corner,
                Rect {
                    x: x - reach / 2,
                    y: y - reach / 2,
                    width: reach,
                    height: reach,
                },
            )
        });
        let surrounded = corners
            .iter()
            .fold(board, |all, (_, corner)| all.union(corner));

        let mut panel = self.build_panel(scale, measure);
        let place = self.panel_place(&surrounded, &panel.area, scaled(GAP, scale));
        panel
            .texts
            .iter_mut()
            .for_each(|text| text.area = text.area.moved(place.x, place.y));
        panel
            .buttons
            .iter_mut()
            .for_each(|button| button.area = button.area.moved(place.x, place.y));
        let area = panel.area.moved(place.x, place.y);

        let region = &self.game.layout().region;
        let zoom = (
            self.board.width / region.width,
            self.board.height / region.height,
        );
        let cells = self.game.layout().cells().map(|cell| {
            whole_pixels(&PixelRect {
                x: self.board.x + cell.x * zoom.0,
                y: self.board.y + cell.y * zoom.1,
                width: cell.width * zoom.0,
                height: cell.height * zoom.1,
            })
        });
        self.view = View {
            window: surrounded.union(&area),
            panel: area,
            texts: panel.texts,
            board,
            board_has_focus: self.focused.is_none(),
            cells: cells.collect(),
            corners: corners.into(),
            buttons: panel.buttons,
            scale,
        };
    }

    /// Above the box, else below it, and always inside the game.
    fn panel_place(&self, board: &Rect, panel: &Rect, gap: i32) -> Point {
        let (width, height) = (
            self.limits.window.width as i32,
            self.limits.window.height as i32,
        );
        let (above, below) = (board.y - gap - panel.height, board.bottom() + gap);
        let y =
            if above >= 0 || (below + panel.height > height && board.y > height - board.bottom()) {
                above
            } else {
                below
            };
        let within = |start: i32, length: i32, room: i32| start.min(room - length).max(0);
        Point {
            x: within(board.x, panel.width, width),
            y: within(y, panel.height, height),
        }
    }

    fn build_panel(&self, scale: f64, measure: Measure) -> Panel {
        let px = |length: f64| scaled(length, scale);
        let (padding, gap) = (px(PADDING), px(GAP));
        let buttons = Button::ALL.map(|button| {
            let (width, height) = measure(button.label(&self.labels), None);
            (
                button,
                width + 2 * px(14.0),
                (height + 2 * px(6.0)).max(px(HANDLE_REACH)),
            )
        });
        let table = match &self.test {
            TestResult::Rows(rows) => Some(Table::new(rows, px(12.0), measure)),
            _ => None,
        };
        let all_buttons = buttons.iter().map(|(_, width, _)| width + gap).sum::<i32>() - gap;
        let widest = (self.limits.window.width as i32 - 2 * padding).max(1);
        let width = px(PANEL_WIDTH)
            .max(all_buttons)
            .max(table.as_ref().map_or(0, Table::width))
            .min(widest);
        let mut panel = Panel {
            area: Rect::default(),
            left: padding,
            width,
            y: padding,
            gap,
            texts: Vec::new(),
            buttons: Vec::new(),
        };

        panel.add_text(&self.labels.help, TEXT, measure);
        let (mut x, mut row_height) = (padding, 0);
        for (button, button_width, height) in buttons {
            let button_width = button_width.min(width);
            if x > padding && x + button_width > padding + width {
                x = padding;
                panel.y += row_height + gap;
                row_height = 0;
            }
            let area = Rect {
                x,
                y: panel.y,
                width: button_width,
                height,
            };
            let is_enabled = self.is_enabled(button);
            let color = match button {
                _ if !is_enabled => MUTED,
                Button::Save => ON_ACCENT,
                _ => TEXT,
            };
            let text = button.label(&self.labels).to_owned();
            panel.texts.push(Text {
                text,
                area,
                color,
                flow: TextFlow::Centered,
            });
            panel.buttons.push(ButtonView {
                button,
                area,
                is_enabled,
                has_focus: self.focused == Some(button),
            });
            x += button_width + gap;
            row_height = row_height.max(height);
        }
        panel.y += row_height + gap;

        if self.has_save_error {
            panel.add_text(&self.labels.save_error, ERROR, measure);
        }
        if self.pending_test.is_some() {
            panel.add_text(&self.labels.testing, MUTED, measure);
        } else {
            match (&self.test, table) {
                (TestResult::Failed, _) => panel.add_text(&self.labels.test_error, ERROR, measure),
                (_, Some(table)) if table.rows.is_empty() => {
                    panel.add_text(&self.labels.test_empty, MUTED, measure)
                }
                (_, Some(table)) => panel.add_table(&table),
                _ => {}
            }
        }
        panel.area = Rect {
            x: 0,
            y: 0,
            width: width + 2 * padding,
            height: panel.y - gap + padding,
        };
        panel
    }
}

fn row_texts(rows: Vec<Row>) -> Vec<RowText> {
    let text = |text: Option<OcrText>| text.map(|text| text.text).unwrap_or_default();
    rows.into_iter()
        .map(|row| {
            [
                text(row.position),
                text(row.name),
                text(row.gap),
                text(row.penalty),
                text(row.pit_stops),
            ]
        })
        .filter(|row| row.iter().any(|text| !text.is_empty()))
        .collect()
}

struct Table<'a> {
    rows: &'a [RowText],
    columns: [i32; 5],
    row_height: i32,
    space: i32,
}

impl<'a> Table<'a> {
    fn new(rows: &'a [RowText], space: i32, measure: Measure) -> Self {
        let (mut columns, mut row_height) = ([0; 5], 0);
        for row in rows {
            for (column, text) in columns.iter_mut().zip(row) {
                let (width, height) = measure(text, None);
                *column = width.max(*column);
                row_height = height.max(row_height);
            }
        }
        Self {
            rows,
            columns,
            row_height,
            space,
        }
    }

    fn width(&self) -> i32 {
        self.columns.iter().sum::<i32>() + 3 * self.space
    }
}

/// The panel while it is filled from top to bottom, as if it were at 0, 0.
struct Panel {
    area: Rect,
    left: i32,
    /// Between the paddings.
    width: i32,
    y: i32,
    gap: i32,
    texts: Vec<Text>,
    buttons: Vec<ButtonView>,
}

impl Panel {
    fn add_text(&mut self, text: &str, color: Color, measure: Measure) {
        let (_, height) = measure(text, Some(self.width));
        let area = Rect {
            x: self.left,
            y: self.y,
            width: self.width,
            height,
        };
        self.texts.push(Text {
            text: text.to_owned(),
            area,
            color,
            flow: TextFlow::Wrapped,
        });
        self.y += height + self.gap;
    }

    fn add_table(&mut self, table: &Table) {
        let mut columns = table.columns;
        let missing = (table.width() - self.width).max(0);
        columns[1] = (columns[1] - missing).max(0);
        for row in table.rows {
            let mut x = self.left;
            for (width, text) in columns.into_iter().zip(row) {
                let area = Rect {
                    x,
                    y: self.y,
                    width,
                    height: table.row_height,
                };
                self.texts.push(Text {
                    text: text.clone(),
                    area,
                    color: TEXT,
                    flow: TextFlow::Line,
                });
                x += width + table.space;
            }
            self.y += table.row_height;
        }
        self.y += self.gap;
    }
}

impl View {
    /// Draws everything except the texts.
    pub fn paint(&self, canvas: &mut Canvas) {
        let px = |length: f64| scaled(length, self.scale);
        let (edge, line) = (px(1.0), px(2.0));
        canvas.fill(&self.window, 0);
        for (_, corner) in &self.corners {
            canvas.fill(corner, CATCHES_POINTER);
        }
        canvas.fill(&self.board, CATCHES_POINTER);
        for cell in &self.cells {
            canvas.frame(&cell.inflated(edge), 3 * edge, DARK_EDGE);
        }
        for cell in &self.cells {
            canvas.frame(cell, edge, ACCENT);
        }

        let mut outline = self.board.inflated(edge);
        canvas.frame(&outline, edge, DARK_EDGE);
        let mut surround = |thickness: i32, color: Color| {
            outline = outline.inflated(thickness);
            canvas.frame(&outline, thickness, color);
        };
        surround(line, ACCENT);
        surround(edge, DARK_EDGE);
        if self.board_has_focus {
            surround(line, FOCUS);
            surround(edge, DARK_EDGE);
        }
        for (_, corner) in &self.corners {
            let shown = corner.inflated((px(HANDLE) - corner.width) / 2);
            canvas.fill(&shown, ON_ACCENT);
            canvas.fill(&shown.inflated(-line), ACCENT);
        }

        canvas.fill(&self.panel, PANEL);
        canvas.frame(&self.panel, edge, PANEL_EDGE);
        for view in &self.buttons {
            if view.button == Button::Save && view.is_enabled {
                canvas.fill(&view.area, ACCENT);
            } else {
                canvas.fill(&view.area, BUTTON);
                canvas.frame(&view.area, edge, PANEL_EDGE);
            }
            if view.has_focus {
                canvas.frame(&view.area.inflated(edge + line), line, FOCUS);
            }
        }
    }

    #[cfg(test)]
    pub fn button(&self, button: Button) -> Rect {
        self.buttons
            .iter()
            .find(|view| view.button == button)
            .unwrap()
            .area
    }

    #[cfg(test)]
    pub fn board(&self) -> Rect {
        self.board
    }
}
