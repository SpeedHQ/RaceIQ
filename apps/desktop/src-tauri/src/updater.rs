use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::{backend, shutdown};

#[derive(Default)]
pub struct UpdateState {
    installing: AtomicBool,
    tray_check_pending: AtomicBool,
}

/// Tray "Check for updates…": the backend checks GitHub and answers with `check_finished`.
pub fn check_from_tray(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
    let state = app.state::<UpdateState>();
    state.tray_check_pending.store(true, Ordering::SeqCst);
    if let Err(error) = backend::send(app, &json!({ "type": "raceiq-update-check" })) {
        state.tray_check_pending.store(false, Ordering::SeqCst);
        show(
            app,
            MessageDialogKind::Error,
            &format!("RaceIQ could not check for updates: {error}"),
        );
    }
}

pub fn check_finished(app: &AppHandle, update_available: bool, error: Option<String>) {
    if !app
        .state::<UpdateState>()
        .tray_check_pending
        .swap(false, Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    // Dialogs block, and this runs on the thread reading the backend's stdout.
    std::thread::spawn(move || {
        if let Some(error) = error {
            show(&app, MessageDialogKind::Error, &error);
        } else if update_available {
            if let Err(error) = open_dashboard_update_dialog(&app) {
                show(&app, MessageDialogKind::Error, &error);
            }
        } else {
            show(
                &app,
                MessageDialogKind::Info,
                &format!(
                    "RaceIQ {} is the latest version.",
                    app.package_info().version
                ),
            );
        }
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
    if let Err(error) = backend::stop(app) {
        show(
            app,
            MessageDialogKind::Error,
            &format!("Recording shutdown failed: {error}\nCheck RaceIQ's logs before restarting."),
        );
    }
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
