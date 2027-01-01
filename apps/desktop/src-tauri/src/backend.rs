use serde::Deserialize;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

#[derive(Default)]
pub struct Backend {
    child: Mutex<Option<Child>>,
    // Carries update and overlay messages to the backend; dropping it (EOF) requests shutdown.
    stdin: Mutex<Option<ChildStdin>>,
    // Validated origin from this run's `raceiq-ready` record.
    origin: Mutex<Option<Url>>,
    pub shutdown: crate::shutdown::Shutdown,
    pub keep_running_when_closed: AtomicBool,
    // `bun --watch` restarts the backend whenever a source file changes, even mid-shutdown.
    watched: AtomicBool,
    // The backend has opened nothing yet: a previous one still owns the data directory.
    waiting_for_data: AtomicBool,
}

const READY_TIMEOUT: Duration = Duration::from_secs(60);
// Longer than the backend's own limit, so its explanation arrives first.
const DATA_WAIT_TIMEOUT: Duration = Duration::from_secs(200);
const WATCHED_SHUTDOWN_GRACE: Duration = Duration::from_secs(20);

pub fn load_keep_running(app: &AppHandle) -> Result<bool, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("desktop-settings.json");
    Ok(std::fs::read_to_string(path)
        .ok()
        .and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok())
        .and_then(|value| {
            value
                .get("keepRunningWhenClosed")
                .and_then(|value| value.as_bool())
        })
        .unwrap_or(false))
}

pub fn save_keep_running(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    std::fs::write(
        directory.join("desktop-settings.json"),
        serde_json::json!({ "keepRunningWhenClosed": enabled }).to_string(),
    )
    .map_err(|error| error.to_string())
}

fn reserve_server_port(preferred: Option<u16>) -> Result<(TcpListener, u16), String> {
    let listener = match preferred {
        Some(port) => TcpListener::bind(("127.0.0.1", port)).map_err(|_| {
            format!("Port {port} is already in use. Close the existing RaceIQ server before launching the desktop app.")
        })?,
        None => TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("Unable to reserve a local backend port: {error}"))?,
    };
    let port = listener
        .local_addr()
        .map_err(|error| format!("Unable to read reserved backend port: {error}"))?
        .port();
    Ok((listener, port))
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum BackendMessage {
    #[serde(rename = "raceiq-ready", rename_all = "camelCase")]
    Ready { protocol_version: u32, url: String },
    #[serde(rename = "raceiq-update-install", rename_all = "camelCase")]
    UpdateInstall {
        protocol_version: u32,
        version: String,
    },
    #[serde(rename = "raceiq-update-check")]
    UpdateCheck,
    #[serde(rename = "raceiq-desktop-set", rename_all = "camelCase")]
    DesktopSet {
        keep_running_when_closed: Option<bool>,
        start_at_login: Option<bool>,
    },
    #[serde(rename = "raceiq-pick-folder")]
    PickFolder { directory: String },
    #[serde(rename = "raceiq-startup-waiting")]
    StartupWaiting,
    #[serde(rename = "raceiq-startup-resumed")]
    StartupResumed,
    #[serde(rename = "raceiq-startup-blocked")]
    StartupBlocked(StartupBlocked),
}

#[derive(Deserialize)]
struct StartupBlocked {
    reason: String,
    folder: String,
    owner: Option<String>,
    pid: Option<u32>,
}

impl StartupBlocked {
    fn message(&self, language: &str) -> String {
        if self.reason == "timeout" {
            return crate::i18n::message(language, "desktop_startup_wait_timeout", &[]);
        }
        match (&self.owner, self.pid) {
            (Some(owner), Some(pid)) => crate::i18n::message(
                language,
                "desktop_startup_data_in_use",
                &[("owner", owner), ("pid", &pid.to_string())],
            ),
            _ => crate::i18n::message(
                language,
                "desktop_startup_data_in_use_unknown",
                &[("folder", &self.folder)],
            ),
        }
    }
}

enum Startup {
    Ready(u32, String),
    Waiting,
    Resumed,
    Blocked(StartupBlocked),
}


