//! Jitter buffer and conversion from the stream format to the device format.

use cpal::{FromSample, Sample};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;

pub const SAMPLE_RATE: u32 = 48_000;
pub const PACKET_BYTES: usize = 3_840;
const FRAME_BYTES: usize = 4;
const TARGET_MS: usize = 40;
const TARGET_FRAMES: usize = SAMPLE_RATE as usize * TARGET_MS / 1000;
const MAX_FRAMES: usize = SAMPLE_RATE as usize * 120 / 1000;
const CAPACITY: usize = 1 << 14;

/// Ring with one producer. The producer always overwrites the oldest frames and never waits;
/// each reader keeps its own position and does the discarding, so a stalled or replaced output
/// cannot hold back new audio.
struct Ring {
    frames: Box<[AtomicU32]>,
    written: AtomicUsize,
}

impl Ring {
    fn frame(&self, position: usize) -> [f32; 2] {
        let [a, b, c, d] = self.frames[position % CAPACITY].load(Ordering::Relaxed).to_le_bytes();
        [i16::from_le_bytes([a, b]), i16::from_le_bytes([c, d])]
            .map(|sample| f32::from(sample) / 32_768.0)
    }
}

/// State shared by the socket thread, the output thread and the audio callback.
pub struct Shared {
    ring: Ring,
    callbacks: AtomicU64,
    pub paused: AtomicBool,
    ready: AtomicBool,
    stopped: AtomicBool,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            ring: Ring {
                frames: (0..CAPACITY).map(|_| AtomicU32::new(0)).collect(),
                written: AtomicUsize::new(0),
            },
            callbacks: AtomicU64::new(0),
            paused: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
        }
    }
}

impl Shared {
    /// Only the socket thread may call this.
    pub fn push(&self, packet: &[u8]) {
        let mut position = self.ring.written.load(Ordering::Relaxed);
        for frame in packet.chunks_exact(FRAME_BYTES) {
            let packed = u32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]);
            self.ring.frames[position % CAPACITY].store(packed, Ordering::Relaxed);
            position = position.wrapping_add(1);
        }
        self.ring.written.store(position, Ordering::SeqCst);
    }

    pub fn written(&self) -> usize {
        self.ring.written.load(Ordering::SeqCst)
    }

    pub fn callbacks(&self) -> u64 {
        self.callbacks.load(Ordering::Relaxed)
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }

    pub fn set_ready(&self, ready: bool) {
        self.ready.store(ready, Ordering::SeqCst);
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    pub fn request_stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }
}

/// Fills device buffers. Runs inside the audio callback: no locks, allocation, logging or panics.
pub struct Renderer {
    shared: Arc<Shared>,
    read: usize,
    fraction: f64,
    step: f64,
    channels: usize,
    playing: bool,
    waited: usize,
    start_after: usize,
}

impl Renderer {
    pub fn new(shared: Arc<Shared>, sample_rate: u32, channels: u16) -> Result<Self, String> {
        if sample_rate == 0 || channels == 0 {
            return Err(format!("unusable output format: {sample_rate} Hz, {channels} channels"));
        }
        Ok(Self {
            read: shared.written(),
            shared,
            fraction: 0.0,
            step: f64::from(SAMPLE_RATE) / f64::from(sample_rate),
            channels: usize::from(channels),
            playing: false,
            waited: 0,
            start_after: sample_rate as usize * TARGET_MS / 1000,
        })
    }

    pub fn render<T: Sample + FromSample<f32>>(&mut self, output: &mut [T]) {
        self.shared.callbacks.fetch_add(1, Ordering::Relaxed);
        let written = self.shared.written();
        let mut available = written.wrapping_sub(self.read);
        if available > MAX_FRAMES {
            available = TARGET_FRAMES;
            self.read = written.wrapping_sub(available);
            self.fraction = 0.0;
        }
        if !self.playing && !self.may_start(available, output.len() / self.channels) {
            output.fill(T::from_sample(0.0));
            return;
        }
        for frame in output.chunks_exact_mut(self.channels) {
            if available == 0 {
                self.playing = false;
                self.fraction = 0.0;
                frame.fill(T::from_sample(0.0));
                continue;
            }
            write_frame(frame, self.interpolate(available));
            self.fraction += self.step;
            let whole = self.fraction as usize;
            self.fraction -= whole as f64;
            let consumed = whole.min(available);
            self.read = self.read.wrapping_add(consumed);
            available -= consumed;
        }
    }

    fn may_start(&mut self, available: usize, requested_frames: usize) -> bool {
        if available == 0 {
            self.waited = 0;
            return false;
        }
        if available < TARGET_FRAMES && self.waited < self.start_after {
            self.waited += requested_frames;
            return false;
        }
        self.waited = 0;
        self.playing = true;
        true
    }

    fn interpolate(&self, available: usize) -> [f32; 2] {
        let current = self.shared.ring.frame(self.read);
        if self.fraction == 0.0 || available < 2 {
            return current;
        }
        let next = self.shared.ring.frame(self.read.wrapping_add(1));
        let amount = self.fraction as f32;
        [0, 1].map(|side| current[side] + (next[side] - current[side]) * amount)
    }
}

