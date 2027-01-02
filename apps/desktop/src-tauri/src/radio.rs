//! Race-engineer radio: plays the backend's PCM stream on the default output device.
//!
//! The backend decides, renders and paces every sound. This side only connects, keeps a short
//! jitter buffer and writes to the speaker, so audio does not depend on any window.

mod client;
mod output;
mod render;
#[cfg(test)]
mod tests;

use crate::backend::Addresses;
use render::Shared;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{Builder, JoinHandle};
use tauri::Url;

static PLAYER: Mutex<Option<Player>> = Mutex::new(None);

struct Player {
    url: Url,
    shared: Arc<Shared>,
    events: Sender<output::Event>,
    connection: JoinHandle<()>,
}

impl Player {
    fn start<O: output::Output>(
        addresses: &Addresses,
        timing: output::Timing,
        create_output: impl FnOnce() -> O + Send + 'static,
    ) -> std::io::Result<Self> {
        let url = client::main_url(addresses);
        let shared = Arc::new(Shared::default());
        let (events, received) = channel();

        let connection = Builder::new().name("radio-socket".into()).spawn({
            let (url, shared, events) = (url.clone(), shared.clone(), events.clone());
            move || client::run(&url, &shared, &events)
        })?;
        let player = Self { url, shared, events, connection };
        // The output is created on the thread that owns it: audio streams are not Send everywhere.
        Builder::new().name("radio-output".into()).spawn({
            let (shared, events) = (player.shared.clone(), player.events.clone());
            move || output::run(create_output(), shared, events, &received, timing)
        })?;
        Ok(player)
    }

    fn serves(&self, addresses: &Addresses) -> bool {
        self.url == client::main_url(addresses) && !self.connection.is_finished()
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        self.shared.request_stop();
        self.connection.thread().unpark();
        let _ = self.events.send(output::Event::Stop);
    }
}

/// Starts the radio player, or restarts it when the backend origin changed or the player gave up.
pub fn ensure(addresses: &Addresses) {
    let mut player = PLAYER.lock().unwrap_or_else(PoisonError::into_inner);
    if player.as_ref().is_some_and(|player| player.serves(addresses)) {
        return;
    }
    *player = None;
    match Player::start(addresses, output::Timing::default(), output::DeviceOutput::new) {
        Ok(started) => *player = Some(started),
        Err(error) => eprintln!("RaceIQ radio: could not start the audio player: {error}"),
    }
}

pub fn close() {
    PLAYER.lock().unwrap_or_else(PoisonError::into_inner).take();
}
