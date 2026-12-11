//! Game instrument overlay windows (Windows desktop host).
//!
//! The backend sends `raceiq-overlay` records on stdout; this module reconciles one transparent
//! window per enabled placement and reports results back over the backend's stdin. Windows load
//! only the widget page from the origin of this run's validated `raceiq-ready` record, and have
//! no Tauri capabilities. Opacity travels in the page URL; the widget page applies it.

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const BOUNDS_QUIET: Duration = Duration::from_millis(300);
const MIN_VISIBLE: i64 = 40;

#[derive(Default)]
pub struct Overlay {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    running: bool,
    editing: bool,
    windows: HashMap<String, Tracked>,
}

struct Tracked {
    id: String,
    /// Last absolute bounds this host applied or reported; used to ignore echoes of its own moves.
    last: Rect,
    url: String,
    gen: u64,
}

fn lock(app: &AppHandle) -> MutexGuard<'_, Inner> {
    app.state::<Overlay>()
        .inner()
        .inner
        .lock().unwrap_or_else(|poisoned| poisoned.into_inner())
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
    work: Rect,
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
    layout: Layout,
}

#[derive(Debug, Deserialize, PartialEq)]
struct Layout {
    unit: String,
    placements: Vec<Placement>,
}

#[derive(Debug, Deserialize, PartialEq)]
struct Placement {
    id: String,
    widget: String,
    enabled: bool,
    monitor: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    opacity: f64,
}

/// Parses one stdout line. `None` for anything that is not a supported `apply` record.
pub fn parse_record(line: &str) -> Option<OverlayRecord> {
    let record: OverlayRecord = serde_json::from_str(line).ok()?;
    (record.kind == "raceiq-overlay" && record.protocol_version == 1 && record.command == "apply")
        .then_some(record)
}

fn sanitize_label(id: &str) -> String {
    let clean: String = id
        .chars()
        .take(64)
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    format!("overlay-{clean}")
}

fn format_opacity(opacity: f64) -> String {
    let value = if opacity.is_finite() { opacity.clamp(0.2, 1.0) } else { 1.0 };
    ((value * 100.0).round() / 100.0).to_string()
}

fn build_url(origin: &Url, widget: &str, unit: &str, opacity: f64) -> Result<Url, String> {
    let origin = crate::backend::validate_url(origin.as_str())?;
    if widget.is_empty()
        || widget.len() > 32
        || !widget.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(format!("Invalid overlay widget: {widget}"));
    }
    let unit = if unit == "imperial" { "imperial" } else { "metric" };
    let mut url = origin.join("overlay").map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("widget", widget)
        .append_pair("unit", unit)
        .append_pair("host", "window")
        .append_pair("opacity", &format_opacity(opacity));
    Ok(url)
}

fn overlap(start: i64, len: i64, area_start: i64, area_len: i64) -> i64 {
    (start + len).min(area_start + area_len) - start.max(area_start)
}

/// Fits `rect` into `area`: shrinks to the area, and moves it only when too little of it is visible.
fn clamp_to_area(rect: Rect, area: Rect) -> Rect {
    let width = rect.width.min(area.width).max(1);
    let height = rect.height.min(area.height).max(1);
    let min_x = overlap(rect.x.into(), width.into(), area.x.into(), area.width.into());
    let min_y = overlap(rect.y.into(), height.into(), area.y.into(), area.height.into());
    let visible = min_x >= MIN_VISIBLE.min(width.into()) && min_y >= MIN_VISIBLE.min(height.into());
    let (x, y) = if visible {
        (rect.x, rect.y)
    } else {
        let max_x = i64::from(area.x) + i64::from(area.width) - i64::from(width);
        let max_y = i64::from(area.y) + i64::from(area.height) - i64::from(height);
        (
            i64::from(rect.x).clamp(i64::from(area.x), max_x) as i32,
            i64::from(rect.y).clamp(i64::from(area.y), max_y) as i32,
        )
    };
    Rect { x, y, width, height }
}

fn target_monitor<'a>(id: Option<&str>, monitors: &'a [MonitorInfo]) -> Option<&'a MonitorInfo> {
    id.and_then(|id| monitors.iter().find(|monitor| monitor.id == id))
        .or_else(|| monitors.iter().find(|monitor| monitor.primary))
        .or_else(|| monitors.first())
}

/// Stored bounds are relative to the monitor origin; the result is absolute and on-screen.
/// Stored bounds are never rewritten.
fn resolve_bounds(placement: &Placement, monitors: &[MonitorInfo]) -> Option<Rect> {
    let monitor = target_monitor(placement.monitor.as_deref(), monitors)?;
    let absolute = Rect {
        x: monitor.bounds.x.saturating_add(placement.x),
        y: monitor.bounds.y.saturating_add(placement.y),
        width: placement.width,
        height: placement.height,
    };
    Some(clamp_to_area(absolute, monitor.work))
}

