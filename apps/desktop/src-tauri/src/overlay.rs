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
#[cfg(windows)]
const CURSOR_POLL: Duration = Duration::from_millis(30);

/// Widgets that take clicks while the overlay is locked. Mirrors `INTERACTIVE_OVERLAY_WIDGETS` in
/// packages/overlays/contracts/layout.ts.
const INTERACTIVE_WIDGETS: &[&str] = &["menu", "experiment"];

#[derive(Default)]
pub struct Overlay {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    running: bool,
    editing: bool,
    /// The central menu is open: the whole canvas takes mouse and keyboard input.
    menu_open: bool,
    /// Whether the last `apply` had at least one enabled placement.
    has_widgets: bool,
    /// Screen-coordinate bounds of enabled interactive widgets from the last `apply`.
    #[cfg(windows)]
    interactive_rects: Vec<Rect>,
    /// Whether the canvas currently ignores cursor events (clicks fall through to the window below).
    #[cfg(windows)]
    click_through: bool,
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
    /// Top-level game window last seen in front; a click on an interactive widget returns the
    /// foreground to it. 0 when unknown.
    #[cfg(windows)]
    game_window: isize,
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
    menu_open: bool,
    /// The experiment widget has buttons: the release flag is on and a run is open.
    #[serde(default)]
    experiment_actions: bool,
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
    widget: String,
    enabled: bool,
    #[serde(default)]
    monitor: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// Screen-coordinate rectangles of enabled interactive placements. Placement coordinates are
/// physical pixels relative to the origin of their monitor (primary when `null` or unknown).
#[cfg_attr(not(windows), allow(dead_code))]
fn interactive_rects(placements: &[Placement], monitors: &[MonitorInfo], experiment_actions: bool) -> Vec<Rect> {
    let primary = monitors.iter().find(|monitor| monitor.primary).or_else(|| monitors.first());
    placements
        .iter()
        .filter(|placement| {
            placement.enabled
                && INTERACTIVE_WIDGETS.contains(&placement.widget.as_str())
                && (experiment_actions || placement.widget != "experiment")
        })
        .filter_map(|placement| {
            let monitor = placement
                .monitor
                .as_deref()
                .and_then(|id| monitors.iter().find(|monitor| monitor.id == id))
                .or(primary)?;
            Some(Rect {
                x: monitor.bounds.x.saturating_add(placement.x),
                y: monitor.bounds.y.saturating_add(placement.y),
                width: placement.width,
                height: placement.height,
            })
        })
        .collect()
}

#[cfg_attr(not(windows), allow(dead_code))]
fn rect_contains(rect: &Rect, x: i32, y: i32) -> bool {
    let (dx, dy) = (i64::from(x) - i64::from(rect.x), i64::from(y) - i64::from(rect.y));
    dx >= 0 && dy >= 0 && dx < i64::from(rect.width) && dy < i64::from(rect.height)
}

/// Whether clicks at the cursor fall through the locked canvas.
#[cfg_attr(not(windows), allow(dead_code))]
fn click_through_at(rects: &[Rect], x: i32, y: i32) -> bool {
    !rects.iter().any(|rect| rect_contains(rect, x, y))
}

/// The menu takes the whole canvas only outside edit mode, which owns input itself.
fn menu_active(editing: bool, menu_open: bool) -> bool {
    menu_open && !editing
}

/// Locked with no menu: clicks fall through and the canvas never activates.
fn canvas_passive(editing: bool, menu_open: bool) -> bool {
    !editing && !menu_open
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MenuTransition {
    Unchanged,
    Opened,
    Closed,
}

fn menu_transition(was_active: bool, is_active: bool) -> MenuTransition {
    match (was_active, is_active) {
        (false, true) => MenuTransition::Opened,
        (true, false) => MenuTransition::Closed,
        _ => MenuTransition::Unchanged,
    }
}

pub enum HostRecord {
    Overlay(OverlayRecord),
    TalkKey(crate::talk_key::TalkKeyRecord),
}

/// Parses one stdout line. `None` for anything that is not a supported record.
pub fn parse_record(line: &str) -> Option<HostRecord> {
    parse_apply(line)
        .map(HostRecord::Overlay)
        .or_else(|| crate::talk_key::parse_record(line).map(HostRecord::TalkKey))
}

fn parse_apply(line: &str) -> Option<OverlayRecord> {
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
    // An open menu holds the foreground itself, so the game is never "in front" then.
    if menu_active(inner.editing, inner.menu_open) && inner.running {
        return !inner.hidden && inner.has_widgets;
    }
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
        let (shown, focus) = {
            let inner = lock(&handle);
            (is_shown(&inner), inner.editing || menu_active(inner.editing, inner.menu_open))
        };
        let result = if shown { window.show() } else { window.hide() };
        let result = result
            .and_then(|()| if shown && focus { window.set_focus() } else { Ok(()) })
            .map_err(|error| error.to_string())
            .and_then(|()| hide_from_taskbar(&window));
        #[cfg(windows)]
        let result = result.and_then(|()| if shown { raise_to_top(&window) } else { Ok(()) });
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

/// `None` keeps the current state (no foreground window, e.g. mid alt-tab). Clicking an
/// interactive widget can hand the canvas the foreground despite `WS_EX_NOACTIVATE` (WebView2
/// activates its host); that must not read as the driver leaving the game.
#[cfg(windows)]
fn game_in_front(processes: &[String], canvas: Option<isize>) -> Option<bool> {
    if canvas.is_some_and(|canvas| foreground_root() == canvas) {
        return None;
    }
    let stem = image_stem(&foreground_image()?);
    Some(processes.contains(&stem))
}

/// Top-level window that owns the foreground window; 0 when there is none.
#[cfg(windows)]
fn foreground_root() -> isize {
    const GA_ROOT: u32 = 2;
    extern "system" {
        fn GetAncestor(hwnd: isize, flags: u32) -> isize;
    }
    // SAFETY: plain Win32 queries without pointers; a 0 handle just yields 0.
    unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) }
}

#[cfg(windows)]
fn left_button_down() -> bool {
    const VK_LBUTTON: i32 = 0x01;
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    // SAFETY: plain Win32 query without pointers.
    unsafe { GetAsyncKeyState(VK_LBUTTON) < 0 }
}

#[cfg(windows)]
fn canvas_hwnd(window: &WebviewWindow) -> Result<isize, String> {
    Ok(window.hwnd().map_err(|error| error.to_string())?.0 as isize)
}

#[cfg(windows)]
fn live_canvas_hwnd(app: &AppHandle) -> Option<isize> {
    app.get_webview_window(CANVAS_LABEL).and_then(|window| canvas_hwnd(&window).ok())
}

/// After a click on an interactive widget activated the canvas, gives the foreground (and the
/// keyboard) back to the game once the button is released, so the click itself still lands.
#[cfg(windows)]
fn return_focus_to_game(app: &AppHandle) {
    let game = {
        let inner = lock(app);
        if !inner.running
            || inner.editing
            || menu_active(inner.editing, inner.menu_open)
            || inner.game_window == 0
        {
            return;
        }
        inner.game_window
    };
    let Some(canvas) = live_canvas_hwnd(app) else { return };
    if foreground_root() == canvas && !left_button_down() {
        // SAFETY: a stale handle only makes the call fail; nothing is dereferenced.
        unsafe { SetForegroundWindow(game) };
    }
}

/// Puts the canvas at the top of the topmost band without activating it.
#[cfg(windows)]
fn raise_to_top(window: &WebviewWindow) -> Result<(), String> {
    const HWND_TOPMOST: isize = -1;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOACTIVATE: u32 = 0x0010;
    extern "system" {
        fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }
    let hwnd = canvas_hwnd(window)?;
    // SAFETY: `hwnd` belongs to this live window; the call only changes its z-order.
    let ok = unsafe { SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE) };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

/// Whether the foreground window sits above the canvas. Fullscreen games often make their own
/// window topmost when a session loads, which buries an overlay that is already showing.
#[cfg(windows)]
fn covered_by_foreground(window: &WebviewWindow) -> bool {
    const GW_HWNDPREV: u32 = 3;
    extern "system" {
        fn GetWindow(hwnd: isize, command: u32) -> isize;
    }
    let Ok(canvas) = canvas_hwnd(window) else {
        return false;
    };
    // SAFETY: read-only z-order queries; stale handles only end the walk.
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground == 0 || foreground == canvas {
            return false;
        }
        let mut above = GetWindow(canvas, GW_HWNDPREV);
        while above != 0 {
            if above == foreground {
                return true;
            }
            above = GetWindow(above, GW_HWNDPREV);
        }
    }
    false
}

