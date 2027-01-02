use super::client::main_url;
use super::output::{FailureSignal, Output, Timing};
use super::render::{Renderer, Shared, PACKET_BYTES};
use super::Player;
use crate::backend::Addresses;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{sleep, spawn, JoinHandle};
use std::time::{Duration, Instant};
use tauri::Url;
use tungstenite::handshake::server::{Request, Response};
use tungstenite::{Message, WebSocket};

const LIMIT: Duration = Duration::from_secs(5);
const FORMAT: &str = r#"{"type":"audio-format","protocolVersion":1,"sampleRate":48000,"channels":2,"encoding":"s16le","packetMs":20}"#;
const TIMING: Timing =
    Timing { device_check: Duration::from_millis(100), pause_after: Duration::from_secs(60) };

struct Recorder {
    rate: u32,
    channels: u16,
    device: Mutex<Option<String>>,
    samples: Mutex<Vec<f32>>,
    failure: Mutex<Option<FailureSignal>>,
    opened: AtomicUsize,
    playing: AtomicBool,
}

impl Recorder {
    fn new(rate: u32, channels: u16) -> Arc<Self> {
        Arc::new(Self {
            rate,
            channels,
            device: Mutex::new(Some("speakers".into())),
            samples: Mutex::default(),
            failure: Mutex::default(),
            opened: AtomicUsize::new(0),
            playing: AtomicBool::new(false),
        })
    }

    fn set_device(&self, device: Option<&str>) {
        *self.device.lock().unwrap() = device.map(str::to_owned);
    }

    fn heard_audio(&self) -> bool {
        self.samples.lock().unwrap().iter().any(|sample| sample.abs() > 0.01)
    }

    fn output(self: &Arc<Self>) -> RecordingOutput {
        RecordingOutput { recorder: self.clone(), pump: None }
    }

    fn play_from(self: &Arc<Self>, addresses: &Addresses, timing: Timing) -> Player {
        let recorder = self.clone();
        Player::start(addresses, timing, move || recorder.output()).unwrap()
    }
}

/// Stands in for a sound card: pulls 10 ms blocks in real time and keeps them.
struct RecordingOutput {
    recorder: Arc<Recorder>,
    pump: Option<(Arc<AtomicBool>, JoinHandle<()>)>,
}

impl Output for RecordingOutput {
    fn default_device(&mut self) -> Option<String> {
        self.recorder.device.lock().unwrap().clone()
    }

    fn open(&mut self, shared: Arc<Shared>, failure: FailureSignal) -> Result<(), String> {
        let recorder = self.recorder.clone();
        let mut renderer = Renderer::new(shared, recorder.rate, recorder.channels)?;
        *recorder.failure.lock().unwrap() = Some(failure);
        recorder.opened.fetch_add(1, Ordering::SeqCst);
        recorder.playing.store(true, Ordering::SeqCst);
        let stopped = Arc::new(AtomicBool::new(false));
        let pump = spawn({
            let stopped = stopped.clone();
            move || {
                let mut block = vec![0.0_f32; recorder.rate as usize / 100 * usize::from(recorder.channels)];
                let mut due = Instant::now();
                while !stopped.load(Ordering::SeqCst) {
                    if !recorder.playing.load(Ordering::SeqCst) {
                        due = Instant::now();
                    } else if Instant::now() >= due {
                        renderer.render(&mut block);
                        recorder.samples.lock().unwrap().extend_from_slice(&block);
                        due += Duration::from_millis(10);
                        continue;
                    }
                    sleep(Duration::from_millis(2));
                }
            }
        });
        self.pump = Some((stopped, pump));
        Ok(())
    }

    fn set_playing(&mut self, playing: bool) -> Result<(), String> {
        self.recorder.playing.store(playing, Ordering::SeqCst);
        Ok(())
    }

    fn close(&mut self) {
        if let Some((stopped, pump)) = self.pump.take() {
            stopped.store(true, Ordering::SeqCst);
            pump.join().unwrap();
        }
    }
}

struct Peer {
    socket: WebSocket<TcpStream>,
    target: String,
    has_origin: bool,
}

struct Server(TcpListener);

impl Server {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        Self(listener)
    }

    fn port(&self) -> u16 {
        self.0.local_addr().unwrap().port()
    }

    fn addresses(&self) -> Addresses {
        served_by(Url::parse(&format!("http://127.0.0.1:{}/", self.port())).unwrap())
    }

    fn try_accept(&self, limit: Duration) -> Option<Peer> {
        let deadline = Instant::now() + limit;
        let stream = loop {
            if let Ok((stream, _)) = self.0.accept() {
                break stream;
            }
            if Instant::now() >= deadline {
                return None;
            }
            sleep(Duration::from_millis(5));
        };
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(LIMIT)).unwrap();
        let (mut target, mut has_origin) = (String::new(), false);
        #[allow(clippy::result_large_err)]
        let inspect = |request: &Request, response: Response| {
            target = request.uri().to_string();
            has_origin = request.headers().contains_key("origin");
            Ok(response)
        };
        let socket = tungstenite::accept_hdr(stream, inspect).unwrap();
        Some(Peer { socket, target, has_origin })
    }

    fn accept(&self) -> Peer {
        self.try_accept(LIMIT).expect("the player did not connect")
    }

    fn accept_with_format(&self) -> Peer {
        let mut peer = self.accept();
        peer.send_endpoint(None);
        peer.send_text(FORMAT);
        peer
    }
}