#[cfg_attr(windows, allow(unused_variables))]
pub(crate) fn data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    // Windows shares the standalone server's data directory.
    #[cfg(windows)]
    let default = std::env::var_os("APPDATA")
        .map(|value| PathBuf::from(value).join("RaceIQ"))
        .ok_or("APPDATA is not set")?;
    #[cfg(not(windows))]
    let default = {
        let legacy = app
            .path()
            .home_dir()
            .map_err(|error| error.to_string())?
            .join("RaceIQ");
        if legacy.join("app.db").exists() {
            legacy
        } else {
            app.path()
                .app_data_dir()
                .map_err(|error| error.to_string())?
                .join("RaceIQ")
        }
    };
    // The desktop AppImage replaces the server AppImage in place, which took its data folder from DATA_DIR.
    let server_directory = || {
        std::env::var_os("DATA_DIR")
            .map(PathBuf::from)
            .filter(|path| cfg!(target_os = "linux") && path.is_absolute())
    };
    let path = std::env::var_os("RACEIQ_DESKTOP_DATA_DIR")
        .map(PathBuf::from)
        .or_else(server_directory)
        .unwrap_or(default);
    if !path.is_absolute() {
        return Err("RaceIQ data directory must be absolute".into());
    }
    std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    Ok(path)
}

pub fn origin(app: &AppHandle) -> Option<Url> {
    app.state::<Backend>().origin.lock().ok()?.clone()
}

/// Where a started backend answers. They differ only in development, where Vite serves the dashboard.
pub struct Addresses {
    pub dashboard: Url,
    /// Requests that must come from this PC go here: the backend does not trust them through Vite.
    pub backend: Url,
}

impl Addresses {
    fn new(backend_url: &str, dev_url: Option<Url>) -> Result<Self, String> {
        let backend = validate_url(backend_url)?;
        Ok(Self {
            dashboard: dev_url.unwrap_or_else(|| backend.clone()),
            backend,
        })
    }
}

pub fn start(app: &AppHandle) -> Result<Addresses, String> {
    let directory = data_directory(app)?;
    let dev_url = dev_dashboard_url()?;
    let dump_game = desktop_dump_game();
    let mut command = match &dev_url {
        Some(_) => watched_source_backend(dump_game.is_some()),
        None => compiled_backend(app)?,
    };
    append_dump_args(&mut command, dump_game.as_deref());
    let state = app.state::<Backend>();
    state.watched.store(dev_url.is_some(), Ordering::SeqCst);
    let mut owned_child = state.child.lock().map_err(|_| "Backend lock poisoned")?;
    if state.shutdown.is_started() {
        return Err("Launch cancelled".into());
    }
    let preferred_port = std::env::var("SERVER_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .filter(|port| *port != 0);
    let (reserved_port, server_port) = reserve_server_port(preferred_port)?;
    drop(reserved_port);
    command
        .env("RACEIQ_DESKTOP", "1")
        .env("RACEIQ_DESKTOP_HOST_PID", std::process::id().to_string())
        .env("DATA_DIR", &directory)
        .env("SERVER_PORT", server_port.to_string())
        .env_remove("RACEIQ_DISABLE_IN_APP_UPDATE")
        .env_remove("RACEIQ_TEST_MODE")
        .env_remove("RACEIQ_E2E")
        .env_remove("RACEIQ_DEV_UDP_PORT")
        // Host-to-backend update messages; closing it (EOF) requests a graceful shutdown on every platform.
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Overlay windows are Windows-only; without this flag the backend reports `unsupported`.
    if cfg!(windows) {
        command.env("RACEIQ_DESKTOP_OVERLAYS", "1");
    } else {
        command.env_remove("RACEIQ_DESKTOP_OVERLAYS");
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Unable to start bundled RaceIQ backend: {error}"))?;
    let stdin = child.stdin.take().ok_or("Backend stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("Backend stdout unavailable")?;
    let stderr = child.stderr.take().ok_or("Backend stderr unavailable")?;
    *owned_child = Some(child);
    drop(owned_child);
    *state.stdin.lock().map_err(|_| "Backend lock poisoned")? = Some(stdin);
    send_desktop_prefs(app);
    let (send, receive) = mpsc::channel();
    let reader_app = app.clone();
    let reader_dev_url = dev_url.clone();
    std::thread::spawn(move || {
        let mut ready_seen = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            match serde_json::from_str::<BackendMessage>(&line) {
                Ok(BackendMessage::Ready {
                    protocol_version,
                    url,
                }) => {
                    // A watched backend reports readiness again after each restart.
                    if ready_seen {
                        send_desktop_prefs(&reader_app);
                    }
                    // Overlay windows take their origin only from this validated record.
                    if protocol_version == 1 {
                        if let Ok(addresses) = Addresses::new(&url, reader_dev_url.clone()) {
                            if let Ok(mut origin) = reader_app.state::<Backend>().origin.lock() {
                                *origin = Some(addresses.dashboard);
                            }
                        }
                    }
                    ready_seen = true;
                    let _ = send.send(Startup::Ready(protocol_version, url));
                }
                Ok(BackendMessage::UpdateInstall {
                    protocol_version,
                    version,
                }) => crate::updater::install_requested(&reader_app, protocol_version, version),
                Ok(BackendMessage::UpdateCheck) => crate::updater::check_requested(&reader_app),
                Ok(BackendMessage::DesktopSet {
                    keep_running_when_closed,
                    start_at_login,
                }) => {
                    if let Some(enabled) = keep_running_when_closed {
                        set_keep_running(&reader_app, enabled);
                    }
                    if let Some(enabled) = start_at_login {
                        set_start_at_login(&reader_app, enabled);
                    }
                }
                Ok(BackendMessage::PickFolder { directory }) => pick_folder(&reader_app, directory),
                Ok(BackendMessage::StartupWaiting) => {
                    let _ = send.send(Startup::Waiting);
                }
                Ok(BackendMessage::StartupResumed) => {
                    let _ = send.send(Startup::Resumed);
                }
                Ok(BackendMessage::StartupBlocked(blocked)) => {
                    let _ = send.send(Startup::Blocked(blocked));
                }
                Err(_) if ready_seen && line.starts_with('{') => {
                    if let Some(record) = crate::overlay::parse_record(&line) {
                        crate::overlay::handle_record(&reader_app, record);
                        continue;
                    }
                }
                Err(_) => {
                    if cfg!(debug_assertions) {
                        println!("{line}");
                    }
                }
            }
        }
    });
    let log_path = directory.join("raceiq.log");
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            eprintln!("{line}");
            append_backend_stderr(&log_path, &line);
        }
    });
    let (protocol_version, url) = wait_until_ready(app, &receive)?;
    if protocol_version != 1 {
        return Err("Incompatible backend readiness protocol".into());
    }
    Addresses::new(&url, dev_url)
}

