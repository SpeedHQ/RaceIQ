const START_LEAD_S = 0.02;
const RESUME_WAIT_MS = 500;

interface SpeechPlayback {
  /** Resolves once the whole response is read; rejects when the stream breaks. */
  received: Promise<void>;
  /** Resolves when the first audio is scheduled. */
  started: Promise<void>;
  /** Resolves when the audio has played out or was cancelled. */
  ended: Promise<void>;
  cancel(): void;
}

/** Reads a streamed 16-bit PCM WAV body into Float32 samples, ignoring its length fields. */
class WavStreamDecoder {
  private pending: Uint8Array = new Uint8Array(0);
  private inData = false;
  private riff = false;
  sampleRate = 0;
  channels = 1;

  push(chunk: Uint8Array): Float32Array<ArrayBuffer> {
    const bytes = new Uint8Array(this.pending.length + chunk.length);
    bytes.set(this.pending);
    bytes.set(chunk, this.pending.length);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    if (!this.riff) {
      if (bytes.length < 12) return this.hold(bytes);
      this.readRiff(bytes);
      offset = 12;
    }
    if (!this.inData) offset = this.readHeaders(bytes, view, offset);
    if (!this.inData) return this.hold(bytes.slice(offset));
    return this.readSamples(bytes, view, offset);
  }

  private hold(pending: Uint8Array): Float32Array<ArrayBuffer> {
    this.pending = pending;
    return new Float32Array(0);
  }

  private readRiff(bytes: Uint8Array): void {
    if (chunkTag(bytes, 0) !== "RIFF" || chunkTag(bytes, 8) !== "WAVE") throw new Error("Speech stream is not a WAV file");
    this.riff = true;
  }

  /** Returns the offset of the first byte not consumed. */
  private readHeaders(bytes: Uint8Array, view: DataView, start: number): number {
    let offset = start;
    while (offset + 8 <= bytes.length) {
      const id = chunkTag(bytes, offset);
      if (id === "data") {
        if (!this.sampleRate) throw new Error("Speech stream has no format");
        this.inData = true;
        return offset + 8;
      }
      const size = view.getUint32(offset + 4, true);
      const end = offset + 8 + size + (size % 2);
      if (end > bytes.length) break;
      if (id === "fmt ") this.readFormat(view, offset);
      offset = end;
    }
    return offset;
  }

  private readFormat(view: DataView, offset: number): void {
    this.channels = view.getUint16(offset + 10, true);
    this.sampleRate = view.getUint32(offset + 12, true);
    if (view.getUint16(offset + 22, true) !== 16) throw new Error("Speech stream is not 16-bit PCM");
  }

  private readSamples(bytes: Uint8Array, view: DataView, offset: number): Float32Array<ArrayBuffer> {
    const frameBytes = this.channels * 2;
    const frames = Math.floor((bytes.length - offset) / frameBytes);
    const samples = new Float32Array(frames);
    for (let index = 0; index < frames; index += 1) samples[index] = view.getInt16(offset + index * frameBytes, true) / 32768;
    this.pending = bytes.slice(offset + frames * frameBytes);
    return samples;
  }
}

function chunkTag(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}

interface SpeechPlayer {
  unlock(): Promise<void>;
  play(body: ReadableStream<Uint8Array>): SpeechPlayback;
  stop(): void;
  dispose(): void;
}

/** Gapless playback of streamed speech into `output`, by default straight to the speakers. */
export class StreamingSpeechPlayer implements SpeechPlayer {
  private readonly playbacks = new Set<SpeechPlayback>();
  private nextStart = 0;

  private readonly context: AudioContext;
  private readonly output: AudioNode;

  constructor(context: AudioContext = new AudioContext(), output: AudioNode = context.destination) {
    this.context = context;
    this.output = output;
  }

  async unlock(): Promise<void> {
    if (this.context.state === "suspended") await this.context.resume().catch(() => {});
  }

  /** Browsers leave a resume pending while they block audio, so the wait is bounded. */
  async canPlay(): Promise<boolean> {
    if (this.context.state === "suspended") {
      await Promise.race([this.unlock(), new Promise((resolve) => setTimeout(resolve, RESUME_WAIT_MS))]);
    }
    return this.context.state === "running";
  }

  play(body: ReadableStream<Uint8Array>): SpeechPlayback {
    const reader = body.getReader();
    const decoder = new WavStreamDecoder();
    const sources = new Set<AudioBufferSourceNode>();
    const started = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    let complete = false;
    let cancelled = false;
    let firstStart: number | null = null;
    const settle = () => {
      if (!cancelled && (!complete || sources.size)) return;
      this.playbacks.delete(playback);
      ended.resolve();
    };
    const schedule = (samples: Float32Array<ArrayBuffer>) => {
      if (!samples.length) return;
      const buffer = this.context.createBuffer(1, samples.length, decoder.sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.output);
      source.onended = () => {
        sources.delete(source);
        settle();
      };
      const at = Math.max(this.nextStart, this.context.currentTime + START_LEAD_S);
      source.start(at);
      firstStart ??= at;
      this.nextStart = at + buffer.duration;
      sources.add(source);
      started.resolve();
    };
    const read = async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (cancelled) return;
        if (done) break;
        schedule(decoder.push(value));
      }
      complete = true;
      settle();
    };
    const playback: SpeechPlayback = {
      received: read(),
      started: started.promise,
      ended: ended.promise,
      cancel: () => {
        cancelled = true;
        void reader.cancel().catch(() => {});
        for (const source of sources) {
          source.onended = null;
          source.stop();
        }
        sources.clear();
        // Earlier playbacks keep their time, so a retry still follows them.
        if (firstStart !== null) this.nextStart = firstStart;
        settle();
      },
    };
    this.playbacks.add(playback);
    return playback;
  }

  stop(): void {
    for (const playback of this.playbacks) playback.cancel();
    this.nextStart = 0;
  }

  dispose(): void {
    this.stop();
    void this.context.close().catch(() => {});
  }
}
