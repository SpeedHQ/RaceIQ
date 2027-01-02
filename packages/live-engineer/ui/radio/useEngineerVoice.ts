import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { isMicrophoneInUse, microphoneSupported, type SpeechModel, subscribeMicrophoneUse, useSpeechModel, voiceCaptureSource } from "@raceiq/voice-input";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useOverlayTalkKeyStatus } from "../overlay-host";
import { EngineerMic, type EngineerMicSnapshot } from "./engineer-mic";
import { listenForTalkKey } from "./talk-key";

const RECONNECT_MS = 3_000;
const BUSY_RETRY_MS = 10_000;

export interface EngineerVoice {
  mic: EngineerMic;
  snapshot: EngineerMicSnapshot;
  /** Open while the speech model is checked or still has to be installed. */
  setup: { open: boolean; model: SpeechModel };
  start(): void;
  begin(): void;
  stop(): void;
}

/** A microphone that closes with the calling component. */
function useListening(asks: boolean) {
  const [mic] = useState(() => new EngineerMic(voiceCaptureSource, asks));
  const snapshot = useSyncExternalStore(mic.subscribe, mic.getSnapshot, mic.getSnapshot);
  const [setupOpen, setSetupOpen] = useState(false);
  const attempt = useRef(0);
  const model = useSpeechModel(setupOpen);

  const stop = () => {
    attempt.current += 1;
    setSetupOpen(false);
    mic.stop();
  };
  const begin = () => {
    setSetupOpen(false);
    mic.start();
  };
  /** Returns a function that cancels the start while the check still runs. */
  const startIfInstalled = () => {
    if (!microphoneSupported()) return;
    const current = ++attempt.current;
    void model.check().then((status) => {
      if (current === attempt.current && status.state === "installed") begin();
    }, () => {});
    return () => { if (current === attempt.current) attempt.current += 1; };
  };
  const start = () => {
    if (!microphoneSupported()) return mic.start();
    setSetupOpen(true);
    startIfInstalled();
  };

  useEffect(() => {
    const close = () => {
      attempt.current += 1;
      mic.stop();
    };
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [mic]);

  return { mic, snapshot, setup: { open: setupOpen, model }, start, startIfInstalled, begin, stop };
}

/**
 * Owns the Race Engineer's microphone for the whole app. It opens by itself while a game runs, once the driver has started voice,
 * chosen the wake word or set a talk key, and stays off after he stops it.
 */
export function useEngineerVoice(): EngineerVoice {
  const { displaySettings: { aiChatVoiceMode: mode, raceEngineerTalkKey, raceEngineerVoice, raceEngineerWakeWord, radioRaceEngineerEnabled } } = useSettings();
  const hasEngineer = useFeatureFlag("liveSpotterEngineer");
  const isGameRunning = useTelemetryStore((state) => Boolean(state.serverStatus?.detectedGame));
  const desktopHost = typeof useOverlayTalkKeyStatus()?.talkKeyRegistered === "boolean";
  // Kept in the saved settings, because browser storage is empty after the desktop app restarts on another port.
  const saveSettings = useSaveSettings();
  // The saved value is out of date until the save returns; following it after a stop would open the microphone again.
  const [choice, setChoice] = useState<DisplaySettings["raceEngineerVoice"]>(null);
  const wanted = choice ?? raceEngineerVoice;
  const choose = (voice: "on" | "off") => {
    setChoice(voice);
    saveSettings.mutate({ raceEngineerVoice: voice });
  };
  const { mic, snapshot, setup, start, startIfInstalled, begin, stop } = useListening(true);

  useEffect(() => mic.setMode(mode), [mic, mode]);

  const isWanted = wanted === "on" || (wanted === null && (raceEngineerWakeWord || raceEngineerTalkKey !== ""));
  const shouldListen = hasEngineer && radioRaceEngineerEnabled && isGameRunning && isWanted;
  const controls = useRef({ startIfInstalled, stop });
  controls.current = { startIfInstalled, stop };
  useEffect(() => {
    if (!shouldListen) return;
    return () => controls.current.stop();
  }, [shouldListen]);

  // Starting by itself must not take the microphone from AI Chat or the microphone test.
  const isMicrophoneFree = !useSyncExternalStore(subscribeMicrophoneUse, isMicrophoneInUse, isMicrophoneInUse);
  const canStart = snapshot.phase === "off" && isMicrophoneFree;
  const shouldStart = shouldListen && canStart && snapshot.error === null;
  useEffect(() => shouldStart ? controls.current.startIfInstalled() : undefined, [shouldStart]);

  // Another window or AI Chat has the server's one recognition session; this one listens once it is free.
  const isWaitingForSession = shouldListen && snapshot.error === "busy";
  const retryMs = snapshot.error === "connection" ? RECONNECT_MS : isWaitingForSession ? BUSY_RETRY_MS : null;
  useEffect(() => {
    if (!canStart || retryMs === null) return;
    const retry = setTimeout(() => mic.start(), retryMs);
    return () => clearTimeout(retry);
  }, [mic, canStart, retryMs]);

  // With the desktop app the server reports the key, whichever window has focus.
  const focusedKey = snapshot.phase === "on" && mode === "push-to-talk" && !desktopHost ? raceEngineerTalkKey : "";
  useEffect(() => {
    return focusedKey ? listenForTalkKey(window, focusedKey, (held) => mic.setTalking(held)) : undefined;
  }, [mic, focusedKey]);

  return {
    mic,
    snapshot: isWaitingForSession ? { ...snapshot, phase: "off", error: null } : snapshot,
    setup,
    start: () => {
      choose("on");
      start();
    },
    begin: () => {
      choose("on");
      begin();
    },
    stop: () => {
      choose("off");
      stop();
    },
  };
}

/** Recognises speech so the driver can check his microphone; nothing is asked. */
export function useMicrophoneTest(): EngineerVoice {
  return useListening(false);
}

const EngineerVoiceContext = createContext<EngineerVoice | null>(null);
export const EngineerVoiceContextProvider = EngineerVoiceContext.Provider;

export function useSharedEngineerVoice(): EngineerVoice {
  const voice = useContext(EngineerVoiceContext);
  if (!voice) throw new Error("EngineerVoiceProvider is missing");
  return voice;
}
