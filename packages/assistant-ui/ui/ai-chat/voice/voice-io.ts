import { StreamingSpeechPlayer } from "@raceiq/live-engineer/ui";
import { type VoiceCaptureSource, voiceCaptureSource } from "@raceiq/voice-input";
import { synthesizeSpeech } from "../../rpc";

export interface SpeechPlayback {
  received: Promise<void>;
  started: Promise<void>;
  ended: Promise<void>;
  cancel(): void;
}

export interface SpeechPlayer {
  unlock(): Promise<void>;
  play(body: ReadableStream<Uint8Array>): SpeechPlayback;
  stop(): void;
  dispose(): void;
}

export interface VoiceIo extends VoiceCaptureSource {
  synthesize: (text: string, signal: AbortSignal) => Promise<Pick<Response, "status" | "ok" | "json" | "body">>;
  createPlayer: () => SpeechPlayer;
}

export const voiceIo: VoiceIo = {
  ...voiceCaptureSource,
  synthesize: synthesizeSpeech,
  // Without `no-inline` Vite turns this small file into a data: URL instead of emitting it.
  createPlayer: () => new StreamingSpeechPlayer(),
};