fn wait_until_ready(
    app: &AppHandle,
    receive: &mpsc::Receiver<Startup>,
) -> Result<(u32, String), String> {
    let state = app.state::<Backend>();
    let mut deadline = Instant::now() + READY_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let waiting = state.waiting_for_data.load(Ordering::SeqCst);
        let poll = if waiting { remaining.min(Duration::from_secs(1)) } else { remaining };
        match receive.recv_timeout(poll) {
            Ok(Startup::Ready(protocol_version, url)) => return Ok((protocol_version, url)),
            Ok(Startup::Waiting) => {
                state.waiting_for_data.store(true, Ordering::SeqCst);
                deadline = Instant::now() + DATA_WAIT_TIMEOUT;
                show_startup_wait(app);
            }
            Ok(Startup::Resumed) => {
                state.waiting_for_data.store(false, Ordering::SeqCst);
                deadline = Instant::now() + READY_TIMEOUT;
            }
            Ok(Startup::Blocked(blocked)) => {
                return Err(blocked.message(&crate::i18n::language(app)))
            }
            // Repeated because the first attempt can run before the startup page has loaded.
            Err(mpsc::RecvTimeoutError::Timeout) if waiting && !remaining.is_zero() => {
                show_startup_wait(app)
            }
            Err(error) => {
                return Err(format!(
                    "Backend did not become ready: {error}. See raceiq.log in your data directory."
                ))
            }
        }
    }
}

fn show_startup_wait(app: &AppHandle) {
    let text = crate::i18n::message(&crate::i18n::language(app), "desktop_startup_waiting", &[]);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(format!(
            "document.querySelector('[role=status]')?.replaceChildren({})",
            serde_json::Value::from(text)
        ));
    }
}

/// `bun run dev` serves the dashboard from Vite so the debug host gets hot reload.
fn dev_dashboard_url() -> Result<Option<Url>, String> {
    if !cfg!(debug_assertions) {
        return Ok(None);
    }
    std::env::var("RACEIQ_DESKTOP_DEV_URL")
        .ok()
        .map(|value| validate_url(&value))
        .transpose()
}

