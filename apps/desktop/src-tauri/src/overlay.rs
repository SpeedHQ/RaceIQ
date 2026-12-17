//! Game instrument overlay window (Windows desktop host).
//!
//! The backend sends `raceiq-overlay` records on stdout; this module keeps one borderless,
//! transparent, always-on-top window spanning every monitor and reports results back over the
//! backend's stdin. The window hosts a single web view on the overlay canvas page, which draws
//! every placement and, in edit mode, the drag handles and edit toolbar. It loads only that page
//! from the origin of this run's validated `raceiq-ready` record and has no Tauri capabilities.

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard};
#[cfg(windows)]
use std::time::Duration;
#[cfg(windows)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const CANVAS_LABEL: &str = "overlay-canvas";
#[cfg(windows)]
const FOCUS_POLL: Duration = Duration::from_millis(250);

#[derive(Default)]
pub struct Overlay {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    running: bool,
    editing: bool,
    /// Whether the last `apply` had at least one enabled placement.
    has_widgets: bool,
    /// Lower-case executable names without `.exe`, from the last `apply`.
    game_processes: Vec<String>,
    /// Whether one of `game_processes` owns the foreground window.
    game_in_front: bool,
    /// Set by the hide hotkey; overlays stay hidden (outside edit mode) until it is pressed again.
    hidden: bool,
    /// Hide hotkey last attempted for registration, whether or not another app held it.
    #[cfg(windows)]
    hide_hotkey: Option<String>,
    /// The shortcut currently registered for `hide_hotkey`.
    #[cfg(windows)]
    hide_shortcut: Option<Shortcut>,
    /// Window that was in front when edit mode began; it gets the foreground back when editing
    /// ends, so the game is in front again and the overlays stay visible. 0 when unknown.
    #[cfg(windows)]
    return_focus: isize,
    /// Canvas URL last loaded; it changes only when the monitor arrangement does.
    url: String,
}

