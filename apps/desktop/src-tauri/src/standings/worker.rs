//! The capture loop: does what the backend's config asks for, and nothing while it asks for nothing.

use super::client::{Client, Problem, SnapshotRequest, TestRequest};
use super::layout::{Board, Game, Region};
use super::pixels::is_black;
use super::read::{Read, Reader};
use super::snapshot;
use image::RgbImage;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const SNAPSHOT_LIFETIME: Duration = Duration::from_secs(5 * 60);
/// A night scene can be black for a moment; a blocked capture stays black.
const BLACK_READS: u32 = 10;

#[derive(Clone, Copy)]
pub struct Timing {
    pub poll: Duration,
    pub read: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self { poll: Duration::from_secs(2), read: Duration::from_millis(500) }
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
    /// When this picture was last known to be on screen.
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
    /// Finds the game window and keeps a capture session open for the next shot.
    fn shot(&mut self, game: Game, area: Area) -> Result<Shot, Failure>;
    fn release(&mut self);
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
    names_are_due: bool,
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
            names_are_due: true,
            black_reads: 0,
            snapshot: None,
            problem: None,
            reported: None,
        }
    }

    pub fn run(&mut self, stop: &AtomicBool) {
        let mut next_poll = Instant::now();
        let mut next_read = next_poll;
        while !stop.load(Ordering::SeqCst) {
            let now = Instant::now();
            if now >= next_poll {
                next_poll = now + self.timing.poll;
                self.poll();
            }
            if self.live.is_some() && now >= next_read {
                // After a failure, wait for the next poll instead of searching twice a second.
                next_read = if self.read_live() { now + self.timing.read } else { next_poll };
            }
            let next = if self.live.is_some() { next_poll.min(next_read) } else { next_poll };
            std::thread::park_timeout(next.saturating_duration_since(Instant::now()));
        }
        self.release();
    }

    fn poll(&mut self) {
        if self.snapshot.as_ref().is_some_and(|snapshot| snapshot.kept_since.elapsed() >= SNAPSHOT_LIFETIME) {
            self.snapshot = None;
        }
        let config = match self.client.config() {
            Ok(config) => config,
            Err(_) => {
                // The backend may have restarted and forgotten the problem.
                self.reported = None;
                self.stop_live();
                return;
            }
        };
        self.live = config.game_id.zip(config.region).filter(|_| config.capture);
        let has_requests = config.snapshot.is_some() || config.test.is_some();
        if let Some(request) = config.snapshot {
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
        if !was_read {
            self.screen.release();
        }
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
        let with_names = self.names_are_due;
        self.names_are_due = !with_names;
        let sequence = self.sequence;
        let read = self.read(game, &region, &shot.image, &shot, with_names, sequence)?;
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
        with_names: bool,
        sequence: u64,
    ) -> Result<Read, Failure> {
        let board = Board::new(game, region, shot.window, image)
            .ok_or_else(|| Failure::Failed("the board is outside the window".into()))?;
        let rows = self.load_reader()?.rows(&board, with_names)?;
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
        // A refused upload is the backend's to handle; the next poll shows whether it still waits.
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
        let read = self.read(request.game_id, &request.region, &image, &shot, true, 0)?;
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
        self.screen.release();
        self.reader = None;
        self.black_reads = 0;
    }
}
