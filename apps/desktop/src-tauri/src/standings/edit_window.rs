//! Runs the board editor in a native window on its own thread, which exists only while editing.

use super::canvas::{Canvas, Point, Rect};
use super::client::EditRequest;
use super::editor::{Editor, EditorEvent, Reply};
use super::layout::{Game, Size};
use super::platform::{Event, Failure, Input, NativeWindow};
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, TryRecvError};
use std::thread::{Builder, JoinHandle, Thread};

/// Brings the editor's events to the worker.
pub struct Events {
    queue: Sender<EditorEvent>,
    worker: Thread,
}

impl Events {
    pub fn new(worker: Thread) -> (Self, Receiver<EditorEvent>) {
        let (queue, events) = channel();
        (Self { queue, worker }, events)
    }

    pub fn send(&self, event: EditorEvent) {
        let _ = self.queue.send(event);
        self.worker.unpark();
    }
}

/// The open editor. Dropping it closes the window and waits until it is gone.
pub trait EditWindow {
    fn reply(&self, reply: Reply);
}

struct ThreadedWindow {
    /// The thread ends when this is dropped.
    replies: Option<Sender<Reply>>,
    wake: Box<dyn Fn() + Send>,
    thread: Option<JoinHandle<()>>,
}

impl EditWindow for ThreadedWindow {
    fn reply(&self, reply: Reply) {
        if let Some(replies) = &self.replies {
            let _ = replies.send(reply);
            (self.wake)();
        }
    }
}

impl Drop for ThreadedWindow {
    fn drop(&mut self) {
        self.replies = None;
        (self.wake)();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// `open_window` runs on the window's thread. Returns when the window is on the screen.
pub fn open<W: NativeWindow>(
    request: EditRequest,
    events: Events,
    open_window: impl FnOnce(Game) -> Result<W, Failure> + Send + 'static,
) -> Result<Box<dyn EditWindow>, Failure> {
    let (replies, inbox) = channel();
    let (opened, result) = sync_channel(1);
    let thread = Builder::new()
        .name("standings-edit".into())
        .spawn(move || match Session::start(request, open_window) {
            Ok(session) => {
                let _ = opened.send(Ok(session.window.waker()));
                session.run(&inbox, &events);
            }
            Err(failure) => {
                let _ = opened.send(Err(failure));
            }
        })
        .map_err(|error| error.to_string())?;
    let wake = result
        .recv()
        .map_err(|_| "the edit window stopped".to_owned())??;
    Ok(Box::new(ThreadedWindow {
        replies: Some(replies),
        wake,
        thread: Some(thread),
    }))
}

struct Session<W> {
    window: W,
    editor: Editor,
    /// The game's client area on the screen.
    game: Rect,
    scale: f64,
}

fn size(area: &Rect) -> Size {
    Size {
        width: area.width.into(),
        height: area.height.into(),
    }
}

fn in_window(input: Input, game: &Rect) -> Input {
    let local = |point: Point| Point {
        x: point.x - game.x,
        y: point.y - game.y,
    };
    match input {
        Input::Press(point) => Input::Press(local(point)),
        Input::Move(point) => Input::Move(local(point)),
        Input::Release(point) => Input::Release(local(point)),
        input => input,
    }
}

impl<W: NativeWindow> Session<W> {
    fn start(
        request: EditRequest,
        open_window: impl FnOnce(Game) -> Result<W, Failure>,
    ) -> Result<Self, Failure> {
        let window = open_window(request.game_id)?;
        let game = window.game_area().ok_or(Failure::WindowNotFound)?;
        let scale = window.scale();
        let mut session = Self {
            window,
            editor: Editor::new(request, size(&game)),
            game,
            scale,
        };
        session.draw()?;
        session.window.show();
        Ok(session)
    }

    fn run(mut self, replies: &Receiver<Reply>, events: &Events) {
        let mut is_outdated = false;
        let mut tested = self.editor.areas();
        events.send(EditorEvent::Moved(tested));
        loop {
            let event = self.window.next_event();
            loop {
                match replies.try_recv() {
                    Ok(Reply::Saved) => return self.window.focus_game(),
                    Ok(reply) => self.editor.reply(reply),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => return,
                }
                is_outdated = true;
            }
            let Some(game) = self.window.game_area() else {
                return events.send(EditorEvent::Cancelled);
            };
            let scale = self.window.scale();
            if game != self.game || scale != self.scale {
                (self.game, self.scale) = (game, scale);
                self.editor.set_window(size(&game));
                is_outdated = true;
            }
            match event {
                Event::Tick => self.window.raise(),
                Event::Input(input) => {
                    let input = in_window(input, &game);
                    if let Input::Move(point) = input {
                        self.window.set_cursor(self.editor.cursor(point));
                    }
                    is_outdated |= self.editor.is_dragging() || !matches!(input, Input::Move(_));
                    match self.editor.input(input) {
                        Some(EditorEvent::Cancelled) => {
                            self.window.focus_game();
                            return events.send(EditorEvent::Cancelled);
                        }
                        Some(event) => events.send(event),
                        None => {}
                    }
                }
            }
            let areas = self.editor.areas();
            if areas != tested {
                tested = areas;
                events.send(EditorEvent::Moved(areas));
            }
            // A failed picture is tried again with the next event.
            is_outdated = is_outdated && self.draw().is_err();
        }
    }

    fn draw(&mut self) -> Result<(), String> {
        let Self {
            window,
            editor,
            game,
            scale,
        } = self;
        editor.arrange(*scale, &mut |text, max_width| {
            window.text_size(text, max_width)
        });
        let view = editor.view();
        let area = view.window;
        view.paint(&mut Canvas::new(
            window.pixels(area.width, area.height)?,
            area,
        ));
        for text in &view.texts {
            window.draw_text(
                &text.text,
                &text.area.moved(-area.x, -area.y),
                text.color,
                text.flow,
            );
        }
        let mut canvas = Canvas::new(window.pixels(area.width, area.height)?, area);
        canvas.make_opaque(&view.panel);
        if let Some(tag) = &view.lap_tag {
            canvas.make_opaque(tag);
        }
        window.present(Point {
            x: game.x + area.x,
            y: game.y + area.y,
        })
    }
}
