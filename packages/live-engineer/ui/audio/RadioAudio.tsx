import { useEffect } from "react";
import { buildWebSocketUrl, type DevWebSocketTarget } from "@raceiq/client-platform/transport/websocket-url";
import { RADIO_AUDIO_MAIN_PATH } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { createRadioAudioPlayer } from "./radio-audio-player";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

function radioAudioUrl(): string {
  return buildWebSocketUrl(window.location, import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined).replace(/\/ws$/, RADIO_AUDIO_MAIN_PATH);
}

/** Makes this page one of the clients the backend can play radio audio on. */
export function RadioAudio() {
  useEffect(() => {
    const player = createRadioAudioPlayer({ url: radioAudioUrl(), pageProtocol: window.location.protocol });
    return () => player.dispose();
  }, []);
  return null;
}
