import { RADIO_AUDIO_PACKET_FRAMES, RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { COMPRESSOR_DELAY_FRAMES, RadioCompressor } from "./compressor";

const LOW_CUT_HZ = 250;
const HIGH_CUT_HZ = 3000;
const FILTER_Q_DB = 1;
const MAKEUP_GAIN = 2.5;
const DRIVE_AMOUNT = 0.4;
const FILTER_DECAY_FRAMES = RADIO_AUDIO_SAMPLE_RATE / 100;

const HALF_BAND_TAPS = 16;
const HALF_BAND_DELAY_FRAMES = HALF_BAND_TAPS - 1;
const HALF_BAND = createHalfBand();

/** Input frames of silence needed to flush the last sound out of the effect. */
export const EFFECT_TAIL_FRAMES = COMPRESSOR_DELAY_FRAMES + HALF_BAND_DELAY_FRAMES + FILTER_DECAY_FRAMES;

function createHalfBand(): Float32Array {
  const taps = new Float32Array(HALF_BAND_TAPS);
  const centre = (HALF_BAND_TAPS - 1) / 2;
  let sum = 0;
  for (let tap = 0; tap < HALF_BAND_TAPS; tap += 1) {
    const angle = Math.PI * (tap - centre);
    const window = 0.42 + 0.5 * Math.cos(angle / (HALF_BAND_TAPS / 2)) + 0.08 * Math.cos((2 * angle) / (HALF_BAND_TAPS / 2));
    taps[tap] = (Math.sin(angle) / angle) * window;
    sum += taps[tap];
  }
  for (let tap = 0; tap < HALF_BAND_TAPS; tap += 1) taps[tap] /= sum;
  return taps;
}

class Biquad {
  private readonly b0: number;
  private readonly b1: number;
  private readonly a1: number;
  private readonly a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(type: "lowpass" | "highpass", frequencyHz: number) {
    const omega = (2 * Math.PI * frequencyHz) / RADIO_AUDIO_SAMPLE_RATE;
    const cos = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * 10 ** (FILTER_Q_DB / 20));
    const a0 = 1 + alpha;
    const edge = type === "lowpass" ? 1 - cos : 1 + cos;
    this.b0 = edge / 2 / a0;
    this.b1 = (type === "lowpass" ? edge : -edge) / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(samples: Float32Array): void {
    const { b0, b1, a1, a2 } = this;
    let { x1, x2, y1, y2 } = this;
    for (let index = 0; index < samples.length; index += 1) {
      const x = samples[index];
      const y = b0 * (x + x2) + b1 * x1 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      samples[index] = y;
    }
    this.x1 = x1;
    this.x2 = x2;
    this.y1 = y1;
    this.y2 = y2;
  }
}

function drive(sample: number): number {
  const x = Math.min(1, Math.max(-1, sample * MAKEUP_GAIN));
  return ((1 + DRIVE_AMOUNT) * x) / (1 + DRIVE_AMOUNT * Math.abs(x));
}

/** Runs the drive curve at twice the sample rate so its harmonics do not fold back into the voice. */
class OversampledDrive {
  private readonly input = new Float32Array(HALF_BAND_TAPS + RADIO_AUDIO_PACKET_FRAMES);
  private readonly onSample = new Float32Array(HALF_BAND_TAPS + RADIO_AUDIO_PACKET_FRAMES);
  private readonly betweenSamples = new Float32Array(HALF_BAND_TAPS + RADIO_AUDIO_PACKET_FRAMES);

  process(samples: Float32Array): void {
    const { input, onSample, betweenSamples } = this;
    const half = HALF_BAND_TAPS / 2;
    input.set(samples, HALF_BAND_TAPS);
    for (let index = 0; index < samples.length; index += 1) {
      const at = index + HALF_BAND_TAPS;
      let interpolated = 0;
      for (let tap = 0; tap < HALF_BAND_TAPS; tap += 1) interpolated += HALF_BAND[tap] * input[at - tap];
      onSample[at] = drive(input[at - half]);
      betweenSamples[at] = drive(interpolated);
      let decimated = onSample[at - half + 1];
      for (let tap = 0; tap < HALF_BAND_TAPS; tap += 1) decimated += HALF_BAND[tap] * betweenSamples[at - tap];
      samples[index] = decimated / 2;
    }
    for (const history of [input, onSample, betweenSamples]) history.copyWithin(0, samples.length, samples.length + HALF_BAND_TAPS);
  }
}

/** Band-pass, compression and drive that make speech sound like a team radio. Blocks hold at most one packet. */
export class RadioEffect {
  private readonly lowCut = new Biquad("highpass", LOW_CUT_HZ);
  private readonly highCut = new Biquad("lowpass", HIGH_CUT_HZ);
  private readonly compressor = new RadioCompressor();
  private readonly drive = new OversampledDrive();

  process(samples: Float32Array): void {
    this.lowCut.process(samples);
    this.highCut.process(samples);
    this.compressor.process(samples);
    this.drive.process(samples);
  }
}
