//! Reloads hidden windows whose page failed to load.
//!
//! A reload that hits a restarting server leaves an error page that never retries, which silences
//! the radio window and blanks overlays until the app restarts.

use tauri::{AppHandle, Manager};

pub const CHECK_EVERY_POLLS: u32 = 10;

const RELOAD_FAILED_PAGE: &str =
    "if(document.readyState==='complete'&&!document.getElementById('root'))location.reload()";

pub fn reload_failed_pages(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label != "main" {
            let _ = window.eval(RELOAD_FAILED_PAGE);
        }
    }
}
