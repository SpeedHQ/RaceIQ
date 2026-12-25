const DEFAULT_RADIO_FILTER = { lowCutHz: 250, highCutHz: 3000 } as const;
const DEFAULT_RADIO_COMPRESSOR = { thresholdDb: -24, ratio: 6 } as const;
export const AUDIO_START_LEAD_MS = 20;
const SILENCE_PEAK_RATIO = 0.01;
const SPEECH_LEAD_MARGIN_S = 0.03;
const SPEECH_TAIL_MARGIN_S = 0.08;
const RADIO_KEYUP_MS = 90;
const RADIO_RELEASE_MS = 40;

const MAKEUP_GAIN = 2.5;
const DRIVE_AMOUNT = 0.4;
const KEYUP_PEAK = 0.25;
const RELEASE_PEAK = 0.15;
const STATIC_ATTACK_S = 0.008;
const STATIC_DEFAULT_SAMPLE_RATE = 48000;

export type LiveTtsAudioErrorCode = "audio-blocked" | "decode-failed" | "superseded";
export class LiveTtsAudioError extends Error {
  readonly code: LiveTtsAudioErrorCode;
  constructor(code: LiveTtsAudioErrorCode, message: string) { super(message); this.code = code; }
}

export interface RadioStatics { keyup: boolean; release: boolean }

export interface LiveTtsAudioPort {
  decode(wav: ArrayBuffer): Promise<AudioBuffer>;
  play(buffer: AudioBuffer, statics: RadioStatics): Promise<void>;
  cancelRelease(): void;
  stop(): void;
  setVolume(value: number): void;
  dispose(): void;
}

function createDriveCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(257);
  for (let index = 0; index < curve.length; index += 1) {
    const x = (index * 2) / (curve.length - 1) - 1;
    curve[index] = ((1 + DRIVE_AMOUNT) * x) / (1 + DRIVE_AMOUNT * Math.abs(x));
  }
  return curve;
}

function createStaticBuffer(context: AudioContext): AudioBuffer {
  const sampleRate = context.sampleRate || STATIC_DEFAULT_SAMPLE_RATE;
  const buffer = context.createBuffer(1, Math.ceil((RADIO_KEYUP_MS / 1000) * sampleRate), sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x2f6e2b1;
  let smoothed = 0;
  for (let index = 0; index < data.length; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    smoothed += 0.6 * ((seed / 0x80000000 - 1) - smoothed);
    data[index] = smoothed;
  }
  return buffer;
}

/** The voice engine pads every line with up to a second of silence, which would hold back the next callout. */
function speechBounds(buffer: AudioBuffer): { offsetS: number; durationS: number } {
  const samples = buffer.getChannelData(0);
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak === 0) return { offsetS: 0, durationS: buffer.duration };
  const threshold = peak * SILENCE_PEAK_RATIO;
  let first = 0;
  while (Math.abs(samples[first]!) < threshold) first += 1;
  let last = samples.length - 1;
  while (Math.abs(samples[last]!) < threshold) last -= 1;
  const offsetS = Math.max(0, first / buffer.sampleRate - SPEECH_LEAD_MARGIN_S);
  const endS = Math.min(buffer.duration, (last + 1) / buffer.sampleRate + SPEECH_TAIL_MARGIN_S);
  return { offsetS, durationS: endS - offsetS };
}

/** Radio sound: band limit, compression and drive. The returned gain sets the volume. */
export function createRadioChain(context: AudioContext): GainNode {
  const input = context.createGain();
  const highPass = context.createBiquadFilter();
  const lowPass = context.createBiquadFilter();
  const compressor = context.createDynamicsCompressor();
  const makeup = context.createGain();
  const drive = context.createWaveShaper();
  highPass.type = "highpass"; highPass.frequency.value = DEFAULT_RADIO_FILTER.lowCutHz;
  lowPass.type = "lowpass"; lowPass.frequency.value = DEFAULT_RADIO_FILTER.highCutHz;
  compressor.threshold.value = DEFAULT_RADIO_COMPRESSOR.thresholdDb; compressor.knee.value = 12; compressor.ratio.value = DEFAULT_RADIO_COMPRESSOR.ratio; compressor.attack.value = 0.003; compressor.release.value = 0.12;
  makeup.gain.value = MAKEUP_GAIN;
  drive.curve = createDriveCurve(); drive.oversample = "2x";
  input.connect(highPass); highPass.connect(lowPass); lowPass.connect(compressor); compressor.connect(makeup); makeup.connect(drive); drive.connect(context.destination);
  return input;
}

