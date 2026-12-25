import type { SpeechModelPaths } from "./models";

/** The only surface the recognition worker has on the speech runtime. */
export interface SpeechEngine {
  version(runtimeDirectory: string): string;
  load(paths: SpeechModelPaths): LoadedSpeechModel;
}

export interface LoadedSpeechModel {
  createDetector(): VoiceDetector;
  /** Returns a decoder for mono 16 kHz audio that favours the key terms. */
  createDecoder(keyTerms: readonly string[]): (samples: Float32Array) => Promise<string>;
}

export interface VoiceDetector {
  /** Consumes one window; `ended` is true once when the silence after speech has elapsed, `paused` while it is elapsing. */
  accept(window: Float32Array): { speaking: boolean; paused: boolean; ended: boolean };
  reset(): void;
}

export const VAD_WINDOW_SAMPLES = 512;
