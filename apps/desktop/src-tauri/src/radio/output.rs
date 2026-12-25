//! Owns the audio output: follows the default device, rebuilds after errors and reports readiness.

use super::render::{Renderer, Shared};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{BufferSize, ErrorKind, FromSample, SampleFormat, SizedSample, StreamConfig};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub enum Event {
    /// A packet arrived while the output was paused.
    Wake,
    Failed { generation: u64, message: String },
    Stop,
}

pub struct FailureSignal {
    events: Sender<Event>,
    generation: u64,
}

impl FailureSignal {
    pub fn report(&self, message: String) {
        let _ = self.events.send(Event::Failed { generation: self.generation, message });
    }
}

pub trait Output: 'static {
    /// Identifies the current default device, or `None` when there is nothing to play on.
    fn default_device(&mut self) -> Option<String>;
    /// Starts playing on the default device.
    fn open(&mut self, shared: Arc<Shared>, failure: FailureSignal) -> Result<(), String>;
    fn set_playing(&mut self, playing: bool) -> Result<(), String>;
    fn close(&mut self);
}

#[derive(Clone, Copy)]
pub struct Timing {
    pub device_check: Duration,
    /// An open stream keeps Windows from sleeping, so a silent one is paused.
    pub pause_after: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self { device_check: Duration::from_secs(2), pause_after: Duration::from_secs(30) }
    }
}

pub fn run<O: Output>(
    output: O,
    shared: Arc<Shared>,
    events: Sender<Event>,
    received: &Receiver<Event>,
    timing: Timing,
) {
    Follower {
        output,
        shared,
        events,
        timing,
        device: None,
        generation: 0,
        opened_at: Instant::now(),
        playing: false,
        callbacks: 0,
        written: 0,
        active_at: Instant::now(),
        open_error: None,
    }
    .run(received);
}

struct Follower<O> {
    output: O,
    shared: Arc<Shared>,
    events: Sender<Event>,
    timing: Timing,
    device: Option<String>,
    generation: u64,
    opened_at: Instant,
    playing: bool,
    callbacks: u64,
    written: usize,
    active_at: Instant,
    open_error: Option<String>,
}

impl<O: Output> Follower<O> {
    fn run(mut self, received: &Receiver<Event>) {
        let mut next_check = Instant::now();
        loop {
            if Instant::now() >= next_check {
                self.check();
                next_check = Instant::now() + self.timing.device_check;
            }
            match received.recv_timeout(next_check.saturating_duration_since(Instant::now())) {
                Err(RecvTimeoutError::Timeout) => {}
                Ok(Event::Stop) | Err(RecvTimeoutError::Disconnected) => break,
                Ok(Event::Wake) => {
                    self.resume();
                    next_check = Instant::now() + self.timing.device_check;
                }
                Ok(Event::Failed { generation, message }) if generation == self.generation => {
                    eprintln!("RaceIQ radio: audio output failed: {message}");
                    let settled = self.opened_at.elapsed() >= self.timing.device_check;
                    self.close();
                    if settled {
                        next_check = Instant::now();
                    } else {
                        // A device that fails right after opening waits for the regular check.
                        self.shared.set_ready(false);
                    }
                }
                Ok(Event::Failed { .. }) => {}
            }
        }
        self.close();
        self.shared.set_ready(false);
    }

    fn check(&mut self) {
        let device = self.output.default_device();
        if self.device.is_some() && (self.device != device || self.has_stalled()) {
            self.close();
        }
        if self.device.is_none() {
            if let Some(device) = device {
                self.open(device);
            }
        }
        self.shared.set_ready(self.device.is_some());
        self.pause_when_silent();
    }

    fn open(&mut self, device: String) {
        let failure = FailureSignal { events: self.events.clone(), generation: self.generation };
        match self.output.open(self.shared.clone(), failure) {
            Ok(()) => {
                self.device = Some(device);
                self.opened_at = Instant::now();
                self.open_error = None;
                self.mark_playing();
            }
            Err(error) => {
                self.close();
                if self.open_error.as_ref() != Some(&error) {
                    eprintln!("RaceIQ radio: could not open the audio output: {error}");
                    self.open_error = Some(error);
                }
            }
        }
    }

    fn close(&mut self) {
        self.output.close();
        self.device = None;
        self.playing = false;
        self.generation += 1;
    }