fn lock(app: &AppHandle) -> MutexGuard<'_, Inner> {
    app.state::<Overlay>()
        .inner()
        .inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct MonitorInfo {
    id: String,
    primary: bool,
    bounds: Rect,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverlayRecord {
    #[serde(rename = "type")]
    kind: String,
    protocol_version: u32,
    command: String,
    running: bool,
    editing: bool,
    #[serde(default)]
    game_processes: Vec<String>,
    #[serde(default)]
    hide_hotkey: Option<String>,
    layout: Layout,
}

/// The canvas page reads the full layout from the backend; the host only needs to know whether
/// anything is enabled, so an empty layout does not keep a screen-sized window on top of the game.
#[derive(Debug, Deserialize, PartialEq)]
struct Layout {
    placements: Vec<Placement>,
}

#[derive(Debug, Deserialize, PartialEq)]
struct Placement {
    enabled: bool,
}

/// Parses one stdout line. `None` for anything that is not a supported `apply` record.
pub fn parse_record(line: &str) -> Option<OverlayRecord> {
    let record: OverlayRecord = serde_json::from_str(line).ok()?;
    (record.kind == "raceiq-overlay" && record.protocol_version == 1 && record.command == "apply")
        .then_some(record)
}

/// Smallest rectangle covering every monitor: the canvas window's bounds.
fn desktop_area(monitors: &[MonitorInfo]) -> Rect {
    let left = monitors.iter().map(|m| i64::from(m.bounds.x)).min().unwrap_or(0);
    let top = monitors.iter().map(|m| i64::from(m.bounds.y)).min().unwrap_or(0);
    let right = monitors.iter().map(|m| i64::from(m.bounds.x) + i64::from(m.bounds.width)).max().unwrap_or(0);
    let bottom = monitors.iter().map(|m| i64::from(m.bounds.y) + i64::from(m.bounds.height)).max().unwrap_or(0);
    Rect {
        x: left as i32,
        y: top as i32,
        width: (right - left).clamp(1, i64::from(u32::MAX)) as u32,
        height: (bottom - top).clamp(1, i64::from(u32::MAX)) as u32,
    }
}

/// Canvas page URL. Monitor bounds travel in physical pixels relative to the window's top-left
/// corner, so the page can place each widget on its stored monitor.
fn canvas_url(origin: &Url, monitors: &[MonitorInfo], area: Rect) -> Result<Url, String> {
    let origin = crate::backend::validate_url(origin.as_str())?;
    let mut url = origin.join("overlay").map_err(|error| error.to_string())?;
    let list: Vec<Value> = monitors
        .iter()
        .map(|monitor| {
            json!({
                "id": monitor.id,
                "primary": monitor.primary,
                "x": i64::from(monitor.bounds.x) - i64::from(area.x),
                "y": i64::from(monitor.bounds.y) - i64::from(area.y),
                "width": monitor.bounds.width,
                "height": monitor.bounds.height,
            })
        })
        .collect();
    url.query_pairs_mut().append_pair("monitors", &Value::from(list).to_string());
    Ok(url)
}

fn applied_message(monitors: &[MonitorInfo]) -> Value {
    json!({
        "type": "overlay-applied",
        "monitors": monitors.iter().map(|monitor| json!({
            "id": monitor.id,
            "width": monitor.bounds.width,
            "height": monitor.bounds.height,
            "primary": monitor.primary,
        })).collect::<Vec<_>>(),
    })
}

fn list_monitors(app: &AppHandle) -> Result<Vec<MonitorInfo>, String> {
    let monitors = app.available_monitors().map_err(|error| error.to_string())?;
    let primary = app.primary_monitor().map_err(|error| error.to_string())?;
    let mut used = HashSet::new();
    let mut result = Vec::with_capacity(monitors.len());
    for monitor in &monitors {
        let position = monitor.position();
        let size = monitor.size();
        let base = monitor
            .name()
            .cloned()
            .unwrap_or_else(|| format!("display-{}-{}", position.x, position.y));
        let mut id = base.clone();
        let mut n = 2;
        while !used.insert(id.clone()) {
            id = format!("{base}#{n}");
            n += 1;
        }
        result.push(MonitorInfo {
            id,
            primary: primary
                .as_ref()
                .is_some_and(|p| p.position() == position && p.size() == size),
            bounds: Rect { x: position.x, y: position.y, width: size.width, height: size.height },
        });
    }
    if result.is_empty() {
        return Err("No monitors available".into());
    }
    if !result.iter().any(|monitor| monitor.primary) {
        result[0].primary = true;
    }
    Ok(result)
}

fn send(app: &AppHandle, message: &Value) {
    if let Err(error) = crate::backend::send(app, message) {
        eprintln!("RaceIQ overlay: could not message backend: {error}");
    }
}

/// The canvas shows while editing, or while it is not hidden by the hide hotkey, the game is the
/// foreground app and something is enabled. Alt-tabbing out of the game hides it. Hosts without
/// foreground tracking always show it.
fn is_shown(inner: &Inner) -> bool {
    inner.editing
        || (!inner.hidden && inner.has_widgets && (cfg!(not(windows)) || inner.game_in_front))
}

/// Shows or hides the canvas from the main thread. Each call reads the state when it runs, so the
/// last scheduled call always applies the latest state.
fn apply_visibility(app: &AppHandle) {
    let handle = app.clone();
    let scheduled = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window(CANVAS_LABEL) else {
            return;
        };
        let (shown, editing) = {
            let inner = lock(&handle);
            (is_shown(&inner), inner.editing)
        };
        let result = if shown { window.show() } else { window.hide() };
        let result = result
            .and_then(|()| if shown && editing { window.set_focus() } else { Ok(()) })
            .map_err(|error| error.to_string())
            .and_then(|()| hide_from_taskbar(&window));
        if let Err(error) = result {
            eprintln!("RaceIQ overlay: could not update visibility: {error}");
        }
    });
    if let Err(error) = scheduled {
        eprintln!("RaceIQ overlay: could not schedule visibility update: {error}");
    }
}

/// Lower-case executable name without `.exe`, from a full image path.
fn image_stem(path: &str) -> String {
    let name = path.rsplit(['\\', '/']).next().unwrap_or(path).to_ascii_lowercase();
    match name.strip_suffix(".exe") {
        Some(stem) => stem.to_string(),
        None => name,
    }
}

#[cfg(windows)]
extern "system" {
    fn GetForegroundWindow() -> isize;
    fn SetForegroundWindow(hwnd: isize) -> i32;
}

