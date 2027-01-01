//! Talks to the backend.

use super::layout::{Areas, Game, Region};
use super::read::Read;
use minreq::{Method, Response};
use serde::Deserialize;
use serde::Serialize;
use tauri::Url;

/// Longer than the 2 seconds for which the backend may hold a config request.
const TIMEOUT_SECONDS: u64 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    Unsupported,
    CaptureFailed,
    WindowNotFound,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub game_id: Option<Game>,
    pub capture: bool,
    /// Changes when the backend wants a check at once.
    pub read_request: u64,
    pub region: Option<Region>,
    pub lap_region: Option<Region>,
    pub tire_region: Option<Region>,
    pub edit: Option<EditRequest>,
}

/// Asks for the editor that places the board's region on the running game.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditRequest {
    pub edit_id: String,
    pub game_id: Game,
    /// The saved one, if any.
    pub region: Option<Region>,
    pub lap_region: Option<Region>,
    pub tire_region: Option<Region>,
    pub labels: Labels,
}

/// The editor's texts in the driver's language.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Labels {
    pub help: String,
    pub testing: String,
    pub test_empty: String,
    pub test_error: String,
    pub reset: String,
    pub cancel: String,
    pub save: String,
    pub save_error: String,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum EditReport {
    Open,
    #[serde(rename_all = "camelCase")]
    Saved {
        region: Region,
        #[serde(skip_serializing_if = "Option::is_none")]
        lap_region: Option<Region>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tire_region: Option<Region>,
    },
    Cancelled,
    Failed {
        problem: Problem,
    },
}

impl EditReport {
    pub fn saved(areas: Areas) -> Self {
        let [lap_region, tire_region] = areas.hud;
        Self::Saved {
            region: areas.board,
            lap_region,
            tire_region,
        }
    }
}

#[derive(Clone)]
pub struct Client {
    backend: Url,
}

impl Client {
    pub fn new(backend_url: &Url) -> Self {
        Self {
            backend: backend_url.clone(),
        }
    }

    /// Returns the answer whatever its status is.
    fn request(&self, method: Method, path: &str, body: Vec<u8>) -> Result<Response, String> {
        let url = self
            .backend
            .join(&format!("/api/live/screen-standings/{path}"))
            .map_err(|error| error.to_string())?;
        minreq::Request::new(method, url.as_str())
            .with_header("Origin", self.backend.origin().ascii_serialization())
            .with_header("Content-Type", "application/json")
            .with_body(body)
            .with_timeout(TIMEOUT_SECONDS)
            .send()
            .map_err(|error| error.to_string())
    }

    fn send(&self, method: Method, path: &str, body: Vec<u8>) -> Result<Response, String> {
        accepted(self.request(method, path, body)?, path)
    }

    fn send_json(
        &self,
        method: Method,
        path: &str,
        body: &impl Serialize,
    ) -> Result<Response, String> {
        self.send(method, path, json(body)?)
    }

    pub fn put_problem(&self, problem: Option<Problem>) -> Result<(), String> {
        self.send_json(
            Method::Put,
            "problem",
            &serde_json::json!({ "problem": problem }),
        )
        .map(drop)
    }

    /// With `after`, the backend holds the answer until something changed, for at most 2 seconds.
    pub fn config(&self, after: Option<u64>) -> Result<Config, String> {
        let path = after.map_or("config".to_owned(), |after| format!("config?after={after}"));
        let response = self.send(Method::Get, &path, Vec::new())?;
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

    /// Returns whether the backend still wants this edit.
    pub fn put_edit(&self, edit_id: &str, report: &EditReport) -> Result<bool, String> {
        const NOT_FOUND: u16 = 404;
        let path = format!("edit/{edit_id}");
        let response = self.request(Method::Put, &path, json(report)?)?;
        if response.status_code == NOT_FOUND {
            return Ok(false);
        }
        accepted(response, &path).map(|_| true)
    }
}

fn json(body: &impl Serialize) -> Result<Vec<u8>, String> {
    serde_json::to_vec(body).map_err(|error| error.to_string())
}

fn accepted(response: Response, path: &str) -> Result<Response, String> {
    if (200..300).contains(&response.status_code) {
        Ok(response)
    } else {
        Err(format!(
            "the backend answered {} to {path}",
            response.status_code
        ))
    }
}