/// Polls the foreground app so overlays hide when the driver tabs out of the game, and lifts the
/// canvas back above the game when the game raises its own window over it.
#[cfg(windows)]
pub fn watch_focus(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(FOCUS_POLL);
        let canvas = live_canvas_hwnd(&app);
        let (changed, shown) = {
            let mut inner = lock(&app);
            let front = inner.running.then(|| game_in_front(&inner.game_processes, canvas)).flatten();
            if front == Some(true) {
                inner.game_window = foreground_root();
            }
            let changed = match front {
                Some(front) if front != inner.game_in_front => {
                    inner.game_in_front = front;
                    true
                }
                _ => false,
            };
            (changed, inner.running && is_shown(&inner))
        };
        let buried = || {
            app.get_webview_window(CANVAS_LABEL)
                .is_some_and(|window| covered_by_foreground(&window))
        };
        if changed || (shown && buried()) {
            apply_visibility(&app);
        }
    });
}

#[cfg(windows)]
fn cursor_position() -> Option<(i32, i32)> {
    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }
    extern "system" {
        fn GetCursorPos(point: *mut Point) -> i32;
    }
    let mut point = Point { x: 0, y: 0 };
    // SAFETY: `point` is a valid out-pointer for the duration of the call.
    (unsafe { GetCursorPos(&mut point) } != 0).then_some((point.x, point.y))
}

