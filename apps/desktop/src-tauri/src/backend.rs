use serde::Deserialize;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{atomic::AtomicBool, mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct Backend {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    pub shutdown: crate::shutdown::Shutdown,
    pub keep_running_when_closed: AtomicBool,
}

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
    #[serde(rename = "raceiq-update-status", rename_all = "camelCase")]
    UpdateStatus {
        update_available: bool,
        error: Option<String>,
    },
}

fn legacy_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let root = if cfg!(windows) {
        app.path().data_dir()
    } else {
        app.path().home_dir()
    };
    Ok(root.map_err(|error| error.to_string())?.join("RaceIQ"))
}

fn data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let legacy = legacy_data_directory(app)?;
    let path = match std::env::var_os("RACEIQ_DESKTOP_DATA_DIR") {
        Some(value) => PathBuf::from(value),
        None if legacy.join("app.db").exists() => legacy,
        None => app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?
            .join("RaceIQ"),
    };
    if !path.is_absolute() {
        return Err("RaceIQ data directory must be absolute".into());
    }
    std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    Ok(path)
}

pub fn start(app: &AppHandle) -> Result<Url, String> {
    let directory = data_directory(app)?;
    let resources = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("backend");
    // Tauri dev can use the existing compiled output. Packaged apps use resources only.
    let backend_name = if cfg!(windows) { "raceiq.exe" } else { "raceiq" };
    let resources = if cfg!(debug_assertions) && !resources.join(backend_name).exists() {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../dist")
    } else {
        resources
    };
    let state = app.state::<Backend>();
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
    let mut command = Command::new(resources.join(backend_name));
    command
        .current_dir(&resources)
        .env("RACEIQ_DESKTOP", "1")
        .env("DATA_DIR", directory)
        .env("SERVER_PORT", server_port.to_string())
        .env_remove("RACEIQ_DISABLE_IN_APP_UPDATE")
        .env_remove("RACEIQ_TEST_MODE")
        .env_remove("RACEIQ_E2E")
        .env_remove("RACEIQ_DEV_UDP_PORT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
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
    let (send, receive) = mpsc::channel();
    let handle = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            eprintln!("{line}");
            match serde_json::from_str::<BackendMessage>(&line) {
                Ok(BackendMessage::Ready {
                    protocol_version,
                    url,
                }) => {
                    let _ = send.send((protocol_version, url));
                }
                Ok(BackendMessage::UpdateInstall {
                    protocol_version,
                    version,
                }) => crate::updater::install_requested(&handle, protocol_version, version),
                Ok(BackendMessage::UpdateStatus {
                    update_available,
                    error,
                }) => crate::updater::check_finished(&handle, update_available, error),
                Err(_) => {}
            }
            eprintln!("{line}");
        }
    });
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            eprintln!("{line}");
        }
    });
    let (protocol_version, url) =
        receive
            .recv_timeout(Duration::from_secs(60))
            .map_err(|error| {
                format!(
                    "Backend did not become ready: {error}. See raceiq.log in your data directory."
                )
            })?;
    if protocol_version != 1 {
        return Err("Incompatible backend readiness protocol".into());
    }
    validate_url(&url)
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

fn validate_url(value: &str) -> Result<Url, String> {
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
            report_failure(app, &format!("Telemetry backend stopped unexpectedly ({status}). Restart RaceIQ; your saved recordings remain in its data directory."));
            return;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

pub fn report_failure(app: &AppHandle, message: &str) {
    if app.state::<Backend>().shutdown.is_started() {
        return;
    }
    app.dialog()
        .message(message)
        .title("RaceIQ could not continue")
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
            .is_none()
        {
            // Graceful stop lets Bun flush captures and drain workers. Never hard-kill recording work early.
            #[cfg(unix)]
            {
                let result = unsafe { libc::kill(child.id() as i32, libc::SIGTERM) };
                if result != 0 {
                    return Err(std::io::Error::last_os_error().to_string());
                }
            }
            // Windows has no SIGTERM: the stdin drop above makes the backend shut down.
            #[cfg(windows)]
            {
                let deadline = std::time::Instant::now() + Duration::from_secs(30);
                while child
                    .try_wait()
                    .map_err(|error| error.to_string())?
                    .is_none()
                {
                    if std::time::Instant::now() >= deadline {
                        child.kill().map_err(|error| error.to_string())?;
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }
        let status = child.wait().map_err(|error| error.to_string())?;
        if !status.success() {
            return Err(format!("Backend exited with {status}"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{reserve_server_port, validate_url};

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