/// Full image path of the process that owns the foreground window; `None` when there is no
/// foreground window or the process cannot be queried.
#[cfg(windows)]
fn foreground_image() -> Option<String> {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    extern "system" {
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn QueryFullProcessImageNameW(process: isize, flags: u32, name: *mut u16, size: *mut u32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    // SAFETY: read-only queries; `pid`, `buffer` and `size` outlive the calls that write them,
    // and the process handle is closed before returning.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd == 0 {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process == 0 {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size);
        CloseHandle(process);
        (ok != 0).then(|| String::from_utf16_lossy(&buffer[..size as usize]))
    }
}

/// `None` keeps the current state (no foreground window, e.g. mid alt-tab).
#[cfg(windows)]
fn game_in_front(processes: &[String]) -> Option<bool> {
    let stem = image_stem(&foreground_image()?);
    Some(processes.contains(&stem))
}

/// Polls the foreground app so overlays hide when the driver tabs out of the game.
#[cfg(windows)]
pub fn watch_focus(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(FOCUS_POLL);
        let changed = {
            let mut inner = lock(&app);
            match inner.running.then(|| game_in_front(&inner.game_processes)).flatten() {
                Some(front) if front != inner.game_in_front => {
                    inner.game_in_front = front;
                    true
                }
                _ => false,
            }
        };
        if changed {
            apply_visibility(&app);
        }
    });
}

/// Destroys the overlay window. `destroy` skips close-requested handling on purpose.
pub fn close_all(app: &AppHandle) {
    #[cfg(windows)]
    let released = {
        let mut inner = lock(app);
        inner.running = false;
        inner.url.clear();
        inner.hidden = false;
        inner.hide_hotkey = None;
        inner.hide_shortcut.take()
    };
    #[cfg(not(windows))]
    {
        let mut inner = lock(app);
        inner.running = false;
        inner.url.clear();
        inner.hidden = false;
    }
    #[cfg(windows)]
    if let Some(shortcut) = released {
        unregister_hide_shortcut(app, shortcut);
    }
    if let Some(window) = app.get_webview_window(CANVAS_LABEL) {
        let _ = window.destroy();
    }
}

pub fn handle_record(app: &AppHandle, record: OverlayRecord) {
    if app.state::<crate::backend::Backend>().shutdown.is_started() {
        return;
    }
    match reconcile(app, &record) {
        Ok(monitors) => {
            send(app, &applied_message(&monitors));
            #[cfg(windows)]
            sync_hide_hotkey(app, &record);
        }
        Err(message) => {
            eprintln!("RaceIQ overlay: {message}");
            close_all(app);
            send(
                app,
                &json!({ "type": "overlay-error", "code": "window-error", "message": message }),
            );
        }
    }
}

fn place(window: &WebviewWindow, area: Rect) -> Result<(), String> {
    let fail = |error: tauri::Error| error.to_string();
    window.set_position(PhysicalPosition::new(area.x, area.y)).map_err(fail)?;
    window.set_size(PhysicalSize::new(area.width, area.height)).map_err(fail)
}

fn reconcile(app: &AppHandle, record: &OverlayRecord) -> Result<Vec<MonitorInfo>, String> {
    let monitors = list_monitors(app)?;
    if !record.running {
        close_all(app);
        return Ok(monitors);
    }
    let origin = crate::backend::origin(app).ok_or("Backend origin unavailable")?;
    let area = desktop_area(&monitors);
    let url = canvas_url(&origin, &monitors, area)?;
    let previous_url = {
        let mut inner = lock(app);
        inner.running = true;
        // Editing focuses the canvas; leaving it hands the foreground back to the game.
        #[cfg(windows)]
        match (inner.editing, record.editing) {
            // SAFETY: plain Win32 query without pointers.
            (false, true) => inner.return_focus = unsafe { GetForegroundWindow() },
            (true, false) => {
                let target = std::mem::take(&mut inner.return_focus);
                if target != 0 {
                    // SAFETY: a stale handle only makes the call fail; nothing is dereferenced.
                    unsafe { SetForegroundWindow(target) };
                }
            }
            _ => {}
        }
        inner.editing = record.editing;
        inner.has_widgets = record.layout.placements.iter().any(|placement| placement.enabled);
        inner.game_processes = record.game_processes.clone();
        #[cfg(windows)]
        if let Some(front) = game_in_front(&inner.game_processes) {
            inner.game_in_front = front;
        }
        std::mem::replace(&mut inner.url, url.to_string())
    };
    let window = match app.get_webview_window(CANVAS_LABEL) {
        Some(window) => {
            if previous_url != url.as_str() {
                window.navigate(url).map_err(|error| error.to_string())?;
            }
            window
        }
        None => create_window(app, url)?,
    };
    place(&window, area)?;
    // Locked overlays let every click through to the game; edit mode takes the mouse for dragging.
    window
        .set_ignore_cursor_events(!record.editing)
        .map_err(|error| error.to_string())?;
    apply_visibility(app);
    Ok(monitors)
}