/// While locked, makes the canvas take mouse input only under the cursor-hit interactive widgets,
/// so every other click still reaches the game. Idle (no work beyond a lock) without such widgets.
#[cfg(windows)]
pub fn watch_cursor(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(CURSOR_POLL);
        return_focus_to_game(&app);
        let wanted = {
            let inner = lock(&app);
            if !inner.running || inner.editing || menu_active(inner.editing, inner.menu_open) {
                continue;
            }
            let active = is_shown(&inner) && !inner.interactive_rects.is_empty();
            if !active && inner.click_through {
                continue;
            }
            let click_through = if active {
                let Some((x, y)) = cursor_position() else { continue };
                click_through_at(&inner.interactive_rects, x, y)
            } else {
                true
            };
            (click_through != inner.click_through).then_some(click_through)
        };
        let Some(click_through) = wanted else { continue };
        let Some(window) = app.get_webview_window(CANVAS_LABEL) else { continue };
        match window.set_ignore_cursor_events(click_through) {
            Ok(()) => {
                let mut inner = lock(&app);
                if !inner.editing {
                    inner.click_through = click_through;
                }
            }
            Err(error) => eprintln!("RaceIQ overlay: could not update click-through: {error}"),
        }
    });
}

/// Locked: clicks must never activate the canvas, so the game keeps the foreground. Editing needs
/// activation for `set_focus`.
#[cfg(windows)]
fn set_no_activate(window: &WebviewWindow, no_activate: bool) -> Result<(), String> {
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_NOACTIVATE: isize = 0x0800_0000;
    extern "system" {
        fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
    }
    let hwnd = canvas_hwnd(window)?;
    // SAFETY: `hwnd` belongs to this live window; these calls only read and write its ex-style.
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let wanted = if no_activate { style | WS_EX_NOACTIVATE } else { style & !WS_EX_NOACTIVATE };
        if wanted != style {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, wanted);
        }
    }
    Ok(())
}

/// Ends everything the host holds for the backend: the overlay window and the talk key.
pub fn close_all(app: &AppHandle) {
    crate::talk_key::close(app);
    close_canvas(app);
}

