//! Talks to the backend.

#[cfg(any(windows, test))]
use super::layout::{Game, Region};
#[cfg(any(windows, test))]
use super::read::Read;
use minreq::{Method, Response};
#[cfg(any(windows, test))]
use serde::Deserialize;
use serde::Serialize;
use tauri::Url;

/// Longer than the 2 seconds for which the backend may hold a config request.
const TIMEOUT_SECONDS: u64 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    #[cfg_attr(windows, allow(dead_code))]
    Unsupported,
    #[cfg(any(windows, test))]
    CaptureFailed,
    #[cfg(any(windows, test))]
    WindowNotFound,
}

#[cfg(any(windows, test))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub game_id: Option<Game>,
    pub capture: bool,
    /// Changes when the backend wants a check at once.
    pub read_request: u64,
    pub region: Option<Region>,
    pub snapshot: Option<SnapshotRequest>,
    pub test: Option<TestRequest>,
}

#[cfg(any(windows, test))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRequest {
    pub request_id: String,
    pub game_id: Game,
}

#[cfg(any(windows, test))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRequest {
    pub test_id: String,
    pub request_id: String,
    pub game_id: Game,
    pub region: Region,
}

#[derive(Clone)]
pub struct Client {
    backend: Url,
}

impl Client {
    pub fn new(backend_url: &Url) -> Self {
        Self { backend: backend_url.clone() }
    }

    fn send(&self, method: Method, path: &str, content_type: &str, body: Vec<u8>) -> Result<Response, String> {
        let url =
            self.backend.join(&format!("/api/live/screen-standings/{path}")).map_err(|error| error.to_string())?;
        let response = minreq::Request::new(method, url.as_str())
            .with_header("Origin", self.backend.origin().ascii_serialization())
            .with_header("Content-Type", content_type)
            .with_body(body)
            .with_timeout(TIMEOUT_SECONDS)
            .send()
            .map_err(|error| error.to_string())?;
        if (200..300).contains(&response.status_code) {
            Ok(response)
        } else {
            Err(format!("the backend answered {} to {path}", response.status_code))
        }
    }

    fn send_json(&self, method: Method, path: &str, body: &impl Serialize) -> Result<Response, String> {
        let body = serde_json::to_vec(body).map_err(|error| error.to_string())?;
        self.send(method, path, "application/json", body)
    }

    pub fn put_problem(&self, problem: Option<Problem>) -> Result<(), String> {
        self.send_json(Method::Put, "problem", &serde_json::json!({ "problem": problem })).map(drop)
    }
}

#[cfg(any(windows, test))]
impl Client {
    /// With `after`, the backend holds the answer until something changed, for at most 2 seconds.
    pub fn config(&self, after: Option<u64>) -> Result<Config, String> {
        let path = after.map_or("config".to_owned(), |after| format!("config?after={after}"));
        let response = self.send(Method::Get, &path, "application/json", Vec::new())?;
        serde_json::from_slice(response.as_bytes()).map_err(|error| error.to_string())
    }

    /// Returns whether the backend still wants reads.
    pub fn post_read(&self, read: &Read) -> Result<bool, String> {
        #[derive(Deserialize)]
        struct Reply {
            capture: bool,
        }
        let response = self.send_json(Method::Post, "reads", read)?;
        serde_json::from_slice::<Reply>(response.as_bytes())
            .map(|reply| reply.capture)
            .map_err(|error| error.to_string())
    }

    pub fn put_snapshot(&self, request_id: &str, png: Vec<u8>) -> Result<(), String> {
        self.send(Method::Put, &format!("snapshot/{request_id}"), "image/png", png).map(drop)
    }

    pub fn put_test(&self, test_id: &str, read: &Read) -> Result<(), String> {
        self.send_json(Method::Put, &format!("tests/{test_id}"), read).map(drop)
    }
}