/** Plays synthesized WAV audio through its own copy of the Live Engineer radio chain. */
export class LiveTtsAudioPlayer implements LiveTtsAudioPort {
  private readonly context: AudioContext;
  private readonly gainNode: GainNode;
  private readonly active = new Set<AudioBufferSourceNode>();
  private completion: (() => void) | null = null;
  private staticBuffer: AudioBuffer | null = null;
  private release: AudioBufferSourceNode | null = null;
  private generation = 0;

  constructor(audioContext?: AudioContext) {
    this.context = audioContext ?? new AudioContext();
    this.gainNode = createRadioChain(this.context);
    this.setVolume(0.8);
  }

  setVolume(value: number): void { this.gainNode.gain.value = Math.min(1, Math.max(0, value)); }

  stop(): void { this.generation += 1; this.stopSources(); }

  dispose(): void { this.stop(); void this.context.close().catch(() => {}); }

  /** Resume inside a user gesture so later playback is not blocked. */
  async unlock(): Promise<void> {
    if (this.context.state === "suspended") await this.context.resume().catch(() => {});
  }

  async decode(wav: ArrayBuffer): Promise<AudioBuffer> {
    try { return await this.context.decodeAudioData(wav); } catch { throw new LiveTtsAudioError("decode-failed", "Synthesized audio could not be decoded"); }
  }

  async play(buffer: AudioBuffer, statics: RadioStatics): Promise<void> {
    this.stopSources();
    const generation = ++this.generation;
    if (this.context.state === "suspended") {
      try { await this.context.resume(); } catch { throw new LiveTtsAudioError("audio-blocked", "Audio context blocked"); }
    }
    if (generation !== this.generation) throw new LiveTtsAudioError("superseded", "Playback superseded");
    if (this.context.state !== "running") throw new LiveTtsAudioError("audio-blocked", "Audio context is not running");
    const { offsetS, durationS } = speechBounds(buffer);
    const keyupStart = this.context.currentTime + AUDIO_START_LEAD_MS / 1000;
    const voiceStart = statics.keyup ? keyupStart + RADIO_KEYUP_MS / 1000 : keyupStart;
    const voiceEnd = voiceStart + durationS;
    return new Promise<void>((resolve) => {
      this.completion = resolve;
      const voice = this.context.createBufferSource();
      voice.buffer = buffer;
      voice.connect(this.gainNode);
      voice.start(voiceStart, offsetS, durationS);
      this.track(voice, generation);
      if (statics.keyup) this.scheduleStatic(keyupStart, RADIO_KEYUP_MS / 1000, KEYUP_PEAK, generation);
      if (statics.release) this.release = this.scheduleStatic(voiceEnd, RADIO_RELEASE_MS / 1000, RELEASE_PEAK, generation);
    });
  }

  /** Keeps the channel open for a line queued straight after this one. */
  cancelRelease(): void {
    const release = this.release;
    if (!release) return;
    this.release = null;
    release.onended = null;
    try { release.stop(); } catch {}
    this.active.delete(release);
    if (!this.active.size) {
      this.completion?.();
      this.completion = null;
    }
  }

  private track(source: AudioBufferSourceNode, generation: number): void {
    this.active.add(source);
    source.onended = () => {
      this.active.delete(source);
      if (generation === this.generation && !this.active.size) {
        this.completion?.();
        this.completion = null;
      }
    };
  }

  private scheduleStatic(startTime: number, durationS: number, peak: number, generation: number): AudioBufferSourceNode {
    this.staticBuffer ??= createStaticBuffer(this.context);
    const source = this.context.createBufferSource();
    source.buffer = this.staticBuffer;
    const envelope = this.context.createGain();
    envelope.gain.setValueAtTime(0, startTime);
    envelope.gain.linearRampToValueAtTime(peak, startTime + STATIC_ATTACK_S);
    envelope.gain.linearRampToValueAtTime(0, startTime + durationS);
    source.connect(envelope);
    envelope.connect(this.gainNode);
    source.start(startTime, 0, durationS);
    this.track(source, generation);
    return source;
  }

  private stopSources(): void {
    this.release = null;
    for (const source of this.active) { try { source.stop(); } catch {} }
    this.active.clear();
    this.completion?.();
    this.completion = null;
  }
}
