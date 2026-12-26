//! Race Engineer talk key (Windows global shortcut).
//!
//! The backend sends a `raceiq-talk-key` record naming the key it wants, or `null` for none. This
//! module holds at most that one registration, independent of the overlay window, and reports
//! `talk-key-registered` and `talk-key` (held or released) messages over the backend's stdin.

use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager};
#[cfg(windows)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_global_shortcut::Shortcut;

#[derive(Default)]
pub struct TalkKey {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    wanted: Option<String>,
    /// The key currently registered. Only the main thread changes it.
    active: Option<(String, Shortcut)>,
    held: bool,
}

/// Each method returns whether the backend must be told about a changed hold.
impl State {
    fn want(&mut self, hotkey: Option<String>) -> bool {
        let changed = self.wanted != hotkey;
        self.wanted = hotkey;
        changed && std::mem::take(&mut self.held)
    }

    fn press(&mut self, hotkey: &str) -> bool {
        self.wanted.as_deref() == Some(hotkey) && !std::mem::replace(&mut self.held, true)
    }

    fn release(&mut self, hotkey: &str) -> bool {
        self.wanted.as_deref() == Some(hotkey) && std::mem::take(&mut self.held)
    }
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TalkKeyRecord {
    #[serde(rename = "type")]
    kind: String,
    protocol_version: u32,
    hotkey: Option<String>,
}

pub fn parse_record(line: &str) -> Option<TalkKeyRecord> {
    let record: TalkKeyRecord = serde_json::from_str(line).ok()?;
    (record.kind == "raceiq-talk-key" && record.protocol_version == 1).then_some(record)
}

fn lock(app: &AppHandle) -> MutexGuard<'_, State> {
    app.state::<TalkKey>()
        .inner()
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn send(app: &AppHandle, message: &Value) {
    if let Err(error) = crate::backend::send(app, message) {
        eprintln!("RaceIQ talk key: could not message backend: {error}");
    }
}

fn held_message(hotkey: &str, held: bool) -> Value {
    json!({ "type": "talk-key", "hotkey": hotkey, "held": held })
}

pub fn handle_record(app: &AppHandle, record: TalkKeyRecord) {
    if !app.state::<crate::backend::Backend>().shutdown.is_started() {
        set_wanted(app, record.hotkey);
    }
}

/// Ends the registration, reporting a held key as released first.
pub fn close(app: &AppHandle) {
    set_wanted(app, None);
}

fn set_wanted(app: &AppHandle, hotkey: Option<String>) {
    {
        // Hold messages are sent while locked, so a press and its release cannot swap places.
        let mut state = lock(app);
        let previous = state.wanted.clone();
        if state.want(hotkey) {
            if let Some(previous) = previous {
                send(app, &held_message(&previous, false));
            }
        }
    }
    #[cfg(windows)]
    {
        let handle = app.clone();
        if let Err(error) = app.run_on_main_thread(move || reconcile(&handle)) {
            eprintln!("RaceIQ talk key: could not schedule registration: {error}");
        }
    }
}

/// Makes the registration match the latest wanted key. Every change schedules another run, so a key
/// that went stale while it was being registered is released by the next one. Shortcut calls never
/// run while `State` is locked: the press handler locks it too.
#[cfg(windows)]
fn reconcile(app: &AppHandle) {
    let (wanted, previous) = {
        let mut state = lock(app);
        let wanted = state.wanted.clone();
        let current = state.active.as_ref().map(|(hotkey, _)| hotkey);
        let previous = if current == wanted.as_ref() { None } else { state.active.take() };
        (wanted, previous)
    };
    if let Some((hotkey, shortcut)) = previous {
        if let Err(error) = app.global_shortcut().unregister(shortcut) {
            eprintln!("RaceIQ talk key: could not unregister {hotkey}: {error}");
        }
    }
    let Some(wanted) = wanted else { return };
    let already_active = lock(app).active.is_some();
    let registered = already_active
        || match register(app, &wanted) {
            Ok(shortcut) => {
                lock(app).active = Some((wanted.clone(), shortcut));
                true
            }
            Err(error) => {
                eprintln!("RaceIQ talk key: could not register {wanted}: {error}");
                false
            }
        };
    send(app, &json!({ "type": "talk-key-registered", "hotkey": wanted, "registered": registered }));
}

#[cfg(windows)]
fn register(app: &AppHandle, hotkey: &str) -> Result<Shortcut, String> {
    let shortcut = hotkey.parse::<Shortcut>().map_err(|error| error.to_string())?;
    // Registering it again would replace the handler of the overlay shortcut that owns it.
    if app.global_shortcut().is_registered(shortcut) {
        return Err("already used by a RaceIQ overlay shortcut".into());
    }
    let pressed_hotkey = hotkey.to_string();
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, _, event| {
            let mut state = lock(app);
            let held = event.state() == ShortcutState::Pressed;
            let changed = if held { state.press(&pressed_hotkey) } else { state.release(&pressed_hotkey) };
            if changed {
                send(app, &held_message(&pressed_hotkey, held));
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(shortcut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_supported_talk_key_records() {
        let hotkey = |line| parse_record(line).map(|record| record.hotkey);
        assert_eq!(hotkey(r#"{"type":"raceiq-talk-key","protocolVersion":1,"hotkey":"F13"}"#), Some(Some("F13".into())));
        assert_eq!(hotkey(r#"{"type":"raceiq-talk-key","protocolVersion":1,"hotkey":null}"#), Some(None));
        assert_eq!(hotkey(r#"{"type":"raceiq-talk-key","protocolVersion":2,"hotkey":"F13"}"#), None);
        assert_eq!(hotkey(r#"{"type":"raceiq-overlay","protocolVersion":1,"hotkey":"F13"}"#), None);
    }

    #[test]
    fn repeated_presses_and_releases_report_once() {
        let mut state = State::default();
        assert!(!state.press("F13"));
        state.want(Some("F13".into()));
        assert!(state.press("F13"));
        assert!(!state.press("F13"));
        assert!(state.release("F13"));
        assert!(!state.release("F13"));
    }

    #[test]
    fn changing_or_clearing_the_key_ends_the_hold() {
        let mut state = State::default();
        state.want(Some("F13".into()));
        state.press("F13");
        assert!(!state.want(Some("F13".into())));
        assert!(state.want(Some("F14".into())));
        assert!(state.press("F14"));
        assert!(!state.release("F13"));
        assert!(state.want(None));
        assert!(!state.press("F14"));
    }
}