fn desktop_dump_game() -> Option<String> {
    std::env::var("RACEIQ_DESKTOP_DUMP_GAME")
        .ok()
        .map(|game| game.trim().to_string())
        .filter(|game| !game.is_empty())
}

fn append_dump_args(command: &mut Command, dump_game: Option<&str>) {
    if let Some(game) = dump_game {
        command.arg(format!("--record={game}")).arg("--dump-only");
    }
}

fn watched_source_backend(dump_mode: bool) -> Command {
    let mut command = Command::new("bun");
    let mut args = vec!["--env-file=.env.development"];
    if !dump_mode {
        args.push("--watch");
    }
    args.extend(["run", "apps/backend/src/index.ts"]);
    command
        .args(args)
        .current_dir(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."));
    if let Ok(onboarding) = std::env::var("RACEIQ_DESKTOP_DEV_ONBOARDING") {
        command.args(["--onboarding", &onboarding]);
    }
    command
}

fn compiled_backend(app: &AppHandle) -> Result<Command, String> {
    let resources = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("backend");
    // Tauri dev can use the existing compiled output. Packaged apps use resources only.
    let executable = if cfg!(windows) { "raceiq.exe" } else { "raceiq" };
    let resources = if cfg!(debug_assertions) && !resources.join(executable).exists() {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../dist")
    } else {
        resources
    };
    let mut command = Command::new(resources.join(executable));
    command.current_dir(&resources);
    Ok(command)
}

/// Writes one JSON line to the backend's stdin, the host-to-backend half of the update protocol.
pub fn send(app: &AppHandle, message: &serde_json::Value) -> Result<(), String> {
    let state = app.state::<Backend>();
    let mut stdin = state.stdin.lock().map_err(|_| "Backend lock poisoned")?;
    let stdin = stdin.as_mut().ok_or("RaceIQ's backend is not running")?;
    writeln!(stdin, "{message}")
        .and_then(|()| stdin.flush())
        .map_err(|error| error.to_string())
}

fn send_desktop_prefs(app: &AppHandle) {
    let keep_running_when_closed = app
        .state::<Backend>()
        .keep_running_when_closed
        .load(Ordering::SeqCst);
    let message = serde_json::json!({
        "type": "raceiq-desktop-prefs",
        "keepRunningWhenClosed": keep_running_when_closed,
        "startAtLogin": crate::login_startup(app),
    });
    if let Err(error) = send(app, &message) {
        eprintln!("Unable to send desktop preferences: {error}");
    }
}

pub fn set_keep_running(app: &AppHandle, enabled: bool) {
    app.state::<Backend>()
        .keep_running_when_closed
        .store(enabled, Ordering::SeqCst);
    if let Err(error) = save_keep_running(app, enabled) {
        eprintln!("Unable to save desktop close preference: {error}");
    }
    send_desktop_prefs(app);
}

pub fn set_start_at_login(app: &AppHandle, enabled: bool) {
    if let Err(error) = crate::set_login_startup(app, enabled) {
        eprintln!("Unable to change start at login: {error}");
    }
    send_desktop_prefs(app);
}

fn pick_folder(app: &AppHandle, directory: String) {
    let mut dialog = app.dialog().file().set_directory(directory);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let app = app.clone();
    dialog.pick_folder(move |folder| {
        let folder = folder.and_then(|folder| folder.into_path().ok());
        let message = serde_json::json!({ "type": "raceiq-folder-picked", "directory": folder });
        if let Err(error) = send(&app, &message) {
            eprintln!("Unable to send the chosen folder: {error}");
        }
    });
}

pub(crate) fn validate_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|error| error.to_string())?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Backend supplied an invalid loopback URL".into());
    }
    Ok(url)
}