impl Peer {
    fn send_text(&mut self, text: &str) {
        self.socket.send(Message::text(text)).unwrap();
    }

    fn send_endpoint(&mut self, port: Option<u16>) {
        let message =
            serde_json::json!({ "type": "audio-endpoint", "protocolVersion": 1, "port": port });
        self.send_text(&message.to_string());
    }

    fn expect_ready(&mut self, expected: bool) {
        let expected = serde_json::json!({ "type": "audio-ready", "ready": expected });
        let deadline = Instant::now() + LIMIT;
        while Instant::now() < deadline {
            if let Message::Text(text) = self.socket.read().unwrap() {
                let message: serde_json::Value = serde_json::from_str(text.as_str()).unwrap();
                assert_eq!(message["type"], "audio-ready");
                if message == expected {
                    return;
                }
            }
        }
        panic!("the player never sent {expected}");
    }

    fn is_closed_by_player(&mut self) -> bool {
        loop {
            match self.socket.read() {
                Ok(Message::Close(_)) => return true,
                Ok(_) => {}
                Err(tungstenite::Error::Io(error)) => {
                    return matches!(
                        error.kind(),
                        std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                    )
                }
                Err(_) => return true,
            }
        }
    }

    fn play_tone(&mut self, packets: u32) {
        let packet: Vec<u8> = (0..PACKET_BYTES / 4)
            .flat_map(|frame| {
                let phase = frame as f64 * std::f64::consts::TAU / 48.0;
                let sample = ((phase.sin() * 16_000.0) as i16).to_le_bytes();
                [sample[0], sample[1], sample[0], sample[1]]
            })
            .collect();
        let started = Instant::now();
        for index in 0..packets {
            let due = Duration::from_millis(20) * index.saturating_sub(1);
            sleep(due.saturating_sub(started.elapsed()));
            self.socket.send(Message::binary(packet.clone())).unwrap();
        }
    }
}

/// As in development, where Vite serves the dashboard and the player must not use it.
fn served_by(backend: Url) -> Addresses {
    Addresses { dashboard: Url::parse("http://127.0.0.1:1/").unwrap(), backend }
}

fn eventually(what: &str, condition: impl Fn() -> bool) {
    let deadline = Instant::now() + LIMIT;
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting until {what}");
        sleep(Duration::from_millis(5));
    }
}

#[test]
fn moves_to_the_direct_socket_and_plays_there() {
    let (main, direct) = (Server::new(), Server::new());
    let recorder = Recorder::new(44_100, 1);
    let _player = recorder.play_from(&main.addresses(), TIMING);

    let mut first = main.accept();
    assert_eq!(first.target, "/api/live-engineer/audio?client=desktop");
    assert!(!first.has_origin);
    first.send_endpoint(Some(direct.port()));
    first.send_text(FORMAT);
    first.expect_ready(true);

    let mut second = direct.accept();
    assert_eq!(second.target, "/audio?client=desktop");
    assert!(!second.has_origin);
    first.play_tone(10);
    eventually("the main socket plays meanwhile", || recorder.heard_audio());
    second.send_text(FORMAT);
    second.expect_ready(true);
    assert!(first.is_closed_by_player());
    // Longer than the client buffer, so leftovers from the main socket cannot pass the check.
    sleep(Duration::from_millis(200));
    recorder.samples.lock().unwrap().clear();
    second.play_tone(10);
    eventually("the direct socket plays", || recorder.heard_audio());
}

#[test]
fn stays_on_the_main_socket_when_the_direct_port_is_unreachable() {
    let main = Server::new();
    let unreachable = Server::new().port();
    let recorder = Recorder::new(48_000, 2);
    let _player = recorder.play_from(&main.addresses(), TIMING);

    let mut peer = main.accept();
    peer.send_endpoint(Some(unreachable));
    peer.send_text(FORMAT);
    peer.expect_ready(true);
    peer.play_tone(10);
    eventually("the tone is heard", || recorder.heard_audio());
}

#[test]
fn stays_on_the_main_socket_when_the_direct_socket_sends_no_format() {
    let (main, silent) = (Server::new(), Server::new());
    let recorder = Recorder::new(48_000, 2);
    let _player = recorder.play_from(&main.addresses(), TIMING);

    let mut peer = main.accept();
    peer.send_endpoint(Some(silent.port()));
    peer.send_text(FORMAT);
    peer.expect_ready(true);
    assert!(silent.accept().is_closed_by_player());
    peer.play_tone(10);
    eventually("the tone is heard", || recorder.heard_audio());
}

