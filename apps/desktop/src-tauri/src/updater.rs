//! Windows self-update for the desktop host.
//!
//! The desktop app has its own channel (`latest-desktop.json`), separate from the standalone
//! server's installer updater. The plugin is only registered when the build carries an updater
//! config (the signing public key), so unsigned local builds never check for updates.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

use crate::{backend, overlay, shutdown};

const ENDPOINT: &str =
    "https://github.com/SpeedHQ/RaceIQ/releases/latest/download/latest-desktop.json";
const TITLE: &str = "RaceIQ update";

static CHECKING: AtomicBool = AtomicBool::new(false);

/// True when the build embeds an updater config (injected by the release workflow).
pub fn configured(config: &tauri::Config) -> bool {
    config.plugins.0.contains_key("updater")
}

/// Checks for an update on a worker thread. `interactive` also reports "up to date" and errors.
pub fn check(app: &AppHandle, interactive: bool) {
    if !configured(app.config()) {
        eprintln!("RaceIQ updater: this build has no updater public key; update checks are disabled");
        return;
    }
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        tauri::async_runtime::block_on(run(&handle, interactive));
        CHECKING.store(false, Ordering::SeqCst);
    });
}

fn notify(app: &AppHandle, interactive: bool, message: String) {
    if interactive {
        app.dialog().message(message).title(TITLE).blocking_show();
    }
}

async fn run(app: &AppHandle, interactive: bool) {
    if app.state::<backend::Backend>().shutdown.is_started() {
        return;
    }
    let updater = match ENDPOINT
        .parse::<tauri::Url>()
        .map_err(|error| error.to_string())
        .and_then(|url| {
            app.updater_builder()
                .endpoints(vec![url])
                .map_err(|error| error.to_string())
        })
        .and_then(|builder| builder.build().map_err(|error| error.to_string()))
    {
        Ok(updater) => updater,
        Err(error) => {
            eprintln!("RaceIQ updater: could not start: {error}");
            notify(app, interactive, format!("Could not check for updates: {error}"));
            return;
        }
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            notify(app, interactive, "RaceIQ is up to date.".into());
            return;
        }
        Err(error) => {
            eprintln!("RaceIQ updater: check failed: {error}");
            notify(app, interactive, format!("Could not check for updates: {error}"));
            return;
        }
    };

    let install = app
        .dialog()
        .message(format!(
            "RaceIQ {} is available (you have {}).\n\nInstalling closes RaceIQ after saving any recording in progress, then reopens it.\n\nInstall now?",
            update.version, update.current_version
        ))
        .title(TITLE)
        .buttons(MessageDialogButtons::YesNo)
        .blocking_show();
    if !install {
        return;
    }

    // Download first so the app keeps recording until the installer is ready to run.
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("RaceIQ updater: download failed: {error}");
            app.dialog()
                .message(format!("Could not download the update: {error}"))
                .title(TITLE)
                .blocking_show();
            return;
        }
    };

    // Same graceful path as quitting: overlays close, then the backend drains before the
    // installer replaces the binaries. A quit already in progress owns the drain.
    let state = app.state::<backend::Backend>();
    if state.shutdown.request() != shutdown::ExitAction::StartShutdown {
        return;
    }
    overlay::close_all(app);
    if let Err(error) = backend::stop(app) {
        eprintln!("RaceIQ updater: backend shutdown failed: {error}");
        app.dialog()
            .message(format!("Recording shutdown failed: {error}\nThe update was not installed. Check RaceIQ's logs before restarting."))
            .title(TITLE)
            .blocking_show();
        state.shutdown.complete();
        app.exit(1);
        return;
    }
    // On success the plugin launches the installer and exits the process; the NSIS installer
    // relaunches RaceIQ.
    if let Err(error) = update.install(bytes) {
        eprintln!("RaceIQ updater: install failed: {error}");
        app.dialog()
            .message(format!("The update could not be installed: {error}\nRaceIQ will close; start it again to continue."))
            .title(TITLE)
            .blocking_show();
        state.shutdown.complete();
        app.exit(1);
    }
}