fn monitor_for_rect<'a>(rect: Rect, monitors: &'a [MonitorInfo]) -> Option<&'a MonitorInfo> {
    let cx = i64::from(rect.x) + i64::from(rect.width) / 2;
    let cy = i64::from(rect.y) + i64::from(rect.height) / 2;
    monitors
        .iter()
        .find(|monitor| {
            let b = monitor.bounds;
            cx >= i64::from(b.x)
                && cx < i64::from(b.x) + i64::from(b.width)
                && cy >= i64::from(b.y)
                && cy < i64::from(b.y) + i64::from(b.height)
        })
        .or_else(|| target_monitor(None, monitors))
}

fn bounds_message(id: &str, rect: Rect, monitors: &[MonitorInfo]) -> Option<Value> {
    let monitor = monitor_for_rect(rect, monitors)?;
    Some(json!({
        "type": "overlay-bounds",
        "id": id,
        "monitor": if monitor.primary { Value::Null } else { Value::from(monitor.id.clone()) },
        "x": rect.x - monitor.bounds.x,
        "y": rect.y - monitor.bounds.y,
        "width": rect.width,
        "height": rect.height,
    }))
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
        let work = monitor.work_area();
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
            work: Rect {
                x: work.position.x,
                y: work.position.y,
                width: work.size.width,
                height: work.size.height,
            },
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
    if let Err(error) = crate::backend::send_to_backend(app, message) {
        eprintln!("RaceIQ overlay: could not message backend: {error}");
    }
}

/// Destroys every overlay window. `destroy` skips close-requested handling on purpose.
pub fn close_all(app: &AppHandle) {
    let labels: Vec<String> = {
        let mut inner = lock(app);
        inner.running = false;
        inner.windows.drain().map(|(label, _)| label).collect()
    };
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    }
}

pub fn handle_record(app: &AppHandle, record: OverlayRecord) {
    if app.state::<crate::backend::Backend>().shutdown.is_started() {
        return;
    }
    match reconcile(app, &record) {
        Ok(monitors) => send(app, &applied_message(&monitors)),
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

/// Outer-window origin that puts the client area at `client`, given the window's current
/// client (`inner`) and outer positions.
fn outer_origin_for_client(client: Rect, inner: (i32, i32), outer: (i32, i32)) -> (i32, i32) {
    (client.x - (inner.0 - outer.0), client.y - (inner.1 - outer.1))
}

/// Places the window so its client area (not the frame) sits at `rect`. Stored and reported
/// bounds are always the client area, so toggling decorations does not move the widget.
fn place(window: &WebviewWindow, rect: Rect) -> Result<(), String> {
    let size = PhysicalSize::new(rect.width, rect.height);
    let fail = |error: tauri::Error| error.to_string();
    for _ in 0..2 {
        let inner = window.inner_position().map_err(fail)?;
        let outer = window.outer_position().map_err(fail)?;
        let (x, y) = outer_origin_for_client(rect, (inner.x, inner.y), (outer.x, outer.y));
        window.set_position(PhysicalPosition::new(x, y)).map_err(fail)?;
        // `set_size` sets the client size. Resizing can change the frame offset on a
        // different-scale monitor, so the second pass settles the position again.
        window.set_size(size).map_err(fail)?;
    }
    Ok(())
}

fn reconcile(app: &AppHandle, record: &OverlayRecord) -> Result<Vec<MonitorInfo>, String> {
    let monitors = list_monitors(app)?;
    if !record.running {
        close_all(app);
        return Ok(monitors);
    }
    let origin = crate::backend::origin(app).ok_or("Backend origin unavailable")?;
    let wanted: Vec<(String, &Placement)> = record
        .layout
        .placements
        .iter()
        .filter(|placement| placement.enabled)
        .map(|placement| (sanitize_label(&placement.id), placement))
        .collect();
    let wanted_labels: HashSet<&str> = wanted.iter().map(|(label, _)| label.as_str()).collect();
    let stale: Vec<String> = {
        let mut inner = lock(app);
        inner.running = true;
        inner.editing = record.editing;
        let stale: Vec<String> = inner
            .windows
            .keys()
            .filter(|label| !wanted_labels.contains(label.as_str()))
            .cloned()
            .collect();
        for label in &stale {
            inner.windows.remove(label);
        }
        stale
    };
    for label in stale {
        if let Some(window) = app.get_webview_window(&label) {
            window.destroy().map_err(|error| error.to_string())?;
        }
    }
    for (label, placement) in wanted {
        let url = build_url(&origin, &placement.widget, &record.layout.unit, placement.opacity)?;
        let rect = resolve_bounds(placement, &monitors).ok_or("No monitor for overlay")?;
        let previous_url = {
            let mut inner = lock(app);
            let tracked = inner.windows.entry(label.clone()).or_insert_with(|| Tracked {
                id: placement.id.clone(),
                last: rect,
                url: String::new(),
                gen: 0,
            });
            tracked.last = rect;
            std::mem::replace(&mut tracked.url, url.to_string())
        };
        if let Some(window) = app.get_webview_window(&label) {
            if previous_url != url.as_str() {
                window.navigate(url).map_err(|error| error.to_string())?;
            }
            window.set_title(&placement.widget).map_err(|error| error.to_string())?;
            window.set_decorations(record.editing).map_err(|error| error.to_string())?;
            // tao rewrites window styles on every decoration change; keep the taskbar tab deleted.
            place(&window, rect)?;
            window
                .set_ignore_cursor_events(!record.editing)
                .map_err(|error| error.to_string())?;
            hide_from_taskbar(&window)?;
        } else {
            create_window(app, &label, url, &placement.widget, rect, record.editing)?;
        }
    }
    Ok(monitors)
}

fn create_window(
    app: &AppHandle,
    label: &str,
    url: Url,
    title: &str,
    rect: Rect,
    editing: bool,
) -> Result<(), String> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title(title)
        .decorations(editing)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(true)
        .focused(false)
        .visible(false);
    // Transparent windows on macOS need a private API; overlays only run on Windows.
    #[cfg(windows)]
    let builder = builder.transparent(true);
    let window = builder.build().map_err(|error| error.to_string())?;
    place(&window, rect)?;
    window
        .set_ignore_cursor_events(!editing)
        .map_err(|error| error.to_string())?;
    let events_app = app.clone();
    let events_label = label.to_string();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            schedule_bounds_report(&events_app, &events_label);
        }
    });
    window.show().map_err(|error| error.to_string())?;
    hide_from_taskbar(&window)
}

