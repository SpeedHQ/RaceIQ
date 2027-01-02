//! Reads the backend's audio stream. Wire format: docs/plans/radio-audio-stream-contract.md.

use super::output::Event;
use super::render::{Shared, PACKET_BYTES, SAMPLE_RATE};
use crate::backend::Addresses;
use std::io::{self, ErrorKind, Read, Write};
use std::net::TcpStream;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Url;
use tungstenite::{Error, HandshakeError, Message, WebSocket};

const PROTOCOL_VERSION: u64 = 1;
const POLL: Duration = Duration::from_millis(100);
const MAIN_TIMEOUT: Duration = Duration::from_secs(5);
const DIRECT_TIMEOUT: Duration = Duration::from_secs(1);
const FIRST_RETRY: Duration = Duration::from_millis(250);
const LAST_RETRY: Duration = Duration::from_secs(5);

/// Vite's proxy hides that the player runs on this PC, so a backend with a sign-in refuses it there.
pub fn main_url(addresses: &Addresses) -> Url {
    audio_url(&addresses.backend, "/api/live-engineer/audio")
}

fn direct_url(main_url: &Url, port: u16) -> Url {
    let mut url = audio_url(main_url, "/audio");
    let _ = url.set_port(Some(port));
    url
}

fn audio_url(base: &Url, path: &str) -> Url {
    let mut url = base.clone();
    let _ = url.set_scheme("ws");
    url.set_path(path);
    url.set_query(Some("client=desktop"));
    url.set_fragment(None);
    url
}

/// Reports an elapsed read timeout as `WouldBlock` everywhere; Windows calls it `TimedOut`, which
/// tungstenite would treat as a broken connection.
struct PolledStream(TcpStream);

fn as_would_block(error: io::Error) -> io::Error {
    if error.kind() == ErrorKind::TimedOut {
        ErrorKind::WouldBlock.into()
    } else {
        error
    }
}

impl Read for PolledStream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.0.read(buffer).map_err(as_would_block)
    }
}

