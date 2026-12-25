import { buildWebSocketUrl, type DevWebSocketTarget } from "@raceiq/client-platform/transport/websocket-url";
import { StreamingSpeechPlayer } from "@raceiq/live-engineer/ui";
import { synthesizeSpeech } from "../../rpc";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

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

export interface VoiceIo {
  listenUrl: () => string;
  synthesize: (text: string, signal: AbortSignal) => Promise<Pick<Response, "status" | "ok" | "json" | "body">>;
  workletUrl: string;
  createPlayer: () => SpeechPlayer;
}

export const voiceIo: VoiceIo = {
  listenUrl: () => buildWebSocketUrl(window.location, import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined).replace(/\/ws$/, "/api/voice-chat/listen"),
  synthesize: synthesizeSpeech,
  // Without `no-inline` Vite turns this small file into a data: URL instead of emitting it.
  workletUrl: new URL("./voice-capture.worklet.js?no-inline", import.meta.url).href,
  createPlayer: () => new StreamingSpeechPlayer(),
};