pub fn monitor(app: &AppHandle) {
    let mut polls: u32 = 0;
    loop {
        let state = app.state::<Backend>();
        if state.shutdown.is_started() {
            return;
        }
        let exited = state.child.lock().ok().and_then(|mut child| {
            child
                .as_mut()
                .and_then(|child| child.try_wait().ok().flatten())
        });
        if let Some(status) = exited {
            crate::overlay::close_all(app);
            if !app.state::<Backend>().shutdown.is_started() {
                let language = crate::i18n::language(app);
                if let Err(error) = app
                    .notification()
                    .builder()
                    .title(crate::i18n::message(&language, "desktop_crash_notification_title", &[]))
                    .body(crate::i18n::message(&language, "desktop_crash_notification_body", &[]))
                    .show()
                {
                    eprintln!("Unable to show crash notification: {error}");
                }
                let status = status.to_string();
                report_failure(app, &crate::i18n::message(&language, "desktop_crash_dialog_message", &[("status", &status)]));
            }
            return;
        }
        polls = polls.wrapping_add(1);
        if polls % crate::page_recovery::CHECK_EVERY_POLLS == 0 {
            crate::page_recovery::reload_failed_pages(app);
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

pub fn report_failure(app: &AppHandle, message: &str) {
    if app.state::<Backend>().shutdown.is_started() {
        return;
    }
    eprintln!("RaceIQ could not continue: {message}");
    let language = crate::i18n::language(app);
    app.dialog()
        .message(message)
        .title(crate::i18n::message(&language, "desktop_failure_dialog_title", &[]))
        .blocking_show();
    app.exit(1);
}

pub fn stop(app: &AppHandle) -> Result<(), String> {
    app.state::<Backend>()
        .stdin
        .lock()
        .map_err(|_| "Backend lock poisoned")?
        .take();
    let child = app
        .state::<Backend>()
        .child
        .lock()
        .map_err(|_| "Backend lock poisoned")?
        .take();
    if let Some(mut child) = child {
        if child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_some()
        {
            // Whoever saw it exit has already reported why; nothing is left to shut down.
            return Ok(());
        }
        if app.state::<Backend>().waiting_for_data.load(Ordering::SeqCst) {
            // This backend has not opened any data, and it reads no shutdown request while it waits.
            child.kill().map_err(|error| error.to_string())?;
            child.wait().map_err(|error| error.to_string())?;
            return Ok(());
        }
        // Windows has no SIGTERM: dropping stdin above (EOF) already requested shutdown.
        #[cfg(unix)]
        request_graceful_exit(&child)?;
        let status = if app.state::<Backend>().watched.load(Ordering::SeqCst) {
            match wait_for_watched_exit(&mut child)? {
                Some(status) => status,
                None => return Ok(()),
            }
        } else {
            child.wait().map_err(|error| error.to_string())?
        };
        if !status.success() {
            return Err(format!("Backend exited with {status}"));
        }
    }
    Ok(())
}

/// Dev only: edits during the graceful drain make `bun --watch` boot the backend again, so the host
/// would wait forever and silently ignore overlay records while it does.
fn wait_for_watched_exit(child: &mut Child) -> Result<Option<std::process::ExitStatus>, String> {
    let deadline = Instant::now() + WATCHED_SHUTDOWN_GRACE;
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            return Ok(Some(status));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    eprintln!("RaceIQ: watched dev backend still running after {WATCHED_SHUTDOWN_GRACE:?}; terminating it");
    #[cfg(windows)]
    let _ = Command::new("taskkill")
        .args(["/PID", &child.id().to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000)
        .status();
    #[cfg(not(windows))]
    let _ = child.kill();
    child.wait().map_err(|error| error.to_string())?;
    Ok(None)
}

// The backend's logger writes only to stdout and raceiq.log, so stderr carries what it
// cannot log itself, such as Bun crash reports. A GUI app has no console to show it.
// Open per line: a held handle would block the backend's log rotation rename on Windows.
fn append_backend_stderr(log_path: &Path, line: &str) {
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        let _ = writeln!(file, "ERROR [raceiq] [Backend/stderr] {line}");
    }
}

#[cfg(unix)]
fn request_graceful_exit(child: &Child) -> Result<(), String> {
    // SIGTERM lets Bun flush captures and drain workers. Never hard-kill recording work.
    let result = unsafe { libc::kill(child.id() as i32, libc::SIGTERM) };
    if result != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Addresses, Url, append_backend_stderr, append_dump_args, reserve_server_port, validate_url, watched_source_backend, BackendMessage, StartupBlocked};

    #[test]
    fn appends_backend_stderr_after_existing_log_lines() {
        let dir = std::env::temp_dir().join(format!("raceiq-stderr-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let log = dir.join("raceiq.log");
        std::fs::write(&log, "INFO [raceiq] [UDP] Listener stopped\n").expect("seed log");
        append_backend_stderr(&log, "panic(main thread): Segmentation fault");
        let text = std::fs::read_to_string(&log).expect("read log");
        std::fs::remove_dir_all(&dir).expect("cleanup");
        assert_eq!(
            text,
            "INFO [raceiq] [UDP] Listener stopped\nERROR [raceiq] [Backend/stderr] panic(main thread): Segmentation fault\n"
        );
    }

    #[test]
    fn parses_the_desktop_set_record() {
        let message: BackendMessage =
            serde_json::from_str(r#"{"type":"raceiq-desktop-set","keepRunningWhenClosed":true}"#)
                .expect("record parses");
        assert!(matches!(
            message,
            BackendMessage::DesktopSet {
                keep_running_when_closed: Some(true),
                start_at_login: None,
            }
        ));
    }

    #[test]
    fn explains_who_holds_the_data_directory() {
        let blocked = |line: &str| -> StartupBlocked {
            match serde_json::from_str(line).expect("record parses") {
                BackendMessage::StartupBlocked(blocked) => blocked,
                _ => panic!("unexpected record"),
            }
        };
        let known = blocked(
            r#"{"type":"raceiq-startup-blocked","reason":"in-use","folder":"D:\\data","owner":"C:\\dev\\raceiq","pid":42}"#,
        )
        .message("en");
        assert!(known.contains(r"C:\dev\raceiq") && known.contains("42"), "{known}");
        let unknown = blocked(
            r#"{"type":"raceiq-startup-blocked","reason":"in-use","folder":"D:\\data","owner":null,"pid":null}"#,
        )
        .message("en");
        assert!(unknown.contains(r"D:\data"), "{unknown}");
        let timeout = blocked(
            r#"{"type":"raceiq-startup-blocked","reason":"timeout","folder":"D:\\data","owner":"x","pid":42}"#,
        )
        .message("en");
        assert!(timeout.contains("previous RaceIQ session"), "{timeout}");
    }

    #[test]
    fn reserves_concrete_ephemeral_port_for_backend() {
        let (listener, port) = reserve_server_port(None).expect("local port available");
        assert_ne!(port, 0);
        assert_eq!(
            listener.local_addr().expect("listener address").port(),
            port
        );
    }

    #[test]
    fn dump_mode_disables_watch_and_passes_record_args() {
        let dump_args: Vec<String> = watched_source_backend(true)
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(!dump_args.iter().any(|arg| arg == "--watch"));
        assert!(!dump_args.iter().any(|arg| arg == "--dump-only"));
        let mut command = std::process::Command::new("bun");
        append_dump_args(&mut command, Some("lmu"));
        let recorded_args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert_eq!(recorded_args.iter().filter(|arg| *arg == "--record=lmu").count(), 1);
        assert_eq!(recorded_args.iter().filter(|arg| *arg == "--dump-only").count(), 1);
        let normal_args: Vec<String> = watched_source_backend(false)
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(normal_args.iter().any(|arg| arg == "--watch"));
        let mut normal_command = std::process::Command::new("bun");
        append_dump_args(&mut normal_command, None);
        assert!(!normal_command
            .get_args()
            .any(|arg| arg == "--dump-only"));
    }

    #[test]
    fn keeps_the_backend_address_when_vite_serves_the_dashboard() {
        let vite = Url::parse("http://127.0.0.1:5173/").expect("url");
        let dev = Addresses::new("http://127.0.0.1:3132", Some(vite.clone())).expect("dev");
        assert_eq!(dev.dashboard, vite);
        assert_eq!(dev.backend.port(), Some(3132));
        let packaged = Addresses::new("http://127.0.0.1:3132", None).expect("packaged");
        assert_eq!(packaged.dashboard, packaged.backend);
    }

    #[test]
    fn accepts_only_the_owned_loopback_http_origin() {
        assert!(validate_url("http://127.0.0.1:3132").is_ok());
        for url in [
            "https://127.0.0.1:3132",
            "http://localhost:3132",
            "http://0.0.0.0:3132",
            "http://example.com:3132",
            "http://127.0.0.1",
            "http://user@127.0.0.1:3132",
            "http://127.0.0.1:3132/path",
            "http://127.0.0.1:3132?x=1",
        ] {
            assert!(validate_url(url).is_err(), "accepted {url}");
        }
    }
}
