//! The capture loop: does what the backend's config asks for, and nothing while it asks for nothing.

use super::client::{Client, Config, EditReport, EditRequest, Problem};
use super::edit_window::{EditWindow, Events};
use super::editor::{EditorEvent, Reply};
use super::layout::{Areas, Board, Game, Hud, HudPart, Region};
use super::pixels::is_black;
use super::platform::{Failure, Screen, Shot};
use super::read::{Read, Reader, Row};
use super::recognize::OcrText;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::thread::{Builder, Thread};
use std::time::{Duration, Instant};

/// A night scene can be black for a moment; a blocked capture stays black.
const BLACK_READS: u32 = 4;

#[derive(Clone, Copy)]
pub struct Timing {
    /// From the start of one check to the next.
    pub check: Duration,
    /// Between the two reads of a check, so that one can confirm the other.
    pub second_read: Duration,
    /// Between two live tests of an open editor, so that a moving box never causes more of them.
    pub live_test: Duration,
    /// Before asking for the config again after an error.
    pub retry: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            check: Duration::from_secs(5),
            second_read: Duration::from_millis(250),
            live_test: Duration::from_millis(500),
            retry: Duration::from_secs(2),
        }
    }
}

/// The newest config that the worker has not seen yet. `Err` closes the gate.
type Inbox = Mutex<Option<Result<Config, String>>>;

/// Keeps asking for the config until the worker that owns the inbox is gone. The backend holds
/// these requests, so they have their own thread and never delay a check or the shutdown.
fn watch_config(client: &Client, inbox: &Weak<Inbox>, worker: &Thread, retry: Duration) {
    let mut after = None;
    loop {
        let config = client.config(after);
        after = config.as_ref().ok().map(|config| config.read_request);
        let Some(inbox) = inbox.upgrade() else {
            return;
        };
        *inbox.lock().unwrap_or_else(PoisonError::into_inner) = Some(config);
        drop(inbox);
        worker.unpark();
        if after.is_none() {
            std::thread::sleep(retry);
        }
    }
}

struct Edit {
    game: Game,
    window: Box<dyn EditWindow>,
    events: Receiver<EditorEvent>,
    /// Where the boxes are, once the window said so.
    areas: Option<Areas>,
    next_test: Instant,
    has_test_failed: bool,
}

pub struct Worker<S, R, E> {
    client: Client,
    screen: S,
    open_reader: R,
    open_editor: E,
    reader: Option<Box<dyn Reader>>,
    timing: Timing,
    live: Option<(Game, Areas)>,
    sequence: u64,
    read_request: Option<u64>,
    next_read: Instant,
    next_check: Instant,
    /// Whether the next read is the second one of a check.
    is_confirming: bool,
    /// Whether another check was requested during this one.
    check_again: bool,
    black_reads: u32,
    /// The newest edit that was handled, also after its window closed.
    edit_id: Option<String>,
    edit: Option<Edit>,
    /// What the backend was not told yet about the newest edit.
    edit_report: Option<EditReport>,
    problem: Option<Problem>,
    /// What the backend was last told; `None` when it may not know.
    reported: Option<Option<Problem>>,
}