#[test]
fn reconnects_after_the_backend_drops_the_socket() {
    let main = Server::new();
    let recorder = Recorder::new(48_000, 2);
    let _player = recorder.play_from(&main.addresses(), TIMING);

    let mut first = main.accept_with_format();
    first.expect_ready(true);
    drop(first);

    let mut second = main.accept_with_format();
    second.expect_ready(true);
    second.play_tone(10);
    eventually("the tone is heard", || recorder.heard_audio());
}

#[test]
fn reports_when_the_output_disappears_and_returns() {
    let main = Server::new();
    let recorder = Recorder::new(48_000, 2);
    recorder.set_device(None);
    let _player = recorder.play_from(&main.addresses(), TIMING);

    let mut peer = main.accept_with_format();
    peer.expect_ready(false);
    recorder.set_device(Some("speakers"));
    peer.expect_ready(true);
    recorder.set_device(None);
    peer.expect_ready(false);
    recorder.set_device(Some("headset"));
    peer.expect_ready(true);
    peer.play_tone(10);
    eventually("the tone is heard", || recorder.heard_audio());
}

#[test]
fn rebuilds_the_output_after_a_device_change_and_after_an_error() {
    let main = Server::new();
    let recorder = Recorder::new(48_000, 2);
    let _player = recorder.play_from(&main.addresses(), TIMING);
    let opened = || recorder.opened.load(Ordering::SeqCst);

    eventually("the output opens", || opened() == 1);
    recorder.set_device(Some("headset"));
    eventually("the output follows the default device", || opened() == 2);
    recorder.failure.lock().unwrap().as_ref().unwrap().report("unplugged".into());
    eventually("the output is rebuilt", || opened() == 3);
}

#[test]
fn pauses_a_silent_output_and_resumes_it_for_new_audio() {
    let main = Server::new();
    let recorder = Recorder::new(48_000, 2);
    let timing = Timing { pause_after: Duration::from_millis(200), ..TIMING };
    let _player = recorder.play_from(&main.addresses(), timing);

    let mut peer = main.accept_with_format();
    peer.expect_ready(true);
    eventually("the silent output pauses", || !recorder.playing.load(Ordering::SeqCst));
    peer.play_tone(10);
    eventually("the tone is heard", || recorder.heard_audio());
    assert_eq!(recorder.opened.load(Ordering::SeqCst), 1);
}

#[test]
fn gives_up_on_an_unsupported_version_until_started_again() {
    let main = Server::new();
    let player = Recorder::new(48_000, 2).play_from(&main.addresses(), TIMING);
    assert!(player.serves(&main.addresses()));

    let mut peer = main.accept();
    peer.send_endpoint(None);
    peer.send_text(&FORMAT.replace("Version\":1", "Version\":2"));
    assert!(peer.is_closed_by_player());
    assert!(main.try_accept(Duration::from_millis(600)).is_none());
    assert!(!player.serves(&main.addresses()));
}

#[test]
fn stopping_closes_the_socket_and_the_output() {
    let main = Server::new();
    let recorder = Recorder::new(48_000, 2);
    let player = recorder.play_from(&main.addresses(), TIMING);
    assert!(!player.serves(&served_by(Url::parse("http://127.0.0.1:1/").unwrap())));

    let mut peer = main.accept_with_format();
    peer.expect_ready(true);
    drop(player);
    assert!(peer.is_closed_by_player());
    eventually("the output is released", || Arc::strong_count(&recorder) == 1);
}

/// Needs a running backend that plays a sound within 30 s, for example through
/// `POST /api/live-engineer/radio-test`.
#[test]
#[ignore = "needs a running backend in RACEIQ_RADIO_E2E_URL"]
fn records_audio_from_a_real_backend() {
    let backend = std::env::var("RACEIQ_RADIO_E2E_URL").expect("RACEIQ_RADIO_E2E_URL is not set");
    let backend = served_by(Url::parse(&backend).unwrap());
    println!("connecting to {}", main_url(&backend));
    let recorder = Recorder::new(44_100, 1);
    let _player = recorder.play_from(&backend, Timing::default());

    let deadline = Instant::now() + Duration::from_secs(30);
    while !recorder.heard_audio() {
        assert!(Instant::now() < deadline, "the backend sent no audible audio within 30 s");
        sleep(Duration::from_millis(20));
    }
    let heard_at = recorder.samples.lock().unwrap().len();
    sleep(Duration::from_secs(3));

    let samples = recorder.samples.lock().unwrap();
    let recorded = (samples.len() - heard_at) as f64 / 44_100.0;
    assert!((2.8..3.5).contains(&recorded), "recorded {recorded:.2} s");
    let peak = samples.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
    assert!(peak > 0.01, "recorded only silence, peak {peak}");
}
