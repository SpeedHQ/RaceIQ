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

#[cfg(target_os = "macos")]
fn set_login_startup(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let path = app
        .path()
        .home_dir()
        .map_err(|error| error.to_string())?
        .join("Library/LaunchAgents/com.speedhq.raceiq.plist");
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

#[cfg(windows)]
fn set_login_startup(_app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            KEY_SET_VALUE,
        )
        .map_err(|error| error.to_string())?;
    if enabled {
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
            "startup" =>
            {
                #[cfg(any(target_os = "macos", windows))]
                if let Err(error) = set_login_startup(app, true) {
                    eprintln!("Unable to enable app startup: {error}");
                }
            }
            "no-startup" =>
            {
                #[cfg(any(target_os = "macos", windows))]
                if let Err(error) = set_login_startup(app, false) {
                    eprintln!("Unable to disable app startup: {error}");
                }
            }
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

/// `bun run dev:tauri` asks for a graceful exit before rebuilding: a killed host leaves its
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
                    Ok(backend::Addresses { dashboard: url, backend }) => {
                        navigation::set_home(&handle, url.clone());
                        radio::ensure(&url);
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