/// Every WebView2 window in the process must share one browser-argument set or creation fails, so the
/// main window uses it too. The first three keep Tauri's defaults; autoplay lets the never-focused,
/// click-through overlay play brake countdown audio without a user gesture.
#[cfg(windows)]
pub const WEBVIEW2_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

fn create_window(app: &AppHandle, url: Url) -> Result<WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(app, CANVAS_LABEL, WebviewUrl::External(url))
        .title("RaceIQ overlays")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(false);
    // Transparent windows on macOS need a private API; overlays only run on Windows.
    #[cfg(windows)]
    let builder = builder
        .transparent(true)
        // WebView2 paints its default background until the page's first frame; clear it so loading
        // and navigation never cover the game.
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .additional_browser_args(WEBVIEW2_BROWSER_ARGS);
    let window = builder.build().map_err(|error| error.to_string())?;
    let events_app = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            // Alt+F4 while editing ends edit mode; the backend owns the flag and the window stays.
            api.prevent_close();
            send(&events_app, &json!({ "type": "overlay-editing", "editing": false }));
        }
    });
    // Hidden until `apply_visibility` runs at the end of `reconcile`.
    hide_from_taskbar(&window)?;
    Ok(window)
}

/// tao gives every top-level window `WS_EX_APPWINDOW`, and showing it can bring the taskbar button
/// back. Delete the tab and make the window a tool window.
pub(crate) fn hide_from_taskbar(window: &WebviewWindow) -> Result<(), String> {
    window.set_skip_taskbar(true).map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        const GWL_EXSTYLE: i32 = -20;
        const WS_EX_APPWINDOW: isize = 0x0004_0000;
        const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
        extern "system" {
            fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
            fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
        }
        let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
        // SAFETY: `hwnd` belongs to this live window; these calls only read and write its ex-style.
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (style & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW);
        }
    }
    Ok(())
}

/// Global-shortcut calls run on the main thread, like the edit hotkey's registration, and never
/// while `Inner` is locked: the press handler locks it from the plugin's own thread.
#[cfg(windows)]
fn unregister_hide_shortcut(app: &AppHandle, shortcut: Shortcut) {
    let handle = app.clone();
    let scheduled = app.run_on_main_thread(move || {
        if let Err(error) = handle.global_shortcut().unregister(shortcut) {
            eprintln!("RaceIQ overlay: could not unregister hide hotkey: {error}");
        }
    });
    if let Err(error) = scheduled {
        eprintln!("RaceIQ overlay: could not schedule hide hotkey release: {error}");
    }
}