    fn mark_playing(&mut self) {
        self.playing = true;
        self.shared.paused.store(false, Ordering::SeqCst);
        self.callbacks = self.shared.callbacks();
        self.written = self.shared.written();
        self.active_at = Instant::now();
    }

    /// Some drivers stop calling back after sleep without reporting an error.
    fn has_stalled(&mut self) -> bool {
        let previous = std::mem::replace(&mut self.callbacks, self.shared.callbacks());
        self.playing && previous == self.callbacks
    }

    fn pause_when_silent(&mut self) {
        if !self.playing {
            return;
        }
        let written = self.shared.written();
        if written != self.written {
            self.written = written;
            self.active_at = Instant::now();
            return;
        }
        if self.active_at.elapsed() < self.timing.pause_after {
            return;
        }
        self.shared.paused.store(true, Ordering::SeqCst);
        // A packet stored before `paused` was visible sends no wake-up.
        if self.shared.written() != self.written || self.output.set_playing(false).is_err() {
            self.shared.paused.store(false, Ordering::SeqCst);
            return;
        }
        self.playing = false;
    }

    fn resume(&mut self) {
        if self.playing || self.device.is_none() {
            return;
        }
        match self.output.set_playing(true) {
            Ok(()) => self.mark_playing(),
            Err(error) => {
                eprintln!("RaceIQ radio: could not resume the audio output: {error}");
                self.close();
                self.check();
            }
        }
    }
}

pub struct DeviceOutput {
    host: cpal::Host,
    stream: Option<cpal::Stream>,
}

impl DeviceOutput {
    pub fn new() -> Self {
        Self { host: cpal::default_host(), stream: None }
    }
}

impl Output for DeviceOutput {
    fn default_device(&mut self) -> Option<String> {
        let id = self.host.default_output_device()?.id().ok()?;
        Some(format!("{id:?}"))
    }

    fn open(&mut self, shared: Arc<Shared>, failure: FailureSignal) -> Result<(), String> {
        let device = self.host.default_output_device().ok_or("no default output device")?;
        let supported = device.default_output_config().map_err(|error| error.to_string())?;
        let config = StreamConfig { buffer_size: buffer_size(&supported), ..supported.config() };
        let renderer = Renderer::new(shared, config.sample_rate, config.channels)?;
        let build = match supported.sample_format() {
            SampleFormat::F32 => build::<f32>,
            SampleFormat::F64 => build::<f64>,
            SampleFormat::I8 => build::<i8>,
            SampleFormat::I16 => build::<i16>,
            SampleFormat::I24 => build::<cpal::I24>,
            SampleFormat::I32 => build::<i32>,
            SampleFormat::U8 => build::<u8>,
            SampleFormat::U16 => build::<u16>,
            SampleFormat::U32 => build::<u32>,
            format => return Err(format!("unsupported sample format {format}")),
        };
        let stream = build(&device, config, renderer, failure)
            .and_then(|stream| stream.play().map(|()| stream))
            .map_err(|error| error.to_string())?;
        self.stream = Some(stream);
        Ok(())
    }

    fn set_playing(&mut self, playing: bool) -> Result<(), String> {
        let stream = self.stream.as_ref().ok_or("no open stream")?;
        let result = if playing { stream.play() } else { stream.pause() };
        result.map_err(|error| error.to_string())
    }

    fn close(&mut self) {
        self.stream = None;
    }
}

/// ALSA's own default can be seconds deep, which would drain the 40 ms jitter buffer at once.
fn buffer_size(supported: &cpal::SupportedStreamConfig) -> BufferSize {
    match supported.buffer_size() {
        cpal::SupportedBufferSize::Range { min, max } if cfg!(target_os = "linux") => {
            BufferSize::Fixed((supported.sample_rate() / 50).min(*max).max(*min))
        }
        _ => BufferSize::Default,
    }
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: StreamConfig,
    mut renderer: Renderer,
    failure: FailureSignal,
) -> Result<cpal::Stream, cpal::Error> {
    device.build_output_stream(
        config,
        move |output: &mut [T], _: &cpal::OutputCallbackInfo| renderer.render(output),
        move |error: cpal::Error| {
            if !matches!(error.kind(), ErrorKind::Xrun | ErrorKind::RealtimeDenied) {
                failure.report(error.to_string());
            }
        },
        None,
    )
}