fn write_frame<T: Sample + FromSample<f32>>(frame: &mut [T], [left, right]: [f32; 2]) {
    match frame {
        [mono] => *mono = T::from_sample((left + right) / 2.0),
        [first, second, extra @ ..] => {
            *first = T::from_sample(left);
            *second = T::from_sample(right);
            extra.fill(T::from_sample(0.0));
        }
        [] => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(frames: impl IntoIterator<Item = [i16; 2]>) -> Vec<u8> {
        frames.into_iter().flatten().flat_map(i16::to_le_bytes).collect()
    }

    fn constant(frames: usize, value: i16) -> Vec<u8> {
        packet(std::iter::repeat_n([value, value], frames))
    }

    fn renderer(rate: u32, channels: u16) -> (Arc<Shared>, Renderer) {
        let shared = Arc::new(Shared::default());
        let renderer = Renderer::new(shared.clone(), rate, channels).unwrap();
        (shared, renderer)
    }

    fn render(renderer: &mut Renderer, samples: usize) -> Vec<i16> {
        let mut output = vec![-1; samples];
        renderer.render(&mut output);
        output
    }

    #[test]
    fn starts_once_forty_milliseconds_are_buffered() {
        let (shared, mut renderer) = renderer(48_000, 2);
        shared.push(&constant(960, 100));
        assert!(render(&mut renderer, 960).iter().all(|sample| *sample == 0));
        shared.push(&constant(960, 100));
        assert!(render(&mut renderer, 960).iter().all(|sample| *sample == 100));
    }

    #[test]
    fn a_short_sound_starts_forty_milliseconds_after_its_first_packet() {
        let (shared, mut renderer) = renderer(48_000, 1);
        shared.push(&constant(960, 100));
        for _ in 0..4 {
            assert!(render(&mut renderer, 480).iter().all(|sample| *sample == 0));
        }
        assert!(render(&mut renderer, 480).iter().all(|sample| *sample == 100));
    }

    #[test]
    fn underrun_is_silent_and_primes_again() {
        let (shared, mut renderer) = renderer(48_000, 1);
        shared.push(&constant(1_920, 100));
        let output = render(&mut renderer, 2_400);
        assert!(output[..1_920].iter().all(|sample| *sample == 100));
        assert!(output[1_920..].iter().all(|sample| *sample == 0));
        shared.push(&constant(960, 200));
        assert!(render(&mut renderer, 480).iter().all(|sample| *sample == 0));
        shared.push(&constant(960, 200));
        assert!(render(&mut renderer, 480).iter().all(|sample| *sample == 200));
    }

    #[test]
    fn keeps_120_ms_but_trims_anything_longer_to_the_newest_40_ms() {
        let (shared, mut renderer) = renderer(48_000, 1);
        shared.push(&packet((0..5_760).map(|index| [index, index])));
        assert_eq!(render(&mut renderer, 1), [0]);
        shared.push(&packet((5_760..5_762).map(|index| [index, index])));
        assert_eq!(render(&mut renderer, 1), [5_762 - 1_920]);
    }

    #[test]
    fn a_stalled_output_resumes_with_the_newest_audio_after_the_ring_wrapped() {
        let (shared, mut renderer) = renderer(48_000, 1);
        for _ in 0..40 {
            shared.push(&constant(960, 1));
        }
        shared.push(&constant(1_920, 2));
        assert!(render(&mut renderer, 1_920).iter().all(|sample| *sample == 2));
        assert_eq!(render(&mut renderer, 1), [0]);
    }

    #[test]
    fn a_new_output_ignores_audio_from_before_it_opened() {
        let shared = Arc::new(Shared::default());
        shared.push(&constant(1_920, 100));
        let mut renderer = Renderer::new(shared, 48_000, 1).unwrap();
        assert!(render(&mut renderer, 4_800).iter().all(|sample| *sample == 0));
    }

    #[test]
    fn maps_channels_for_mono_stereo_and_surround() {
        for (channels, expected) in [
            (1, vec![200]),
            (2, vec![100, 300]),
            (6, vec![100, 300, 0, 0, 0, 0]),
        ] {
            let (shared, mut renderer) = renderer(48_000, channels);
            shared.push(&packet([[100, 300]; 1_920]));
            assert_eq!(render(&mut renderer, usize::from(channels)), expected);
        }
    }

    #[test]
    fn converts_to_every_common_sample_format() {
        fn first<T: Sample + FromSample<f32>>() -> T {
            let (shared, mut renderer) = renderer(48_000, 1);
            shared.push(&constant(1_920, 16_384));
            let mut output = [T::from_sample(0.0)];
            renderer.render(&mut output);
            output[0]
        }
        assert_eq!(first::<f32>(), 0.5);
        assert_eq!(first::<i16>(), 16_384);
        assert_eq!(first::<u16>(), 49_152);
        assert_eq!(first::<i32>(), 1 << 30);
    }

    #[test]
    fn resampling_to_44100_keeps_pitch_and_duration() {
        let (shared, mut renderer) = renderer(44_100, 1);
        let tone = |start: usize, count: usize| {
            packet((start..start + count).map(|index| {
                let phase = index as f64 * 1_000.0 * std::f64::consts::TAU / 48_000.0;
                let value = (phase.sin() * 16_000.0) as i16;
                [value, value]
            }))
        };
        shared.push(&tone(0, 1_920));
        let mut output = Vec::new();
        for block in 0..104 {
            let start = 1_920 + block * 480;
            if start < 48_000 {
                shared.push(&tone(start, 480));
            }
            output.extend(render(&mut renderer, 441));
        }
        let first = output.iter().position(|sample| *sample != 0).unwrap();
        let last = output.iter().rposition(|sample| *sample != 0).unwrap();
        let duration = last - first + 1;
        assert!((44_080..=44_120).contains(&duration), "{duration} frames");
        let cycles = output.windows(2).filter(|pair| pair[0] < 0 && pair[1] >= 0).count();
        assert!((998..=1_001).contains(&cycles), "{cycles} cycles");
        let peak = output.iter().copied().max().unwrap();
        assert!((15_500..=16_000).contains(&peak), "peak {peak}");
    }
}
