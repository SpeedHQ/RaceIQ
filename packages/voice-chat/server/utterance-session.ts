import {
  VOICE_CHAT_MAX_UTTERANCE_MS,
  VOICE_CHAT_SAMPLE_RATE,
  type VoiceChatMode,
  type VoiceChatServerMessage,
} from "@raceiq/shared/platform/voice-chat/protocol";
import { VAD_WINDOW_SAMPLES, type VoiceDetector } from "./speech-engine";

const PARTIAL_INTERVAL_SAMPLES = VOICE_CHAT_SAMPLE_RATE / 2;
// Voice detection reports speech only after its minimum duration, so keep audio from before the report.
const PREROLL_SAMPLES = (VOICE_CHAT_SAMPLE_RATE * 6) / 10;
// The recognizer rejects audio too short to yield any feature frame.
const MIN_DECODE_SAMPLES = VOICE_CHAT_SAMPLE_RATE / 10;
const MAX_UTTERANCE_SAMPLES = (VOICE_CHAT_SAMPLE_RATE * VOICE_CHAT_MAX_UTTERANCE_MS) / 1000;
// Detection misses quiet words after a pause, so any window louder than the pause itself forces a full decode.
const PAUSE_LEVEL_WINDOWS = 5;
const PAUSE_LEVEL_RATIO = 2;
const MIN_PAUSE_LEVEL = 0.0005;
// The recognizer drops the last word when too little silence follows it, and a pause has only just begun.
const PAUSE_PADDING_SAMPLES = VOICE_CHAT_SAMPLE_RATE / 2;

function level(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

interface UtteranceSessionOptions {
  mode: VoiceChatMode;
  detector: VoiceDetector;
  decode: (samples: Float32Array) => Promise<string>;
  emit: (message: VoiceChatServerMessage) => void;
  /** Milliseconds clock that times partial decodes. */
  now?: () => number;
}

export interface UtteranceSession {
  /** Mono 16 kHz signed 16-bit little-endian PCM. */
  audio(pcm: Uint8Array): void;
  end(): void;
  close(): void;
  settled(): Promise<void>;
}

export function createUtteranceSession({ mode, detector, decode, emit, now = () => performance.now() }: UtteranceSessionOptions): UtteranceSession {
  const window = new Float32Array(VAD_WINDOW_SAMPLES);
  let windowFill = 0;
  let chunks: Float32Array[] = [];
  let length = 0;
  let speaking = false;
  let utterance = 0;
  let lastPartialAt = 0;
  let lastPartialMs = 0;
  let pending = 0;
  let closed = false;
  // Decode of the utterance started at a pause; it is the final text if no speech follows.
  let early: { text?: string; stale: boolean; quietest: number } | null = null;
  let queue = Promise.resolve();

  function samples(padding = 0): Float32Array {
    const joined = new Float32Array(length + padding);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    return joined;
  }

  function discard() {
    chunks = [];
    length = 0;
    lastPartialAt = 0;
    lastPartialMs = 0;
    speaking = false;
    early = null;
  }

  function keepPreroll() {
    while (chunks.length > 0 && length - chunks[0].length >= PREROLL_SAMPLES) length -= chunks.shift()!.length;
  }

  function enqueue(audio: Float32Array, deliver: (text: string) => void, known?: () => { text?: string; stale: boolean } | null) {
    pending++;
    queue = queue.then(async () => {
      try {
        const decoded = known?.();
        if (closed || decoded?.stale) return;
        const text = decoded?.text ?? await transcribe(audio);
        if (!closed) deliver(text);
      } catch (error) {
        reportDecodeFailure(error);
      } finally {
        pending--;
      }
    });
  }

  function transcribe(audio: Float32Array): string | Promise<string> {
    return audio.length < MIN_DECODE_SAMPLES ? "" : decode(audio);
  }

  function reportDecodeFailure(error: unknown) {
    console.error("[VoiceChat] decode failed:", error);
    if (!closed) emit({ type: "error", code: "engine-failed" });
  }

  function startUtterance() {
    speaking = true;
    utterance++;
    lastPartialAt = length;
    emit({ type: "speech-start", utterance });
  }

  function finish() {
    const id = utterance;
    const reusable = early?.stale ? null : early;
    enqueue(samples(), (text) => emit({ type: "final", utterance: id, text }), () => reusable);
    discard();
  }

  function decodeAtPause() {
    const quietest = Math.min(...chunks.slice(-PAUSE_LEVEL_WINDOWS).map(level));
    const attempt: NonNullable<typeof early> = { stale: false, quietest: Math.max(quietest, MIN_PAUSE_LEVEL) };
    early = attempt;
    enqueue(samples(PAUSE_PADDING_SAMPLES), (text) => { attempt.text = text; }, () => attempt);
  }

  function trackPause(paused: boolean) {
    if (paused) {
      if (!early) decodeAtPause();
      else if (level(chunks[chunks.length - 1]) > early.quietest * PAUSE_LEVEL_RATIO) early.stale = true;
    } else if (early) {
      early.stale = true;
      early = null;
    }
  }

  function acceptWindow(chunk: Float32Array) {
    const voice = detector.accept(chunk);
    chunks.push(chunk);
    length += chunk.length;
    if (!speaking && voice.speaking) startUtterance();
    // Push-to-talk decodes everything held, since detection may miss quiet speech after a pause.
    if (speaking && mode === "auto") trackPause(voice.paused);
    settleWindow(voice.ended);
  }

  function settleWindow(ended: boolean) {
    if (speaking && ((ended && mode === "auto") || length >= MAX_UTTERANCE_SAMPLES)) {
      const capped = length >= MAX_UTTERANCE_SAMPLES;
      finish();
      if (capped) detector.reset();
    } else if (!speaking) {
      // Push-to-talk keeps everything held, in case detection misses quiet speech.
      if (mode === "auto") keepPreroll();
      else if (length >= MAX_UTTERANCE_SAMPLES) discard();
    }
  }

  function partial() {
    // Long utterances decode slower than the interval; spacing them leaves idle time for the final.
    const interval = Math.max(PARTIAL_INTERVAL_SAMPLES, (2 * lastPartialMs * VOICE_CHAT_SAMPLE_RATE) / 1000);
    if (!speaking || early || pending > 0 || length - lastPartialAt < interval) return;
    lastPartialAt = length;
    const id = utterance;
    const started = now();
    enqueue(samples(), (text) => {
      if (!speaking || utterance !== id) return;
      lastPartialMs = now() - started;
      emit({ type: "partial", utterance: id, text });
    });
  }

  return {
    audio(pcm) {
      if (closed) return;
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      for (let offset = 0; offset + 1 < pcm.byteLength; offset += 2) {
        window[windowFill++] = view.getInt16(offset, true) / 32768;
        if (windowFill === VAD_WINDOW_SAMPLES) {
          acceptWindow(window.slice());
          windowFill = 0;
        }
      }
      partial();
    },
    end() {
      if (closed) return;
      if (windowFill > 0) {
        chunks.push(window.slice(0, windowFill));
        length += windowFill;
        windowFill = 0;
      }
      if (speaking) finish();
      else if (mode === "push-to-talk") {
        const id = ++utterance;
        enqueue(samples(), (text) => {
          if (text) emit({ type: "speech-start", utterance: id });
          emit({ type: "final", utterance: id, text });
        });
        discard();
      } else discard();
      detector.reset();
    },
    close() {
      closed = true;
      discard();
    },
    settled: () => queue,
  };
}
