//! Hidden race-engineer radio window.
//!
//! Audio plays in a never-shown webview that loads the backend's `/radio` page, so it keeps
//! working whichever page the main window shows and after the main window closes to the tray.

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const RADIO_LABEL: &str = "radio";

fn radio_url(backend_url: &Url) -> Url {
    let mut url = backend_url.clone();
    url.set_path("/radio");
    url.set_query(None);
    url.set_fragment(None);
    url
}

fn create_window(app: &AppHandle, url: Url) -> Result<WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(app, RADIO_LABEL, WebviewUrl::External(url))
        .title("RaceIQ radio")
        .decorations(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false);
    #[cfg(windows)]
    let builder = builder.additional_browser_args(crate::overlay::WEBVIEW2_BROWSER_ARGS);
    let window = builder.build().map_err(|error| error.to_string())?;
    crate::overlay::hide_from_taskbar(&window)?;
    Ok(window)
}

/// Creates the hidden radio window, or renavigates it when the backend origin changed.
pub fn ensure(app: &AppHandle, backend_url: &Url) {
    let url = radio_url(backend_url);
    let result = match app.get_webview_window(RADIO_LABEL) {
        Some(window) if window.url().map(|current| current == url).unwrap_or(false) => Ok(()),
        Some(window) => window.navigate(url).map_err(|error| error.to_string()),
        None => create_window(app, url).map(|_| ()),
    };
    if let Err(error) = result {
        eprintln!("RaceIQ radio: could not start radio window: {error}");
    }
}

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(RADIO_LABEL) {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radio_url_keeps_origin_and_replaces_path() {
        let base = Url::parse("http://127.0.0.1:3117/live?x=1#h").unwrap();
        assert_eq!(radio_url(&base).as_str(), "http://127.0.0.1:3117/radio");
    }
}
