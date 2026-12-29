import { buildWebSocketUrl, type DevWebSocketTarget } from "@raceiq/client-platform/transport/websocket-url";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

export interface VoiceCaptureSource {
  listenUrl: () => string;
  workletUrl: string;
}

export const voiceCaptureSource: VoiceCaptureSource = {
  listenUrl: () => buildWebSocketUrl(window.location, import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined).replace(/\/ws$/, "/api/voice-chat/listen"),
  workletUrl: new URL("./voice-capture.worklet.js?no-inline", import.meta.url).href,
};
