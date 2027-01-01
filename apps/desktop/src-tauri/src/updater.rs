use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_window_state::AppHandleExt;

use crate::{backend, overlay, shutdown, standings};

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(10);
const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);
const WINDOW_STATE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct UpdateState {
    installing: AtomicBool,
}

/// Checks `latest.json` shortly after the backend is ready, then every four hours.
pub fn start_background_checks(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK_DELAY);
        loop {
            if !app.state::<UpdateState>().installing.load(Ordering::SeqCst) {
                let _ = check(&app);
            }
            std::thread::sleep(CHECK_INTERVAL);
        }
    });
}

/// The dashboard's "Check now" reached the backend, which asks the host to check.
pub fn check_requested(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = check(&app);
    });
}

/// Runs the Tauri updater check and reports the result to the backend, which drives the dashboard badge.
fn check(app: &AppHandle) -> Result<Option<String>, String> {
    let result = tauri::async_runtime::block_on(async {
        app.updater()
            .map_err(|error| error.to_string())?
            .check()
            .await
            .map_err(|error| error.to_string())
    });
    let status = match &result {
        Ok(Some(update)) => json!({
            "type": "raceiq-update-status",
            "version": update.version,
            "notes": update.raw_json.get("notes"),
            "date": update.raw_json.get("pub_date"),
        }),
        Ok(None) => json!({ "type": "raceiq-update-status", "version": null }),
        Err(error) => {
            eprintln!("Update check failed: {error}");
            json!({ "type": "raceiq-update-status", "error": "RaceIQ could not check for updates." })
        }
    };
    let _ = backend::send(app, &status);
    result.map(|update| update.map(|update| update.version))
}

/// Tray "Check for updates…".
pub fn check_from_tray(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
    let app = app.clone();
    // Dialogs block, and the tray handler runs on the main thread.
    std::thread::spawn(move || match check(&app) {
        Err(error) => show(
            &app,
            MessageDialogKind::Error,
            &format!("RaceIQ could not check for updates: {error}"),
        ),
        Ok(Some(_)) => {
            if let Err(error) = open_dashboard_update_dialog(&app) {
                show(&app, MessageDialogKind::Error, &error);
            }
        }
        Ok(None) => show(
            &app,
            MessageDialogKind::Info,
            &format!(
                "RaceIQ {} is the latest version.",
                app.package_info().version
            ),
        ),
    });
}

// The dashboard opens its update dialog when a page loads with an `update` query parameter.
fn open_dashboard_update_dialog(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("RaceIQ's window is unavailable")?;
    let mut url = window.url().map_err(|error| error.to_string())?;
    url.query_pairs_mut().append_pair("update", "1");
    window.navigate(url).map_err(|error| error.to_string())
}

/// The dashboard's Install button reached the backend, which asks the host to install `version`.
pub fn install_requested(app: &AppHandle, protocol_version: u32, version: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<UpdateState>();
        let result = if protocol_version != 1 {
            Err("Incompatible desktop update protocol".to_string())
        } else if state.installing.swap(true, Ordering::SeqCst) {
            Err("An update is already being installed".to_string())
        } else {
            let result = tauri::async_runtime::block_on(install(&app, &version));
            state.installing.store(false, Ordering::SeqCst);
            result
        };
        if let Err(message) = result {
            eprintln!("Update failed: {message}");
            let _ = backend::send(
                &app,
                &json!({ "type": "raceiq-update-progress", "stage": "error", "message": message }),
            );
        }
    });
}

/// Returns only errors the dashboard can still show; once the backend stops, it never returns.
async fn install(app: &AppHandle, version: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if let Some(reason) = install_location_problem() {
        return Err(reason.into());
    }
    let update = app
        .updater()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())?
        .ok_or("The desktop update is not published yet. Try again later.")?;
    // The dashboard offers the GitHub release; latest.json can lag behind it while a release uploads.
    if update.version != version {
        return Err(format!(
            "The desktop update for RaceIQ {version} is not published yet. Try again later."
        ));
    }
    let mut downloaded = 0u64;
    let mut reported = 0u64;
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                let Some(total) = total.filter(|total| *total > 0) else {
                    return;
                };
                let percent = (downloaded * 100 / total).min(100);
                if percent >= reported + 5 || percent == 100 {
                    reported = percent;
                    let _ = backend::send(
                        app,
                        &json!({ "type": "raceiq-update-progress", "stage": "downloading", "percent": percent }),
                    );
                }
            },
            || {},
        )
        .await
        .map_err(|error| error.to_string())?;
    backend::send(
        app,
        &json!({ "type": "raceiq-update-progress", "stage": "installing" }),
    )?;
    if app.state::<backend::Backend>().shutdown.request() != shutdown::ExitAction::StartShutdown {
        // A quit is already stopping the backend; let it finish instead of racing it.
        return Ok(());
    }
    overlay::close_all(app);
    standings::close();
    if let Err(error) = backend::stop(app) {
        show(
            app,
            MessageDialogKind::Error,
            &format!("Recording shutdown failed: {error}\nCheck RaceIQ's logs before restarting."),
        );
    }
    // The Windows installer ends this process without the exit event that saves the window state.
    save_window_state(app);
    // On Windows a successful install hands over to the NSIS installer, which exits and relaunches RaceIQ.
    if let Err(error) = update.install(bytes) {
        show(
            app,
            MessageDialogKind::Error,
            &format!("RaceIQ could not install the update: {error}\nRaceIQ will restart on the current version."),
        );
    }
    app.state::<backend::Backend>().shutdown.complete();
    app.restart();
}

/// The plugin holds a lock while it asks the main thread for the window's state, and its main-thread
/// event handlers take the same lock, so a save from another thread can block both forever.
fn save_window_state(app: &AppHandle) {
    let (done, saved) = sync_channel(1);
    let handle = app.clone();
    let scheduled = app.run_on_main_thread(move || {
        let _ = handle.save_window_state(crate::REMEMBERED_WINDOW_STATE);
        let _ = done.send(());
    });
    if scheduled.is_err() || saved.recv_timeout(WINDOW_STATE_TIMEOUT).is_err() {
        eprintln!("RaceIQ could not save the window state before the update");
    }
}

// Gatekeeper runs quarantined apps from a read-only translocated copy, so in-place replacement fails.
#[cfg(target_os = "macos")]
fn install_location_problem() -> Option<&'static str> {
    let executable = std::env::current_exe().ok()?;
    executable
        .to_string_lossy()
        .contains("/AppTranslocation/")
        .then_some(
            "Move RaceIQ to your Applications folder, open it from there, then update again.",
        )
}

fn show(app: &AppHandle, kind: MessageDialogKind, message: &str) {
    app.dialog()
        .message(message)
        .title("RaceIQ update")
        .kind(kind)
        .blocking_show();
}
