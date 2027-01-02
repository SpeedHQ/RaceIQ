//! Reads the in-game standings board from the screen and sends its text to the backend.
//!
//! The backend decides when to read and what to believe. Pictures never leave this process.
//! Everything that depends on the operating system is in `platform`. See docs/adr/0038 and 0039.

mod board_box;
mod canvas;
mod client;
mod colors;
mod edit_window;
mod editor;
mod layout;
mod pixels;
mod platform;
mod read;
mod recognize;
#[cfg(test)]
mod tests;
mod worker;

use client::Client;
use platform::Platform;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{Builder, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Url};

static STANDINGS: Mutex<Option<Standings>> = Mutex::new(None);

struct Standings {
    url: Url,
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

impl Standings {
    fn start(app: &AppHandle, url: &Url) -> std::io::Result<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let thread = Builder::new().name("standings".into()).spawn({
            let (app, client, stop) = (app.clone(), Client::new(url), stop.clone());
            move || run(&app, client, &stop)
        })?;
        Ok(Self {
            url: url.clone(),
            stop,
            thread,
        })
    }
}

impl Drop for Standings {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.thread.thread().unpark();
    }
}

fn run(app: &AppHandle, client: Client, stop: &AtomicBool) {
    match platform::start() {
        Some(platform) => work(app, client, platform, stop),
        None => report_unsupported(&client, stop, Duration::from_secs(2)),
    }
}

fn work<P: Platform>(app: &AppHandle, client: Client, platform: P, stop: &AtomicBool) {
    let directory = model_directory(app);
    let open_reader = || {
        let recognizer = recognize::Recognizer::open(directory.as_deref().map_err(Clone::clone)?)?;
        Ok(Box::new(recognizer) as Box<dyn read::Reader>)
    };
    let open_editor = |request, events| edit_window::open(request, events, P::open_window);
    worker::Worker::new(
        client,
        platform,
        open_reader,
        open_editor,
        worker::Timing::default(),
    )
    .run(stop);
}

fn model_directory(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let bundled = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("standings");
    // Tauri dev runs without bundled resources. Packaged apps use resources only.
    if cfg!(debug_assertions) && !bundled.join(recognize::NUMBER_MODEL).exists() {
        return Ok(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../standings-models"));
    }
    Ok(bundled)
}

fn report_unsupported(client: &Client, stop: &AtomicBool, retry: Duration) {
    while !stop.load(Ordering::SeqCst)
        && client
            .put_problem(Some(client::Problem::Unsupported))
            .is_err()
    {
        std::thread::park_timeout(retry);
    }
}

/// Starts reading, or restarts it when the backend origin changed or the reader stopped.
pub fn ensure(app: &AppHandle, backend_url: &Url) {
    let mut standings = STANDINGS.lock().unwrap_or_else(PoisonError::into_inner);
    if standings
        .as_ref()
        .is_some_and(|running| running.url == *backend_url && !running.thread.is_finished())
    {
        return;
    }
    *standings = None;
    match Standings::start(app, backend_url) {
        Ok(started) => *standings = Some(started),
        Err(error) => eprintln!("RaceIQ standings: could not start: {error}"),
    }
}

pub fn close() {
    STANDINGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
}
