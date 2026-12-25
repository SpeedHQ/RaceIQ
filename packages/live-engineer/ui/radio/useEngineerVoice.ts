import { microphoneSupported, type SpeechModel, useSpeechModel } from "@raceiq/voice-input";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { EngineerMic, type EngineerMicSnapshot } from "./engineer-mic";
import { listenForTalkKey } from "./talk-key";

export interface EngineerVoice {
  mic: EngineerMic;
  snapshot: EngineerMicSnapshot;
  /** Open while the speech model is checked or still has to be installed. */
  setup: { open: boolean; model: SpeechModel };
  start(): void;
  begin(): void;
  stop(): void;
}

/** Owns the microphone for as long as the calling component is mounted. */
export function useEngineerVoice(): EngineerVoice {
  const { voiceInput, useOverlayHostStatus } = useLiveEngineerHost();
  const { displaySettings: { aiChatVoiceMode: mode, raceEngineerTalkKey } } = useSettings();
  const [mic] = useState(() => new EngineerMic(voiceInput));
  const snapshot = useSyncExternalStore(mic.subscribe, mic.getSnapshot, mic.getSnapshot);
  const [setupOpen, setSetupOpen] = useState(false);
  const attempt = useRef(0);
  const model = useSpeechModel(voiceInput, setupOpen);
  const desktopHost = typeof useOverlayHostStatus()?.talkKeyRegistered === "boolean";

  useEffect(() => mic.setMode(mode), [mic, mode]);

  useEffect(() => {
    const stop = () => {
      attempt.current += 1;
      mic.stop();
    };
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [mic]);

  // With the desktop app the server reports the key, whichever window has focus.
  const focusedKey = snapshot.phase === "on" && mode === "push-to-talk" && !desktopHost ? raceEngineerTalkKey : "";
  useEffect(() => {
    return focusedKey ? listenForTalkKey(window, focusedKey, (held) => mic.setTalking(held)) : undefined;
  }, [mic, focusedKey]);

  const begin = () => {
    setSetupOpen(false);
    mic.start();
  };

  return {
    mic,
    snapshot,
    setup: { open: setupOpen, model },
    begin,
    start: () => {
      if (!microphoneSupported()) return mic.start();
      const current = ++attempt.current;
      setSetupOpen(true);
      void model.check().then((status) => {
        if (current === attempt.current && status.state === "installed") begin();
      }, () => {});
    },
    stop: () => {
      attempt.current += 1;
      setSetupOpen(false);
      mic.stop();
    },
  };
}
