#![cfg_attr(all(not(debug_assertions), windows), windows_subsystem = "windows")]

mod backend;
mod i18n;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod navigation;
mod overlay;
mod page_recovery;
mod radio;
mod shutdown;
mod standings;
#[cfg(any(target_os = "macos", windows, test))]
#[cfg_attr(windows, allow(dead_code))]
#[cfg_attr(debug_assertions, allow(dead_code))]
mod startup;
#[cfg_attr(not(windows), allow(dead_code))]
mod talk_key;
#[cfg(target_os = "macos")]
mod titlebar;
mod updater;

use std::sync::atomic::Ordering;
use tauri::menu::{IsMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_window_state::StateFlags;

/// A development build must not replace the installed app's startup entry, so it only remembers the choice.
#[cfg(debug_assertions)]
static DEV_LOGIN_STARTUP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(debug_assertions)]
pub(crate) fn set_login_startup(_app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    DEV_LOGIN_STARTUP.store(enabled, Ordering::SeqCst);
    Ok(())
}

/// Whether RaceIQ starts at login; `None` where the app cannot manage that.
#[cfg(debug_assertions)]
pub(crate) fn login_startup(_app: &tauri::AppHandle) -> Option<bool> {
    cfg!(any(target_os = "macos", windows)).then(|| DEV_LOGIN_STARTUP.load(Ordering::SeqCst))
}

#[cfg(all(not(debug_assertions), target_os = "macos"))]
fn launch_agent(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .home_dir()
        .map(|home| home.join("Library/LaunchAgents/com.speedhq.raceiq.plist"))
        .map_err(|error| error.to_string())
}

#[cfg(all(not(debug_assertions), target_os = "macos"))]
pub(crate) fn login_startup(app: &tauri::AppHandle) -> Option<bool> {
    launch_agent(app).ok().map(|path| path.exists())
}

#[cfg(all(not(debug_assertions), windows))]
pub(crate) fn login_startup(_app: &tauri::AppHandle) -> Option<bool> {
    use winreg::enums::HKEY_CURRENT_USER;
    let user = winreg::RegKey::predef(HKEY_CURRENT_USER);
    let is_registered = user
        .open_subkey(RUN_KEY)
        .and_then(|key| key.get_raw_value(startup::RUN_VALUE_NAME))
        .is_ok();
    // Task Manager keeps the entry and marks it here; an odd first byte means switched off.
    let is_blocked = user
        .open_subkey(APPROVED_KEY)
        .and_then(|key| key.get_raw_value(startup::RUN_VALUE_NAME))
        .is_ok_and(|value| value.bytes.first().is_some_and(|byte| byte % 2 == 1));
    Some(is_registered && !is_blocked)
}

#[cfg(all(not(debug_assertions), not(any(target_os = "macos", windows))))]
pub(crate) fn login_startup(_app: &tauri::AppHandle) -> Option<bool> {
    None
}

#[cfg(all(not(debug_assertions), not(any(target_os = "macos", windows))))]
pub(crate) fn set_login_startup(_app: &tauri::AppHandle, _enabled: bool) -> Result<(), String> {
    Err("Start at login is not available on this system".into())
}

#[cfg(all(not(debug_assertions), windows))]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(all(not(debug_assertions), windows))]
const APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

#[cfg(all(not(debug_assertions), target_os = "macos"))]
pub(crate) fn set_login_startup(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let path = launch_agent(app)?;
    if enabled {
        let executable = std::env::current_exe().map_err(|error| error.to_string())?;
        let escape = |value: &str| {
            value
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        };
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>com.speedhq.raceiq</string><key>ProgramArguments</key><array><string>{}</string></array><key>RunAtLoad</key><true/></dict></plist>\n",
            escape(&executable.to_string_lossy()),
        );
        let domain = format!("gui/{}", unsafe { libc::geteuid() });
        startup::set_startup(&path, &domain, true, &plist, |args| {
            std::process::Command::new("launchctl")
                .args(args)
                .status()
                .map(|status| status.success())
                .map_err(|error| error.to_string())
        })?;
    } else {
        let domain = format!("gui/{}", unsafe { libc::geteuid() });
        startup::set_startup(&path, &domain, false, "", |args| {
            std::process::Command::new("launchctl")
                .args(args)
                .status()
                .map(|status| status.success())
                .map_err(|error| error.to_string())
        })?;
    }
    Ok(())
}

