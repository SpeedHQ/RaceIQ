import { RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { EFFECT_TAIL_FRAMES, RadioEffect } from "./radio-effect";
import { Resampler } from "./resampler";
import type { SpeechClip } from "./wav";

const framesOf = (ms: number): number => (ms * RADIO_AUDIO_SAMPLE_RATE) / 1000;

export const RAMP_FRAMES = framesOf(4);
const KEYUP_FRAMES = framesOf(90);
const RELEASE_FRAMES = framesOf(40);
const STATIC_ATTACK_FRAMES = framesOf(8);
const KEYUP_PEAK = 0.25;
const RELEASE_PEAK = 0.15;
const SILENCE_PEAK_RATIO = 0.01;
const SPEECH_LEAD_MARGIN_S = 0.03;
const SPEECH_TAIL_MARGIN_S = 0.08;
const STATIC_NOISE = createStaticNoise();

export interface RadioStatics {
  keyup: boolean;
  release: boolean;
}

function createStaticNoise(): Float32Array {
  const noise = new Float32Array(KEYUP_FRAMES);
  let seed = 0x2f6e2b1;
  let smoothed = 0;
  for (let index = 0; index < noise.length; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    smoothed += 0.6 * (seed / 0x80000000 - 1 - smoothed);
    noise[index] = smoothed;
  }
  return noise;
}

/** The voice engine pads every line with up to a second of silence, which would hold back the next callout. */
function speechBounds({ samples, sampleRate }: SpeechClip): { start: number; end: number } {
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) peak = Math.max(peak, Math.abs(samples[index]));
  if (peak === 0) return { start: 0, end: samples.length };
  const threshold = peak * SILENCE_PEAK_RATIO;
  let first = 0;
  while (Math.abs(samples[first]) < threshold) first += 1;
  let last = samples.length - 1;
  while (Math.abs(samples[last]) < threshold) last -= 1;
  return {
    start: Math.max(0, first - SPEECH_LEAD_MARGIN_S * sampleRate),
    end: Math.min(samples.length, last + 1 + SPEECH_TAIL_MARGIN_S * sampleRate),
  };
}

/** One spoken line with its radio clicks, rendered a packet at a time through its own effect. */
export class RadioVoice {
  done = false;
  private readonly effect = new RadioEffect();
  private readonly speech: Resampler;
  private readonly sourceStart: number;
  private readonly keyup: boolean;
  private readonly speechStart: number;
  private readonly speechEnd: number;
  private releaseEnd: number;
  private releaseCut = Infinity;
  private position = 0;
  private gain: number;
  private targetGain = 0;
  private stopping = false;

  constructor(clip: SpeechClip, statics: RadioStatics, volume: number) {
    const { start, end } = speechBounds(clip);
    this.speech = new Resampler(clip.samples, clip.sampleRate, RADIO_AUDIO_SAMPLE_RATE);
    this.sourceStart = start;
    this.keyup = statics.keyup;
    this.speechStart = statics.keyup ? KEYUP_FRAMES : 0;
    this.speechEnd = this.speechStart + Math.ceil((end - start) / this.speech.step);
    this.releaseEnd = this.speechEnd + (statics.release ? RELEASE_FRAMES : 0);
    this.setVolume(volume);
    this.gain = this.targetGain;
  }

  setVolume(volume: number): void {
    this.targetGain = Math.min(1, Math.max(0, volume));
  }

  /** Drops the closing click because another line follows. */
  holdChannelOpen(): void {
    if (this.position < this.speechEnd) {
      this.releaseEnd = this.speechEnd;
    } else if (this.releaseCut === Infinity) {
      this.releaseCut = this.position;
      this.releaseEnd = Math.min(this.releaseEnd, this.position + RAMP_FRAMES);
    }
  }

  /** Fades out at the start of the next packet. */
  stop(): void {
    if (this.position === 0) this.done = true;
    this.stopping = true;
  }

  render(out: Float32Array): void {
    out.fill(0);
    if (this.keyup) this.addStatic(out, 0, KEYUP_FRAMES, KEYUP_FRAMES, KEYUP_PEAK);
    this.addSpeech(out);
    this.addStatic(out, this.speechEnd, this.releaseEnd, RELEASE_FRAMES, RELEASE_PEAK);
    this.applyVolume(out);
    this.effect.process(out);
    this.position += out.length;
    if (this.stopping) {
      for (let index = 0; index < out.length; index += 1) out[index] *= Math.max(0, 1 - index / RAMP_FRAMES);
    }
    this.done = this.stopping || this.position >= this.releaseEnd + EFFECT_TAIL_FRAMES;
  }

  private addSpeech(out: Float32Array): void {
    const { position, speech, sourceStart, speechStart, speechEnd } = this;
    const from = Math.max(0, speechStart - position);
    const to = Math.min(out.length, speechEnd - position);
    for (let index = from; index < to; index += 1) {
      const frame = position + index - speechStart;
      const edge = Math.min(1, frame / RAMP_FRAMES, (speechEnd - speechStart - frame) / RAMP_FRAMES);
      out[index] += speech.sampleAt(sourceStart + frame * speech.step) * edge;
    }
  }

  private addStatic(out: Float32Array, start: number, end: number, frames: number, peak: number): void {
    const { position, releaseCut } = this;
    const from = Math.max(0, start - position);
    const to = Math.min(out.length, end - position);
    for (let index = from; index < to; index += 1) {
      const frame = position + index - start;
      const envelope = frame < STATIC_ATTACK_FRAMES ? frame / STATIC_ATTACK_FRAMES : (frames - frame) / (frames - STATIC_ATTACK_FRAMES);
      const cut = Math.min(1, 1 - (position + index - releaseCut) / RAMP_FRAMES);
      out[index] += STATIC_NOISE[frame] * peak * envelope * cut;
    }
  }

  private applyVolume(out: Float32Array): void {
    const { targetGain } = this;
    const step = 1 / RAMP_FRAMES;
    let { gain } = this;
    for (let index = 0; index < out.length; index += 1) {
      if (gain < targetGain) gain = Math.min(targetGain, gain + step);
      else if (gain > targetGain) gain = Math.max(targetGain, gain - step);
      out[index] *= gain;
    }
    this.gain = gain;
  }
}