impl<S, R, E> Worker<S, R, E>
where
    S: Screen,
    R: FnMut() -> Result<Box<dyn Reader>, String>,
    E: FnMut(EditRequest, Events) -> Result<Box<dyn EditWindow>, Failure>,
{
    pub fn new(client: Client, screen: S, open_reader: R, open_editor: E, timing: Timing) -> Self {
        Self {
            client,
            screen,
            open_reader,
            open_editor,
            reader: None,
            timing,
            live: None,
            sequence: 0,
            read_request: None,
            next_read: Instant::now(),
            next_check: Instant::now(),
            is_confirming: false,
            check_again: false,
            black_reads: 0,
            edit_id: None,
            edit: None,
            edit_report: None,
            problem: None,
            reported: None,
        }
    }

    pub fn run(&mut self, stop: &AtomicBool) {
        let inbox = Arc::new(Inbox::default());
        let watcher = Builder::new().name("standings-config".into()).spawn({
            let (client, inbox) = (self.client.clone(), Arc::downgrade(&inbox));
            let (worker, retry) = (std::thread::current(), self.timing.retry);
            move || watch_config(&client, &inbox, &worker, retry)
        });
        if let Err(error) = watcher {
            eprintln!("RaceIQ standings: could not start: {error}");
            return;
        }
        while !stop.load(Ordering::SeqCst) {
            let config = inbox.lock().unwrap_or_else(PoisonError::into_inner).take();
            if let Some(config) = config {
                self.apply(config);
                // A blocking call can use up the wake-up for a newer config or the stop.
                continue;
            }
            if let Some(event) = self
                .edit
                .as_ref()
                .and_then(|edit| edit.events.try_recv().ok())
            {
                self.handle_edit_event(event);
                continue;
            }
            let now = Instant::now();
            let next_read = self.live.map(|_| self.next_read);
            let next_test = self
                .edit
                .as_ref()
                .and_then(|edit| edit.areas.map(|_| edit.next_test));
            if next_test.is_some_and(|at| at <= now) {
                self.test();
            } else if next_read.is_some_and(|at| at <= now) {
                self.continue_check();
            } else if let Some(at) = next_read.into_iter().chain(next_test).min() {
                std::thread::park_timeout(at - now);
            } else {
                std::thread::park();
            }
        }
    }

    fn start_check(&mut self) {
        self.next_read = Instant::now();
        self.is_confirming = false;
        self.check_again = false;
    }

    fn continue_check(&mut self) {
        let now = Instant::now();
        if !self.is_confirming {
            self.next_check = now + self.timing.check;
        }
        let was_read = self.read_live();
        if was_read && !self.is_confirming {
            self.is_confirming = true;
            self.next_read = now + self.timing.second_read;
        } else if self.check_again {
            self.start_check();
        } else {
            self.is_confirming = false;
            self.next_read = self.next_check;
        }
    }

    fn apply(&mut self, config: Result<Config, String>) {
        let Ok(config) = config else {
            // The backend may have restarted and forgotten the problem.
            self.reported = None;
            self.stop_live();
            return;
        };
        let was_live = self.live.is_some();
        let areas = config.region.map(|board| Areas {
            board,
            hud: [config.lap_region, config.tire_region],
        });
        self.live = config.game_id.zip(areas).filter(|_| config.capture);
        let is_requested =
            self.read_request.replace(config.read_request) != Some(config.read_request);
        if !was_live || (is_requested && !self.is_confirming) {
            self.start_check();
        } else if is_requested {
            self.check_again = true;
        }
        self.update_edit(config.edit);
        if self.live.is_none() {
            self.release();
            if self.problem == Some(Problem::WindowNotFound) {
                self.problem = None;
            }
        }
        self.report_problem();
    }

    /// Returns whether the board was read.
    fn read_live(&mut self) -> bool {
        let Some((game, areas)) = self.live else {
            return false;
        };
        let result = self.try_read_live(game, areas);
        let was_read = result.is_ok();
        self.settle(result);
        self.report_problem();
        was_read
    }

    fn try_read_live(&mut self, game: Game, areas: Areas) -> Result<(), Failure> {
        self.load_reader()?;
        let shot = self.screen.shot(game, areas)?;
        if is_black(&shot.image) {
            self.black_reads += 1;
            if self.black_reads >= BLACK_READS {
                return Err("the captured window is black".to_owned().into());
            }
        } else {
            self.black_reads = 0;
        }
        let (rows, hud) = self.texts(game, &areas.board, &shot)?;
        let read = Read::new(game, self.sequence, shot.at.elapsed(), rows, hud);
        self.sequence += 1;
        if !self.client.post_read(&read).unwrap_or(false) {
            self.stop_live();
        }
        Ok(())
    }

    fn texts(
        &mut self,
        game: Game,
        region: &Region,
        shot: &Shot,
    ) -> Result<(Vec<Row>, Hud<OcrText>), Failure> {
        let board = Board::new(game, region, shot.window, &shot.image)
            .ok_or_else(|| Failure::Failed("the board is outside the window".into()))?;
        let reader = self.load_reader()?;
        let mut hud = [None, None];
        for (index, part) in HudPart::ALL.into_iter().enumerate() {
            if let Some(image) = &shot.hud[index] {
                hud[index] = reader.hud(part, image)?;
            }
        }
        Ok((reader.rows(&board)?, hud))
    }

    fn load_reader(&mut self) -> Result<&mut Box<dyn Reader>, Failure> {
        let reader = match self.reader.take() {
            Some(reader) => reader,
            None => (self.open_reader)()?,
        };
        Ok(self.reader.insert(reader))
    }

    fn update_edit(&mut self, request: Option<EditRequest>) {
        let edit_id = request.as_ref().map(|request| request.edit_id.clone());
        if edit_id == self.edit_id {
            self.send_edit_report();
            return;
        }
        // The old window must be gone before another one opens.
        self.close_editor();
        self.edit_report = None;
        self.edit_id = edit_id;
        let Some(request) = request else {
            return;
        };
        let game = request.game_id;
        let (sender, events) = Events::new(std::thread::current());
        let report = match (self.open_editor)(request, sender) {
            Ok(window) => {
                self.edit = Some(Edit {
                    game,
                    window,
                    events,
                    areas: None,
                    next_test: Instant::now(),
                    has_test_failed: false,
                });
                EditReport::Open
            }
            Err(failure) => {
                if let Failure::Failed(reason) = &failure {
                    eprintln!("RaceIQ standings: could not open the editor: {reason}");
                }
                EditReport::Failed {
                    problem: failure.problem(),
                }
            }
        };
        self.report_edit(report);
    }

    fn report_edit(&mut self, report: EditReport) {
        self.edit_report = Some(report);
        self.send_edit_report();
    }

    /// A report that did not arrive is sent again with the next config.
    fn send_edit_report(&mut self) {
        let Some((report, edit_id)) = self.edit_report.as_ref().zip(self.edit_id.as_ref()) else {
            return;
        };
        if let Ok(is_wanted) = self.client.put_edit(edit_id, report) {
            self.edit_report = None;
            if !is_wanted {
                self.close_editor();
            }
        }
    }

    fn handle_edit_event(&mut self, event: EditorEvent) {
        match event {
            EditorEvent::Moved(areas) => {
                if let Some(edit) = &mut self.edit {
                    edit.areas = Some(areas);
                }
            }
            EditorEvent::Save(areas) => self.save(areas),
            EditorEvent::Cancelled => {
                self.close_editor();
                self.report_edit(EditReport::Cancelled);
            }
        }
    }

    /// Shows in the editor what would be read at the place of its box.
    fn test(&mut self) {
        let Some((game, areas)) = self
            .edit
            .as_ref()
            .and_then(|edit| Some((edit.game, edit.areas?)))
        else {
            return;
        };
        let result = self.try_test(game, areas);
        let Some(edit) = &mut self.edit else {
            return;
        };
        edit.next_test = Instant::now() + self.timing.live_test;
        let had_failed = std::mem::replace(&mut edit.has_test_failed, result.is_err());
        edit.window.reply(match result {
            Ok((rows, hud)) => Reply::TestRead { rows, hud },
            Err(failure) => {
                if !had_failed {
                    eprintln!("RaceIQ standings: the test failed: {failure:?}");
                }
                Reply::TestFailed
            }
        });
    }

    fn try_test(&mut self, game: Game, areas: Areas) -> Result<(Vec<Row>, Hud<OcrText>), Failure> {
        self.load_reader()?;
        let shot = self.screen.shot(game, areas)?;
        if is_black(&shot.image) {
            return Err("the captured window is black".to_owned().into());
        }
        self.texts(game, &areas.board, &shot)
    }

    fn save(&mut self, areas: Areas) {
        let Some(edit_id) = &self.edit_id else {
            return;
        };
        match self.client.put_edit(edit_id, &EditReport::saved(areas)) {
            Ok(is_wanted) => {
                if is_wanted {
                    self.reply(Reply::Saved);
                }
                self.close_editor();
                self.edit_report = None;
            }
            Err(error) => {
                eprintln!("RaceIQ standings: could not save the region: {error}");
                self.reply(Reply::SaveFailed);
            }
        }
    }

    fn reply(&self, reply: Reply) {
        if let Some(edit) = &self.edit {
            edit.window.reply(reply);
        }
    }

    fn settle(&mut self, result: Result<(), Failure>) {
        let problem = result.as_ref().err().map(Failure::problem);
        if problem != self.problem {
            if let Err(Failure::Failed(reason)) = result {
                eprintln!("RaceIQ standings: could not read the board: {reason}");
            }
        }
        self.problem = problem;
    }

    fn report_problem(&mut self) {
        if self.reported != Some(self.problem) && self.client.put_problem(self.problem).is_ok() {
            self.reported = Some(self.problem);
        }
    }

    fn stop_live(&mut self) {
        self.live = None;
        self.release();
    }

    fn close_editor(&mut self) {
        self.edit = None;
        if self.live.is_none() {
            self.release();
        }
    }

    /// An open editor keeps the reader for its live tests.
    fn release(&mut self) {
        if self.edit.is_none() {
            self.reader = None;
        }
        self.black_reads = 0;
    }
}