/// Registers the hide hotkey of a running `apply` when it is new or changed, then reports the
/// outcome. Another application may hold the hotkey; overlays still run.
#[cfg(windows)]
fn sync_hide_hotkey(app: &AppHandle, record: &OverlayRecord) {
    let Some(wanted) = record.hide_hotkey.clone().filter(|_| record.running) else {
        return;
    };
    let previous = {
        let mut inner = lock(app);
        if !inner.running
            || (inner.hide_hotkey.as_deref() == Some(wanted.as_str()) && inner.hide_shortcut.is_some())
        {
            return;
        }
        inner.hide_hotkey = Some(wanted.clone());
        inner.hide_shortcut.take()
    };
    let handle = app.clone();
    let scheduled = app.run_on_main_thread(move || {
        if let Some(shortcut) = previous {
            if let Err(error) = handle.global_shortcut().unregister(shortcut) {
                eprintln!("RaceIQ overlay: could not unregister hide hotkey: {error}");
            }
        }
        let registered = match wanted.parse::<Shortcut>() {
            Ok(shortcut) => {
                // An earlier queued attempt for the same hotkey may already hold the registration.
                let result = if handle.global_shortcut().is_registered(shortcut) {
                    Ok(())
                } else {
                    handle.global_shortcut().on_shortcut(shortcut, |app, _, event| {
                        if event.state() == ShortcutState::Pressed {
                            cycle_hide_hotkey(app);
                        }
                    })
                };
                match result {
                    Ok(()) => {
                        let stale = {
                            let mut inner = lock(&handle);
                            if inner.running && inner.hide_hotkey.as_deref() == Some(wanted.as_str()) {
                                inner.hide_shortcut = Some(shortcut);
                                false
                            } else {
                                true
                            }
                        };
                        if stale {
                            let _ = handle.global_shortcut().unregister(shortcut);
                        }
                        true
                    }
                    Err(error) => {
                        eprintln!("RaceIQ overlay: could not register {wanted}: {error}");
                        false
                    }
                }
            }
            Err(error) => {
                eprintln!("RaceIQ overlay: invalid hide hotkey {wanted}: {error}");
                false
            }
        };
        send(&handle, &json!({ "type": "overlay-hide-hotkey", "hotkey": wanted, "registered": registered }));
    });
    if let Err(error) = scheduled {
        eprintln!("RaceIQ overlay: could not schedule hide hotkey registration: {error}");
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HideHotkeyStep {
    Hide,
    Edit,
    Show,
}

/// Each press moves shown → hidden → editing → shown.
fn next_hide_hotkey_step(hidden: bool, editing: bool) -> HideHotkeyStep {
    if editing {
        HideHotkeyStep::Show
    } else if hidden {
        HideHotkeyStep::Edit
    } else {
        HideHotkeyStep::Hide
    }
}

/// Hide hotkey. Hiding is host-local; editing is owned by the backend and applied from the next `apply`.
pub fn cycle_hide_hotkey(app: &AppHandle) {
    let step = {
        let mut inner = lock(app);
        if !inner.running {
            return;
        }
        let step = next_hide_hotkey_step(inner.hidden, inner.editing);
        inner.hidden = step == HideHotkeyStep::Hide;
        step
    };
    match step {
        HideHotkeyStep::Hide => apply_visibility(app),
        HideHotkeyStep::Edit => send(app, &json!({ "type": "overlay-editing", "editing": true })),
        HideHotkeyStep::Show => send(app, &json!({ "type": "overlay-editing", "editing": false })),
    }
}

/// Edit hotkey. The backend owns the editing flag; the host applies it from the next `apply`.
pub fn toggle_editing(app: &AppHandle) {
    let editing = {
        let inner = lock(app);
        if !inner.running {
            return;
        }
        inner.editing
    };
    send(app, &json!({ "type": "overlay-editing", "editing": !editing }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(id: &str, primary: bool, x: i32, y: i32, width: u32, height: u32) -> MonitorInfo {
        MonitorInfo { id: id.into(), primary, bounds: Rect { x, y, width, height } }
    }

    const APPLY: &str = r#"{"type":"raceiq-overlay","protocolVersion":1,"command":"apply","running":true,"editing":false,"layout":{"version":1,"unit":"metric","placements":[{"id":"6f0c1c1e","widget":"relative","enabled":true,"monitor":null,"x":40,"y":620,"width":420,"height":260,"opacity":0.9}]}}"#;

    #[test]
    fn parses_apply_record() {
        let record = parse_record(APPLY).expect("record");
        assert!(record.running && !record.editing);
        assert!(record.layout.placements[0].enabled);
    }

    #[test]
    fn rejects_other_lines() {
        assert!(parse_record("not json").is_none());
        assert!(parse_record(&APPLY.replace("raceiq-overlay", "raceiq-ready")).is_none());
        assert!(parse_record(&APPLY.replace("\"protocolVersion\":1", "\"protocolVersion\":2")).is_none());
        assert!(parse_record(&APPLY.replace("\"apply\"", "\"other\"")).is_none());
    }

    #[test]
    fn desktop_area_covers_every_monitor() {
        let monitors = [monitor("A", true, 0, 0, 1920, 1080), monitor("B", false, -2560, -360, 2560, 1440)];
        assert_eq!(desktop_area(&monitors), Rect { x: -2560, y: -360, width: 4480, height: 1440 });
        assert_eq!(desktop_area(&monitors[..1]), Rect { x: 0, y: 0, width: 1920, height: 1080 });
    }

    #[test]
    fn canvas_url_lists_monitors_relative_to_the_window() {
        let origin = Url::parse("http://127.0.0.1:3132").unwrap();
        let monitors = [monitor("A", true, 0, 0, 1920, 1080), monitor("B", false, -2560, -360, 2560, 1440)];
        let url = canvas_url(&origin, &monitors, desktop_area(&monitors)).unwrap();
        assert_eq!(url.path(), "/overlay");
        let (key, value) = url.query_pairs().next().unwrap();
        assert_eq!(key, "monitors");
        let list: Value = serde_json::from_str(&value).unwrap();
        assert_eq!(list[0], json!({ "id": "A", "primary": true, "x": 2560, "y": 360, "width": 1920, "height": 1080 }));
        assert_eq!(list[1], json!({ "id": "B", "primary": false, "x": 0, "y": 0, "width": 2560, "height": 1440 }));
    }

    #[test]
    fn canvas_url_rejects_foreign_origin() {
        let foreign = Url::parse("http://example.com:3132").unwrap();
        assert!(canvas_url(&foreign, &[monitor("A", true, 0, 0, 1920, 1080)], Rect { x: 0, y: 0, width: 1920, height: 1080 }).is_err());
    }

    #[test]
    fn shown_while_editing_or_with_widgets_and_game_in_front() {
        let mut inner = Inner { editing: true, ..Inner::default() };
        assert!(is_shown(&inner));
        inner.editing = false;
        assert!(!is_shown(&inner), "nothing enabled");
        inner.has_widgets = true;
        assert_eq!(is_shown(&inner), cfg!(not(windows)), "game in the background");
        inner.game_in_front = true;
        assert!(is_shown(&inner));
    }

    #[test]
    fn hidden_hides_unless_editing() {
        let mut inner = Inner { has_widgets: true, game_in_front: true, ..Inner::default() };
        assert!(is_shown(&inner));
        inner.hidden = true;
        assert!(!is_shown(&inner));
        inner.editing = true;
        assert!(is_shown(&inner), "edit mode ignores hidden");
        inner.has_widgets = false;
        inner.game_in_front = false;
        assert!(is_shown(&inner));
        inner.editing = false;
        assert!(!is_shown(&inner));
    }

    #[test]
    fn hide_hotkey_cycles_hide_edit_show() {
        assert_eq!(next_hide_hotkey_step(false, false), HideHotkeyStep::Hide);
        assert_eq!(next_hide_hotkey_step(true, false), HideHotkeyStep::Edit);
        assert_eq!(next_hide_hotkey_step(false, true), HideHotkeyStep::Show);
        assert_eq!(next_hide_hotkey_step(true, true), HideHotkeyStep::Show);
    }

    #[test]
    fn hide_hotkey_is_optional_in_records() {
        assert_eq!(parse_record(APPLY).unwrap().hide_hotkey, None);
        let with = APPLY.replace("\"editing\":false", "\"editing\":false,\"hideHotkey\":\"Alt+1\"");
        assert_eq!(parse_record(&with).unwrap().hide_hotkey.as_deref(), Some("Alt+1"));
    }

    #[test]
    fn shortcut_parser_accepts_hide_hotkey_format() {
        use tauri_plugin_global_shortcut::Shortcut;
        for hotkey in ["Alt+1", "Ctrl+Shift+H", "Ctrl+Alt+Shift+Super+F24"] {
            assert!(hotkey.parse::<Shortcut>().is_ok(), "{hotkey}");
        }
    }

    #[test]
    fn applied_message_lists_monitors() {
        let message = applied_message(&[monitor("A", true, 0, 0, 1920, 1080)]);
        assert_eq!(message["type"], "overlay-applied");
        assert_eq!(message["monitors"][0], json!({ "id": "A", "width": 1920, "height": 1080, "primary": true }));
    }

    #[test]
    fn image_stem_matches_backend_process_names() {
        assert_eq!(image_stem(r"C:\Games\F1 25\F1_25.exe"), "f1_25");
        assert_eq!(image_stem(r"D:\Steam\Le Mans Ultimate\Le Mans Ultimate.EXE"), "le mans ultimate");
        assert_eq!(image_stem("forza_steamworks_release_final"), "forza_steamworks_release_final");
    }

    #[test]
    fn game_processes_default_to_empty() {
        let line = r#"{"type":"raceiq-overlay","protocolVersion":1,"command":"apply","running":true,"editing":false,"layout":{"version":1,"unit":"metric","placements":[]}}"#;
        assert!(parse_record(line).unwrap().game_processes.is_empty());
        let line = r#"{"type":"raceiq-overlay","protocolVersion":1,"command":"apply","running":true,"editing":false,"gameProcesses":["f1_25"],"layout":{"version":1,"unit":"metric","placements":[]}}"#;
        assert_eq!(parse_record(line).unwrap().game_processes, vec!["f1_25"]);
    }
}