/// tao gives every top-level window `WS_EX_APPWINDOW` and rewrites the style on each decoration
/// change, which brings the taskbar button back. Delete the tab and make the window a tool window.
fn hide_from_taskbar(window: &WebviewWindow) -> Result<(), String> {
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

/// Reports bounds once a drag or resize gesture has been quiet for `BOUNDS_QUIET`.
fn schedule_bounds_report(app: &AppHandle, label: &str) {
    let generation = {
        let mut inner = lock(app);
        if !inner.editing {
            return;
        }
        let Some(tracked) = inner.windows.get_mut(label) else {
            return;
        };
        tracked.gen += 1;
        tracked.gen
    };
    let app = app.clone();
    let label = label.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(BOUNDS_QUIET);
        report_bounds(&app, &label, generation);
    });
}

fn report_bounds(app: &AppHandle, label: &str, generation: u64) {
    let (id, last) = {
        let inner = lock(app);
        match inner.windows.get(label) {
            Some(tracked) if inner.editing && tracked.gen == generation => {
                (tracked.id.clone(), tracked.last)
            }
            _ => return,
        }
    };
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    let (Ok(position), Ok(size)) = (window.inner_position(), window.inner_size()) else {
        return;
    };
    let rect = Rect { x: position.x, y: position.y, width: size.width, height: size.height };
    if rect == last {
        return;
    }
    let Ok(monitors) = list_monitors(app) else {
        return;
    };
    let Some(message) = bounds_message(&id, rect, &monitors) else {
        return;
    };
    if let Some(tracked) = lock(app).windows.get_mut(label) {
        tracked.last = rect;
    }
    send(app, &message);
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

    fn monitor(id: &str, primary: bool, x: i32, width: u32) -> MonitorInfo {
        let bounds = Rect { x, y: 0, width, height: 1080 };
        MonitorInfo {
            id: id.into(),
            primary,
            bounds,
            work: Rect { x, y: 0, width, height: 1040 },
        }
    }

    fn placement(monitor: Option<&str>, x: i32, y: i32, width: u32, height: u32) -> Placement {
        Placement {
            id: "p".into(),
            widget: "fuel".into(),
            enabled: true,
            monitor: monitor.map(str::to_string),
            x,
            y,
            width,
            height,
            opacity: 1.0,
        }
    }

    const APPLY: &str = r#"{"type":"raceiq-overlay","protocolVersion":1,"command":"apply","running":true,"editing":false,"layout":{"version":1,"unit":"metric","placements":[{"id":"6f0c1c1e","widget":"relative","enabled":true,"monitor":null,"x":40,"y":620,"width":420,"height":260,"opacity":0.9}]}}"#;

    #[test]
    fn parses_apply_record() {
        let record = parse_record(APPLY).expect("record");
        assert!(record.running && !record.editing);
        assert_eq!(record.layout.placements[0].widget, "relative");
        assert_eq!(record.layout.placements[0].monitor, None);
    }

    #[test]
    fn rejects_other_lines() {
        assert!(parse_record("not json").is_none());
        assert!(parse_record(&APPLY.replace("raceiq-overlay", "raceiq-ready")).is_none());
        assert!(parse_record(&APPLY.replace("\"protocolVersion\":1", "\"protocolVersion\":2")).is_none());
        assert!(parse_record(&APPLY.replace("\"apply\"", "\"other\"")).is_none());
    }

    #[test]
    fn builds_widget_url_from_origin() {
        let origin = Url::parse("http://127.0.0.1:3132").unwrap();
        let url = build_url(&origin, "trackmap", "imperial", 0.856).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:3132/overlay?widget=trackmap&unit=imperial&host=window&opacity=0.86");
        let url = build_url(&origin, "fuel", "bogus", 1.0).unwrap();
        assert_eq!(url.query(), Some("widget=fuel&unit=metric&host=window&opacity=1"));
        assert_eq!(format_opacity(0.9), "0.9");
        assert_eq!(format_opacity(0.0), "0.2");
        assert_eq!(format_opacity(7.0), "1");
        assert_eq!(format_opacity(f64::NAN), "1");
    }

    #[test]
    fn positions_frame_so_client_area_stays_put() {
        let client = Rect { x: 100, y: 200, width: 420, height: 260 };
        // Frame: 8px left border, 31px title bar.
        assert_eq!(outer_origin_for_client(client, (108, 231), (100, 200)), (92, 169));
        assert_eq!(outer_origin_for_client(client, (100, 200), (100, 200)), (100, 200));
    }

    #[test]
    fn url_rejects_foreign_origin_and_bad_widget() {
        let foreign = Url::parse("http://example.com:3132").unwrap();
        assert!(build_url(&foreign, "fuel", "metric", 1.0).is_err());
        let origin = Url::parse("http://127.0.0.1:3132").unwrap();
        for widget in ["", "Fuel", "a&host=x", "../x", "a b"] {
            assert!(build_url(&origin, widget, "metric", 1.0).is_err(), "accepted {widget}");
        }
    }

    #[test]
    fn sanitizes_labels() {
        assert_eq!(sanitize_label("6f0c-1c1e_9"), "overlay-6f0c-1c1e_9");
        assert_eq!(sanitize_label("a/b c:d"), "overlay-a_b_c_d");
    }

    #[test]
    fn keeps_visible_bounds_unchanged() {
        let monitors = [monitor("A", true, 0, 1920)];
        let rect = resolve_bounds(&placement(None, 40, 620, 420, 260), &monitors).unwrap();
        assert_eq!(rect, Rect { x: 40, y: 620, width: 420, height: 260 });
    }

    #[test]
    fn moves_offscreen_bounds_onto_the_monitor() {
        let monitors = [monitor("A", true, 0, 1920)];
        let rect = resolve_bounds(&placement(None, 5000, -900, 420, 260), &monitors).unwrap();
        assert_eq!(rect, Rect { x: 1500, y: 0, width: 420, height: 260 });
    }

    #[test]
    fn shrinks_to_work_area() {
        let monitors = [monitor("A", true, 0, 1920)];
        let rect = resolve_bounds(&placement(None, 0, 0, 3000, 2000), &monitors).unwrap();
        assert_eq!(rect, Rect { x: 0, y: 0, width: 1920, height: 1040 });
    }

    #[test]
    fn missing_monitor_falls_back_to_primary() {
        let monitors = [monitor("B", false, 1920, 1920), monitor("A", true, 0, 1920)];
        let rect = resolve_bounds(&placement(Some("gone"), 40, 50, 420, 260), &monitors).unwrap();
        assert_eq!(rect.x, 40);
        let rect = resolve_bounds(&placement(Some("B"), 40, 50, 420, 260), &monitors).unwrap();
        assert_eq!(rect.x, 1960);
    }

    #[test]
    fn bounds_message_is_relative_to_monitor_origin() {
        let monitors = [monitor("A", true, 0, 1920), monitor("B", false, 1920, 1920)];
        let second = bounds_message("p", Rect { x: 2000, y: 10, width: 420, height: 260 }, &monitors).unwrap();
        assert_eq!(second["monitor"], "B");
        assert_eq!(second["x"], 80);
        let primary = bounds_message("p", Rect { x: 100, y: 10, width: 420, height: 260 }, &monitors).unwrap();
        assert!(primary["monitor"].is_null());
        assert_eq!(primary["type"], "overlay-bounds");
    }

    #[test]
    fn applied_message_lists_monitors() {
        let message = applied_message(&[monitor("A", true, 0, 1920)]);
        assert_eq!(message["type"], "overlay-applied");
        assert_eq!(message["monitors"][0], json!({ "id": "A", "width": 1920, "height": 1080, "primary": true }));
    }
}
