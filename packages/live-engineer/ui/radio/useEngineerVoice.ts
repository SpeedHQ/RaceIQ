import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { microphoneSupported, type SpeechModel, useSpeechModel, voiceCaptureSource } from "@raceiq/voice-input";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useOverlayTalkKeyStatus } from "../overlay-host";
import { EngineerMic, type EngineerMicSnapshot } from "./engineer-mic";
import { listenForTalkKey } from "./talk-key";

const WANTED_KEY = "raceiq-engineer-voice";
const RECONNECT_MS = 3_000;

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
  const startIfInstalled = () => {
    if (!microphoneSupported()) return;
    const current = ++attempt.current;
    void model.check().then((status) => {
      if (current === attempt.current && status.state === "installed") begin();
    }, () => {});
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

type Wanted = "on" | "off" | null;

/**
 * Owns the Race Engineer's microphone for the whole app. It opens by itself while a game runs, once the driver has started voice,
 * chosen the wake word or set a talk key, and stays off after he stops it.
 */
export function useEngineerVoice(): EngineerVoice {
  const { displaySettings: { aiChatVoiceMode: mode, raceEngineerTalkKey, raceEngineerWakeWord, radioRaceEngineerEnabled } } = useSettings();
  const hasEngineer = useFeatureFlag("liveSpotterEngineer");
  const isGameRunning = useTelemetryStore((state) => Boolean(state.serverStatus?.detectedGame));
  const desktopHost = typeof useOverlayTalkKeyStatus()?.talkKeyRegistered === "boolean";
  // Kept on this computer, because that is where the microphone is.
  const [wanted, setWanted] = useLocalStorage<Wanted>(WANTED_KEY, null);
  const { mic, snapshot, setup, start, startIfInstalled, begin, stop } = useListening(true);

  useEffect(() => mic.setMode(mode), [mic, mode]);

  const isWanted = wanted === "on" || (wanted === null && (raceEngineerWakeWord || raceEngineerTalkKey !== ""));
  const shouldListen = hasEngineer && radioRaceEngineerEnabled && isGameRunning && isWanted;
  const controls = useRef({ startIfInstalled, stop });
  controls.current = { startIfInstalled, stop };
  useEffect(() => {
    if (!shouldListen) return;
    controls.current.startIfInstalled();
    return () => controls.current.stop();
  }, [shouldListen]);

  const isDisconnected = snapshot.phase === "off" && snapshot.error === "connection";
  useEffect(() => {
    if (!isDisconnected) return;
    const retry = setTimeout(() => mic.start(), RECONNECT_MS);
    return () => clearTimeout(retry);
  }, [mic, isDisconnected]);

  // With the desktop app the server reports the key, whichever window has focus.
  const focusedKey = snapshot.phase === "on" && mode === "push-to-talk" && !desktopHost ? raceEngineerTalkKey : "";
  useEffect(() => {
    return focusedKey ? listenForTalkKey(window, focusedKey, (held) => mic.setTalking(held)) : undefined;
  }, [mic, focusedKey]);

  return {
    mic,
    snapshot,
    setup,
    start: () => {
      setWanted("on");
      start();
    },
    begin: () => {
      setWanted("on");
      begin();
    },
    stop: () => {
      setWanted("off");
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