impl Write for PolledStream {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.0.write(buffer).map_err(as_would_block)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

type Socket = WebSocket<PolledStream>;

fn connect(url: &Url, deadline: Instant, shared: &Shared) -> Result<Socket, String> {
    let stream = open_stream(url, deadline).map_err(|error| error.to_string())?;
    let mut attempt = tungstenite::client(url.as_str(), PolledStream(stream));
    loop {
        match attempt {
            Ok((socket, _)) => return Ok(socket),
            Err(HandshakeError::Failure(error)) => return Err(error.to_string()),
            Err(HandshakeError::Interrupted(_)) if shared.is_stopped() => {
                return Err("stopped".into())
            }
            Err(HandshakeError::Interrupted(_)) if Instant::now() >= deadline => {
                return Err("WebSocket handshake timed out".into())
            }
            Err(HandshakeError::Interrupted(pending)) => attempt = pending.handshake(),
        }
    }
}

fn open_stream(url: &Url, deadline: Instant) -> io::Result<TcpStream> {
    let mut failure = io::Error::from(ErrorKind::AddrNotAvailable);
    for address in url.socket_addrs(|| None)? {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match TcpStream::connect_timeout(&address, remaining) {
            Ok(stream) => {
                stream.set_nodelay(true)?;
                stream.set_read_timeout(Some(POLL))?;
                stream.set_write_timeout(Some(POLL))?;
                return Ok(stream);
            }
            Err(error) => failure = error,
        }
    }
    Err(failure)
}

fn close(mut socket: Socket) {
    let _ = socket.close(None);
    let _ = socket.flush();
}

#[derive(Debug, PartialEq)]
enum ServerMessage {
    Endpoint { port: Option<u16> },
    Format,
    Unsupported,
    Other,
}

fn parse(text: &str) -> ServerMessage {
    let Ok(message) = serde_json::from_str::<serde_json::Value>(text) else {
        return ServerMessage::Other;
    };
    let is_endpoint = message["type"] == "audio-endpoint";
    if !is_endpoint && message["type"] != "audio-format" {
        return ServerMessage::Other;
    }
    if message["protocolVersion"] != PROTOCOL_VERSION {
        return ServerMessage::Unsupported;
    }
    if is_endpoint {
        let port = message["port"].as_u64().and_then(|port| u16::try_from(port).ok());
        return ServerMessage::Endpoint { port };
    }
    if message["sampleRate"] == SAMPLE_RATE
        && message["channels"] == 2
        && message["encoding"] == "s16le"
        && message["packetMs"] == 20
    {
        ServerMessage::Format
    } else {
        ServerMessage::Unsupported
    }
}

enum Ended {
    Stopped,
    Unsupported(String),
    Lost { reason: String, had_format: bool },
}

fn send_ready(socket: &mut Socket, ready: bool) -> Result<(), String> {
    let message = serde_json::json!({ "type": "audio-ready", "ready": ready });
    match socket.send(Message::text(message.to_string())) {
        // The message stays queued and leaves with the next read or write.
        Err(Error::Io(error)) if error.kind() == ErrorKind::WouldBlock => Ok(()),
        result => result.map_err(|error| error.to_string()),
    }
}

/// Connects to the direct socket and waits until it has announced the stream.
fn open_direct(url: &Url, shared: &Shared) -> Result<Socket, String> {
    let deadline = Instant::now() + DIRECT_TIMEOUT;
    let mut socket = connect(url, deadline, shared)?;
    while !shared.is_stopped() && Instant::now() < deadline {
        match socket.read() {
            Ok(Message::Text(text)) => match parse(text.as_str()) {
                ServerMessage::Format => return Ok(socket),
                ServerMessage::Unsupported => {
                    let reason = format!("unsupported audio stream: {}", text.as_str());
                    close(socket);
                    return Err(reason);
                }
                ServerMessage::Endpoint { .. } | ServerMessage::Other => {}
            },
            Ok(_) => {}
            Err(Error::Io(error)) if error.kind() == ErrorKind::WouldBlock => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    close(socket);
    Err("no audio format received in time".into())
}

type DirectAttempt = Receiver<Result<Socket, String>>;

/// Runs beside the main socket, which keeps playing until the direct one can take over.
fn try_direct(main_url: &Url, port: u16, shared: &Arc<Shared>) -> DirectAttempt {
    let (result, attempt) = channel();
    let (url, shared) = (direct_url(main_url, port), shared.clone());
    std::thread::spawn(move || {
        let _ = result.send(open_direct(&url, &shared));
    });
    attempt
}

fn stream(main_url: &Url, shared: &Arc<Shared>, events: &Sender<Event>) -> Ended {
    let mut socket = match connect(main_url, Instant::now() + MAIN_TIMEOUT, shared) {
        Ok(socket) => socket,
        Err(reason) => return Ended::Lost { reason, had_format: false },
    };
    let mut had_format = false;
    let mut reported_ready = None;
    let mut offered_direct = false;
    let mut direct_attempt: Option<DirectAttempt> = None;
    loop {
        if shared.is_stopped() {
            close(socket);
            return Ended::Stopped;
        }
        let ready = shared.is_ready();
        if let Some(result) = direct_attempt.as_ref().and_then(|attempt| attempt.try_recv().ok()) {
            direct_attempt = None;
            match result {
                Ok(mut direct) => {
                    // Ready on the direct socket first, so the backend always has a ready client.
                    let sent = send_ready(&mut direct, ready);
                    close(std::mem::replace(&mut socket, direct));
                    had_format = true;
                    if let Err(reason) = sent {
                        return Ended::Lost { reason, had_format };
                    }
                    reported_ready = Some(ready);
                }
                Err(reason) => {
                    eprintln!("RaceIQ radio: staying on the main audio socket: {reason}");
                }
            }
        }
        if had_format && reported_ready != Some(ready) {
            if let Err(reason) = send_ready(&mut socket, ready) {
                return Ended::Lost { reason, had_format };
            }
            reported_ready = Some(ready);
        }
        let message = match socket.read() {
            Ok(message) => message,
            Err(Error::Io(error)) if error.kind() == ErrorKind::WouldBlock => continue,
            Err(error) => return Ended::Lost { reason: error.to_string(), had_format },
        };
        match message {
            Message::Binary(packet) if had_format && packet.len() == PACKET_BYTES => {
                shared.push(&packet);
                if shared.paused.swap(false, Ordering::SeqCst) {
                    let _ = events.send(Event::Wake);
                }
            }
            Message::Text(text) => match parse(text.as_str()) {
                ServerMessage::Endpoint { port: Some(port) } if !offered_direct => {
                    offered_direct = true;
                    direct_attempt = Some(try_direct(main_url, port, shared));
                }
                ServerMessage::Format => had_format = true,
                ServerMessage::Unsupported => {
                    close(socket);
                    return Ended::Unsupported(text.as_str().to_owned());
                }
                ServerMessage::Endpoint { .. } | ServerMessage::Other => {}
            },
            _ => {}
        }
    }
}

pub fn run(main_url: &Url, shared: &Arc<Shared>, events: &Sender<Event>) {
    let mut retry = FIRST_RETRY;
    let mut last_reason = None;
    while !shared.is_stopped() {
        match stream(main_url, shared, events) {
            Ended::Stopped => break,
            Ended::Unsupported(message) => {
                eprintln!("RaceIQ radio: unsupported audio stream, giving up: {message}");
                break;
            }
            Ended::Lost { reason, had_format } => {
                if had_format {
                    retry = FIRST_RETRY;
                    last_reason = None;
                }
                if !shared.is_stopped() && last_reason.as_ref() != Some(&reason) {
                    eprintln!("RaceIQ radio: audio connection lost, retrying: {reason}");
                    last_reason = Some(reason);
                }
                wait(retry, shared);
                retry = next_retry(retry);
            }
        }
    }
    let _ = events.send(Event::Stop);
}

fn next_retry(retry: Duration) -> Duration {
    (retry * 2).min(LAST_RETRY)
}

fn wait(duration: Duration, shared: &Shared) {
    let deadline = Instant::now() + duration;
    while !shared.is_stopped() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return;
        }
        std::thread::park_timeout(remaining);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_use_the_backend_instead_of_vite_and_name_the_client() {
        let base = Url::parse("http://127.0.0.1:3117/live?x=1#h").unwrap();
        let vite = Url::parse("http://127.0.0.1:5173/").unwrap();
        let main = main_url(&Addresses { dashboard: vite, backend: base });
        assert_eq!(main.as_str(), "ws://127.0.0.1:3117/api/live-engineer/audio?client=desktop");
        assert_eq!(direct_url(&main, 53140).as_str(), "ws://127.0.0.1:53140/audio?client=desktop");
    }

    #[test]
    fn retry_delay_grows_to_five_seconds() {
        let delays: Vec<_> = std::iter::successors(Some(FIRST_RETRY), |retry| Some(next_retry(*retry)))
            .take(7)
            .map(|delay| delay.as_millis())
            .collect();
        assert_eq!(delays, [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]);
    }

    #[test]
    fn only_the_contract_format_is_accepted() {
        let format = r#"{"type":"audio-format","protocolVersion":1,"sampleRate":48000,"channels":2,"encoding":"s16le","packetMs":20}"#;
        assert_eq!(parse(format), ServerMessage::Format);
        assert_eq!(parse(&format.replace("Version\":1", "Version\":2")), ServerMessage::Unsupported);
        assert_eq!(parse(&format.replace("48000", "44100")), ServerMessage::Unsupported);
        assert_eq!(
            parse(r#"{"type":"audio-endpoint","protocolVersion":1,"port":null}"#),
            ServerMessage::Endpoint { port: None }
        );
        assert_eq!(parse(r#"{"type":"something-new","protocolVersion":9}"#), ServerMessage::Other);
        assert_eq!(parse("not json"), ServerMessage::Other);
    }
}