#[cfg(all(not(debug_assertions), windows))]
pub(crate) fn set_login_startup(_app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = user
        .create_subkey_with_flags(RUN_KEY, KEY_SET_VALUE)
        .map_err(|error| error.to_string())?;
    if enabled {
        if let Ok(approved) = user.open_subkey_with_flags(APPROVED_KEY, KEY_SET_VALUE) {
            let _ = approved.delete_value(startup::RUN_VALUE_NAME);
        }
        let executable = std::env::current_exe().map_err(|error| error.to_string())?;
        key.set_value(startup::RUN_VALUE_NAME, &startup::run_command(&executable))
            .map_err(|error| error.to_string())
    } else {
        match key.delete_value(startup::RUN_VALUE_NAME) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

fn add_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show = MenuItem::with_id(app, "show", "Open RaceIQ", true, None::<&str>)?;
    let keep_open = MenuItem::with_id(
        app,
        "keep-open",
        "Keep running when window closes",
        true,
        None::<&str>,
    )?;
    let close_app = MenuItem::with_id(
        app,
        "close-app",
        "Quit when window closes",
        true,
        None::<&str>,
    )?;
    #[cfg(any(target_os = "macos", windows))]
    let startup = MenuItem::with_id(app, "startup", "Start RaceIQ at login", true, None::<&str>)?;
    #[cfg(any(target_os = "macos", windows))]
    let no_startup = MenuItem::with_id(
        app,
        "no-startup",
        "Disable start at login",
        true,
        None::<&str>,
    )?;
    let check_updates = MenuItem::with_id(
        app,
        "check-updates",
        "Check for updates…",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit RaceIQ", true, None::<&str>)?;
    let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&show, &keep_open, &close_app];
    #[cfg(any(target_os = "macos", windows))]
    items.extend([&startup as &dyn IsMenuItem<tauri::Wry>, &no_startup]);
    items.extend([&check_updates as &dyn IsMenuItem<tauri::Wry>, &quit]);
    let menu = Menu::with_items(app, &items)?;
    TrayIconBuilder::new()
        .menu(&menu)
        .icon(
            app.default_window_icon()
                .ok_or("Missing application icon")?
                .clone(),
        )
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "keep-open" => backend::set_keep_running(app, true),
            "close-app" => backend::set_keep_running(app, false),
            "startup" => backend::set_start_at_login(app, true),
            "no-startup" => backend::set_start_at_login(app, false),
            "quit" => app.exit(0),
            "check-updates" => updater::check_from_tray(app),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// `bun run dev` asks for a graceful exit before rebuilding: a killed host leaves its
/// Windows tray icon behind and orphans the backend.
#[cfg(debug_assertions)]
fn exit_on_dev_restart_request(app: &tauri::AppHandle) {
    let Some(path) = std::env::var_os("RACEIQ_DESKTOP_DEV_QUIT_FILE").map(std::path::PathBuf::from) else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        while !path.exists() {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        app.exit(0);
    });
}

#[cfg(windows)]
fn register_overlay_hotkey(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
    let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyO);
    // Another application may hold the hotkey; overlays still run and edit mode stays on the dashboard.
    if let Err(error) = app.global_shortcut().on_shortcut(shortcut, |app, _, event| {
        if event.state() == ShortcutState::Pressed {
            overlay::toggle_editing(app);
        }
    }) {
        eprintln!("RaceIQ overlay: could not register Ctrl+Shift+O: {error}");
    }
}

/// Not the visibility: RaceIQ can exit from the tray while its window is hidden.
pub(crate) const REMEMBERED_WINDOW_STATE: StateFlags = StateFlags::POSITION
    .union(StateFlags::SIZE)
    .union(StateFlags::MAXIMIZED);

