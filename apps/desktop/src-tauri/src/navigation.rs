use std::sync::Mutex;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime, Url};

#[derive(Default)]
pub struct Home(Mutex<Option<Url>>);

pub fn set_home(app: &AppHandle, url: Url) {
    *app.state::<Home>().0.lock().unwrap() = Some(url);
}

pub fn app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let navigate = Submenu::with_items(
        app,
        "Navigate",
        true,
        &[
            &MenuItem::with_id(app, "navigate-back", "Back", true, Some("CmdOrCtrl+["))?,
            &MenuItem::with_id(
                app,
                "navigate-forward",
                "Forward",
                true,
                Some("CmdOrCtrl+]"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "navigate-home",
                "Dashboard Home",
                true,
                Some("CmdOrCtrl+Shift+H"),
            )?,
            &MenuItem::with_id(
                app,
                "navigate-reload",
                "Reload Page",
                true,
                Some("CmdOrCtrl+R"),
            )?,
        ],
    )?;
    // Default macOS menu order is App, File, Edit, View, Window, Help.
    let after_view = menu.items()?.len().min(4);
    menu.insert(&navigate, after_view)?;
    Ok(menu)
}

pub fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    let script = match event.id().as_ref() {
        "navigate-back" => "history.back()",
        "navigate-forward" => "history.forward()",
        "navigate-reload" => "location.reload()",
        "navigate-home" => return go_home(app),
        _ => return,
    };
    if let Some(window) = app.get_webview_window("main") {
        report(window.eval(script));
    }
}

pub fn go_home(app: &AppHandle) {
    let home = app.state::<Home>().0.lock().unwrap().clone();
    if let (Some(url), Some(window)) = (home, app.get_webview_window("main")) {
        report(window.navigate(url));
    }
}

fn report(result: tauri::Result<()>) {
    if let Err(error) = result {
        eprintln!("RaceIQ could not navigate the window: {error}");
    }
}
