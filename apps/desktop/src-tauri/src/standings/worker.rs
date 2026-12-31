//! The capture loop: does what the backend's config asks for, and nothing while it asks for nothing.

use super::client::{Client, Config, Problem, SnapshotRequest, TestRequest};
use super::layout::{Board, Game, Region};
use super::pixels::is_black;
use super::read::{Read, Reader};
use super::snapshot;
use image::RgbImage;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::thread::{Builder, Thread};
use std::time::{Duration, Instant};

const SNAPSHOT_LIFETIME: Duration = Duration::from_secs(5 * 60);
/// A night scene can be black for a moment; a blocked capture stays black.
const BLACK_READS: u32 = 4;

#[derive(Clone, Copy)]
pub struct Timing {
    /// From the start of one check to the next.
    pub check: Duration,
    /// Between the two reads of a check, so that one can confirm the other.
    pub second_read: Duration,
    /// Before asking for the config again after an error.
    pub retry: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            check: Duration::from_secs(5),
            second_read: Duration::from_millis(500),
            retry: Duration::from_secs(2),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Area {
    Board(Region),
    Window,
}

#[derive(Clone)]
pub struct Shot {
    /// Only the pixels of the requested area.
    pub image: Arc<RgbImage>,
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

impl From<String> for Failure {
    fn from(reason: String) -> Self {
        Self::Failed(reason)
    }
}

pub trait Screen {
    /// Finds the game window and captures one picture. No capture stays open afterwards.
    fn shot(&mut self, game: Game, area: Area) -> Result<Shot, Failure>;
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

struct Snapshot {
    request_id: String,
    shot: Shot,
    kept_since: Instant,
}

pub struct Worker<S, O> {
    client: Client,
    screen: S,
    open_reader: O,
    reader: Option<Box<dyn Reader>>,
    timing: Timing,
    live: Option<(Game, Region)>,
    sequence: u64,
    read_request: Option<u64>,
    next_read: Instant,
    next_check: Instant,
    /// Whether the next read is the second one of a check.
    is_confirming: bool,
    /// Whether another check was requested during this one.
    check_again: bool,
    black_reads: u32,
    snapshot: Option<Snapshot>,
    problem: Option<Problem>,
    /// What the backend was last told; `None` when it may not know.
    reported: Option<Option<Problem>>,
}

impl<S: Screen, O: FnMut() -> Result<Box<dyn Reader>, String>> Worker<S, O> {
    pub fn new(client: Client, screen: S, open_reader: O, timing: Timing) -> Self {
        Self {
            client,
            screen,
            open_reader,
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
            snapshot: None,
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
            if self.live.is_none() {
                std::thread::park();
            } else if let Some(wait) = self.next_read.checked_duration_since(Instant::now()).filter(|wait| !wait.is_zero()) {
                std::thread::park_timeout(wait);
            } else {
                self.continue_check();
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
        if self.snapshot.as_ref().is_some_and(|snapshot| snapshot.kept_since.elapsed() >= SNAPSHOT_LIFETIME) {
            self.snapshot = None;
        }
        let Ok(config) = config else {
            // The backend may have restarted and forgotten the problem.
            self.reported = None;
            self.stop_live();
            return;
        };
        let was_live = self.live.is_some();
        self.live = config.game_id.zip(config.region).filter(|_| config.capture);
        let is_requested = self.read_request.replace(config.read_request) != Some(config.read_request);
        if !was_live || (is_requested && !self.is_confirming) {
            self.start_check();
        } else if is_requested {
            self.check_again = true;
        }
        let has_requests = config.snapshot.is_some() || config.test.is_some();
        // A config from just before the upload still asks for the snapshot that was already sent.
        if let Some(request) = config.snapshot.filter(|snapshot| !self.holds_snapshot(&snapshot.request_id)) {
            let result = self.take_snapshot(request);
            self.settle(result);
        }
        if let Some(request) = config.test.filter(|test| self.holds_snapshot(&test.request_id)) {
            let result = self.run_test(&request);
            self.settle(result);
        }
        if self.live.is_none() {
            self.release();
            if !has_requests && self.problem == Some(Problem::WindowNotFound) {
                self.problem = None;
            }
        }
        self.report_problem();
    }

    /// Returns whether the board was read.
    fn read_live(&mut self) -> bool {
        let Some((game, region)) = self.live else {
            return false;
        };
        let result = self.try_read_live(game, region);
        let was_read = result.is_ok();
        self.settle(result);
        self.report_problem();
        was_read
    }

    fn try_read_live(&mut self, game: Game, region: Region) -> Result<(), Failure> {
        self.load_reader()?;
        let shot = self.screen.shot(game, Area::Board(region))?;
        if is_black(&shot.image) {
            self.black_reads += 1;
            if self.black_reads >= BLACK_READS {
                return Err("the captured window is black".to_owned().into());
            }
        } else {
            self.black_reads = 0;
        }
        let read = self.read(game, &region, &shot.image, &shot, self.sequence)?;
        self.sequence += 1;
        if !self.client.post_read(&read).unwrap_or(false) {
            self.stop_live();
        }
        Ok(())
    }

    fn read(
        &mut self,
        game: Game,
        region: &Region,
        image: &RgbImage,
        shot: &Shot,
        sequence: u64,
    ) -> Result<Read, Failure> {
        let board = Board::new(game, region, shot.window, image)
            .ok_or_else(|| Failure::Failed("the board is outside the window".into()))?;
        let rows = self.load_reader()?.rows(&board)?;
        Ok(Read::new(game, sequence, shot.at.elapsed(), rows))
    }

    fn load_reader(&mut self) -> Result<&mut Box<dyn Reader>, Failure> {
        let reader = match self.reader.take() {
            Some(reader) => reader,
            None => (self.open_reader)()?,
        };
        Ok(self.reader.insert(reader))
    }

    fn take_snapshot(&mut self, request: SnapshotRequest) -> Result<(), Failure> {
        self.snapshot = None;
        let shot = self.screen.shot(request.game_id, Area::Window)?;
        if is_black(&shot.image) {
            return Err("the captured window is black".to_owned().into());
        }
        let png = snapshot::encode(&shot.image)?;
        // A refused upload is the backend's to handle; the next config shows whether it still waits.
        if self.client.put_snapshot(&request.request_id, png).is_ok() {
            self.snapshot = Some(Snapshot { request_id: request.request_id, shot, kept_since: Instant::now() });
        }
        Ok(())
    }

    fn holds_snapshot(&self, request_id: &str) -> bool {
        self.snapshot.as_ref().is_some_and(|snapshot| snapshot.request_id == request_id)
    }

    fn run_test(&mut self, request: &TestRequest) -> Result<(), Failure> {
        let Some(shot) = self.snapshot.as_ref().map(|snapshot| snapshot.shot.clone()) else {
            return Ok(());
        };
        let area = request.region.pixels(shot.window).ok_or_else(|| Failure::Failed("the board is outside the window".into()))?;
        let image = image::imageops::crop_imm(&*shot.image, area.x, area.y, area.width, area.height).to_image();
        let read = self.read(request.game_id, &request.region, &image, &shot, 0)?;
        let _ = self.client.put_test(&request.test_id, &read);
        Ok(())
    }

    fn settle(&mut self, result: Result<(), Failure>) {
        let problem = match &result {
            Ok(()) => None,
            Err(Failure::WindowNotFound) => Some(Problem::WindowNotFound),
            Err(Failure::Failed(_)) => Some(Problem::CaptureFailed),
        };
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

    fn release(&mut self) {
        self.reader = None;
        self.black_reads = 0;
    }
}