fn create_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .expect("tauri.conf.json defines the main window")
        .clone();
    let builder = tauri::WebviewWindowBuilder::from_config(app, &config)?;
    #[cfg(windows)]
    let builder = builder.additional_browser_args(overlay::WEBVIEW2_BROWSER_ARGS);
    let window = builder
        .on_new_window(|url, _| {
            if matches!(url.scheme(), "http" | "https") {
                if let Err(error) = open::that_detached(url.as_str()) {
                    eprintln!("RaceIQ could not open the browser: {error}");
                }
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| {
            let title = title.trim();
            let title = if title.is_empty() { "RaceIQ" } else { title };
            let _ = window.set_title(title);
            #[cfg(target_os = "macos")]
            titlebar::set_title(&window, title);
        })
        .build()?;
    #[cfg(target_os = "macos")]
    titlebar::install(&window)?;
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    Ok(())
}

fn main() {
    let context = tauri::generate_context!();
    let builder = tauri::Builder::default();
    // On Windows the app menu would become a menu bar on every window, overlays included.
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(navigation::app_menu)
        .on_menu_event(navigation::handle_menu_event);
    builder
        .manage(backend::Backend::default())
        .manage(overlay::Overlay::default())
        .manage(talk_key::TalkKey::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(updater::UpdateState::default())
        .manage(navigation::Home::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(REMEMBERED_WINDOW_STATE)
                .with_filter(|label| label == "main")
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            app.state::<backend::Backend>().keep_running_when_closed.store(
                backend::load_keep_running(app.handle()).unwrap_or(false),
                Ordering::SeqCst,
            );
            create_main_window(app.handle())?;
            add_tray(app.handle())?;
            #[cfg(debug_assertions)]
            exit_on_dev_restart_request(app.handle());
            #[cfg(windows)]
            register_overlay_hotkey(app.handle());
            #[cfg(windows)]
            overlay::watch_focus(app.handle());
            #[cfg(windows)]
            overlay::watch_cursor(app.handle());
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                match backend::start(&handle) {
                    Ok(addresses) => {
                        radio::ensure(&addresses);
                        let backend::Addresses { dashboard: url, backend } = addresses;
                        navigation::set_home(&handle, url.clone());
                        standings::ensure(&handle, &backend);
                        if let Some(window) = handle.get_webview_window("main") {
                            if let Err(error) = window.navigate(url) {
                                backend::report_failure(&handle, &error.to_string());
                            }
                        }
                        updater::start_background_checks(&handle);
                        backend::monitor(&handle);
                    }
                    Err(error) => backend::report_failure(&handle, &error),
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let (WindowEvent::CloseRequested { api, .. }, "main") = (event, window.label()) {
                api.prevent_close();
                if window.app_handle().state::<backend::Backend>().keep_running_when_closed.load(Ordering::SeqCst) {
                    let _ = window.hide();
                } else {
                    window.app_handle().exit(0);
                }
            }
        })
        .build(context)
        .expect("Unable to initialize RaceIQ's native window")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, code, .. } = event {
                let state = app.state::<backend::Backend>();
                match state.shutdown.request() {
                    shutdown::ExitAction::Allow => {}
                    shutdown::ExitAction::Prevent => api.prevent_exit(),
                    shutdown::ExitAction::StartShutdown => {
                        api.prevent_exit();
                        let handle = app.clone();
                        std::thread::spawn(move || {
                            let mut exit_code = code.unwrap_or(0);
                            // Overlays close before the graceful backend drain starts.
                            overlay::close_all(&handle);
                            radio::close();
                            standings::close();
                            if let Err(error) = backend::stop(&handle) {
                                exit_code = 1;
                                handle.dialog().message(format!("Recording shutdown failed: {error}\nCheck RaceIQ's logs before restarting."))
                                    .title("RaceIQ shutdown").blocking_show();
                            }
                            handle.state::<backend::Backend>().shutdown.complete();
                            handle.exit(exit_code);
                        });
                    }
                }
            }
        });
}