/// Destroys the overlay window. `destroy` skips close-requested handling on purpose.
fn close_canvas(app: &AppHandle) {
    #[cfg(windows)]
    let released = {
        let mut inner = lock(app);
        inner.running = false;
        inner.url.clear();
        inner.hidden = false;
        inner.interactive_rects.clear();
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

pub fn handle_record(app: &AppHandle, record: HostRecord) {
    match record {
        HostRecord::Overlay(record) => apply_record(app, record),
        HostRecord::TalkKey(record) => crate::talk_key::handle_record(app, record),
    }
}

fn apply_record(app: &AppHandle, record: OverlayRecord) {
    if app.state::<crate::backend::Backend>().shutdown.is_started() {
        if record.running {
            send(
                app,
                &json!({ "type": "overlay-error", "code": "window-error", "message": "RaceIQ is shutting down" }),
            );
        }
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
            close_canvas(app);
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
        close_canvas(app);
        return Ok(monitors);
    }
    let origin = crate::backend::origin(app).ok_or("Backend origin unavailable")?;
    let area = desktop_area(&monitors);
    let url = canvas_url(&origin, &monitors, area)?;
    #[cfg(windows)]
    let canvas = live_canvas_hwnd(app);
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
        let menu_change =
            menu_transition(menu_active(inner.editing, inner.menu_open), menu_active(record.editing, record.menu_open));
        #[cfg(windows)]
        if menu_change == MenuTransition::Closed && inner.game_window != 0 {
            // SAFETY: a stale handle only makes the call fail; nothing is dereferenced.
            unsafe { SetForegroundWindow(inner.game_window) };
        }
        inner.editing = record.editing;
        inner.menu_open = record.menu_open;
        inner.has_widgets = record.layout.placements.iter().any(|placement| placement.enabled);
        #[cfg(windows)]
        {
            inner.interactive_rects = interactive_rects(&record.layout.placements, &monitors, record.experiment_actions);
            inner.click_through = canvas_passive(record.editing, record.menu_open);
        }
        inner.game_processes = record.game_processes.clone();
        #[cfg(windows)]
        if let Some(front) = game_in_front(&inner.game_processes, canvas) {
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
    #[cfg(windows)]
    set_no_activate(&window, canvas_passive(record.editing, record.menu_open))?;
    // Locked overlays let every click through to the game, except over interactive widgets (see
    // `watch_cursor`); edit mode and the open menu take the whole canvas.
    window
        .set_ignore_cursor_events(canvas_passive(record.editing, record.menu_open))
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
    if !record.running {
        return;
    }
    let Some(wanted) = record.hide_hotkey.clone() else {
        let released = {
            let mut inner = lock(app);
            inner.hide_hotkey = None;
            inner.hide_shortcut.take()
        };
        if let Some(shortcut) = released {
            unregister_hide_shortcut(app, shortcut);
        }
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
        let record = parse_apply(APPLY).expect("record");
        assert!(record.running && !record.editing);
        assert!(record.layout.placements[0].enabled);
    }

    fn placement(widget: &str, enabled: bool, monitor: Option<&str>, x: i32, y: i32, width: u32, height: u32) -> Placement {
        Placement { widget: widget.into(), enabled, monitor: monitor.map(Into::into), x, y, width, height }
    }

    #[test]
    fn interactive_rects_use_monitor_origin_and_skip_other_widgets() {
        let monitors = [monitor("L", false, -1920, 0, 1920, 1080), monitor("P", true, 0, 0, 2560, 1440)];
        let placements = [
            placement("relative", true, None, 1, 2, 3, 4),
            placement("menu", false, None, 1, 2, 3, 4),
            placement("menu", true, Some("L"), 100, 50, 300, 200),
            placement("menu", true, None, 10, 20, 30, 40),
            placement("menu", true, Some("gone"), 5, 6, 7, 8),
        ];
        assert_eq!(
            interactive_rects(&placements, &monitors, false),
            vec![
                Rect { x: -1820, y: 50, width: 300, height: 200 },
                Rect { x: 10, y: 20, width: 30, height: 40 },
                Rect { x: 5, y: 6, width: 7, height: 8 },
            ]
        );
        assert!(interactive_rects(&[placement("menu", true, None, 0, 0, 1, 1)], &[], false).is_empty());
    }

    #[test]
    fn experiment_widget_takes_clicks_only_while_it_has_actions() {
        let monitors = [monitor("P", true, 0, 0, 2560, 1440)];
        let placements = [placement("experiment", true, None, 10, 20, 420, 210)];
        assert!(interactive_rects(&placements, &monitors, false).is_empty());
        assert_eq!(
            interactive_rects(&placements, &monitors, true),
            vec![Rect { x: 10, y: 20, width: 420, height: 210 }]
        );
        assert!(!parse_record(APPLY).unwrap().experiment_actions);
        let on = APPLY.replace("\"editing\":false", "\"editing\":false,\"experimentActions\":true");
        assert!(parse_record(&on).unwrap().experiment_actions);
    }

    #[test]
    fn hit_test_is_half_open_at_edges() {
        let rects = [Rect { x: -100, y: 10, width: 50, height: 20 }];
        assert!(!click_through_at(&rects, -100, 10));
        assert!(!click_through_at(&rects, -51, 29));
        assert!(click_through_at(&rects, -50, 29));
        assert!(click_through_at(&rects, -51, 30));
        assert!(click_through_at(&rects, -101, 10));
        assert!(click_through_at(&rects, -100, 9));
        assert!(click_through_at(&[], 0, 0));
    }

    #[test]
    fn parses_placement_geometry() {
        let record = parse_apply(APPLY).expect("record");
        assert_eq!(record.layout.placements[0], placement("relative", true, None, 40, 620, 420, 260));
    }

    #[test]
    fn rejects_other_lines() {
        assert!(parse_apply("not json").is_none());
        assert!(parse_apply(&APPLY.replace("raceiq-overlay", "raceiq-ready")).is_none());
        assert!(parse_apply(&APPLY.replace("\"protocolVersion\":1", "\"protocolVersion\":2")).is_none());
        assert!(parse_apply(&APPLY.replace("\"apply\"", "\"other\"")).is_none());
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
    fn menu_open_defaults_to_false_and_parses() {
        assert!(!parse_apply(APPLY).unwrap().menu_open);
        let open = APPLY.replace("\"editing\":false", "\"editing\":false,\"menuOpen\":true");
        assert!(parse_apply(&open).unwrap().menu_open);
    }

    #[test]
    fn menu_owns_canvas_only_outside_edit_mode() {
        assert!(menu_active(false, true));
        assert!(!menu_active(true, true));
        assert!(!menu_active(false, false));
        assert!(canvas_passive(false, false));
        assert!(!canvas_passive(false, true));
        assert!(!canvas_passive(true, false));
        assert!(!canvas_passive(true, true));
    }

    #[test]
    fn menu_transitions() {
        assert_eq!(menu_transition(false, true), MenuTransition::Opened);
        assert_eq!(menu_transition(true, false), MenuTransition::Closed);
        assert_eq!(menu_transition(true, true), MenuTransition::Unchanged);
        assert_eq!(menu_transition(false, false), MenuTransition::Unchanged);
    }

    #[test]
    fn open_menu_stays_shown_without_game_in_front() {
        let mut inner = Inner { has_widgets: true, running: true, menu_open: true, ..Inner::default() };
        assert!(is_shown(&inner));
        inner.hidden = true;
        assert!(!is_shown(&inner));
        inner.hidden = false;
        inner.menu_open = false;
        assert_eq!(is_shown(&inner), cfg!(not(windows)));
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
        assert_eq!(parse_apply(APPLY).unwrap().hide_hotkey, None);
        let with = APPLY.replace("\"editing\":false", "\"editing\":false,\"hideHotkey\":\"Alt+1\"");
        assert_eq!(parse_apply(&with).unwrap().hide_hotkey.as_deref(), Some("Alt+1"));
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
        assert!(parse_apply(line).unwrap().game_processes.is_empty());
        let line = r#"{"type":"raceiq-overlay","protocolVersion":1,"command":"apply","running":true,"editing":false,"gameProcesses":["f1_25"],"layout":{"version":1,"unit":"metric","placements":[]}}"#;
        assert_eq!(parse_apply(line).unwrap().game_processes, vec!["f1_25"]);
    }

    #[test]
    fn host_records_route_by_type() {
        assert!(matches!(parse_record(APPLY), Some(HostRecord::Overlay(_))));
        let talk_key = r#"{"type":"raceiq-talk-key","protocolVersion":1,"hotkey":"F13"}"#;
        assert!(matches!(parse_record(talk_key), Some(HostRecord::TalkKey(_))));
        assert!(parse_record(r#"{"type":"raceiq-other","protocolVersion":1}"#).is_none());
    }
}
