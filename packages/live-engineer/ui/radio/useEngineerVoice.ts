import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { microphoneSupported, type SpeechModel, useSpeechModel, voiceCaptureSource } from "@raceiq/voice-input";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useOverlayTalkKeyStatus } from "../overlay-host";
import { EngineerMic, type EngineerMicSnapshot } from "./engineer-mic";
import { listenForTalkKey } from "./talk-key";

const WANTED_KEY = "raceiq-engineer-voice";
const RECONNECT_MS = 3_000;

const isWanted = () => localStorage.getItem(WANTED_KEY) === "on";
const setWanted = (wanted: boolean) => {
  if (wanted) localStorage.setItem(WANTED_KEY, "on");
  else localStorage.removeItem(WANTED_KEY);
};

export interface EngineerVoice {
  mic: EngineerMic;
  snapshot: EngineerMicSnapshot;
  /** Open while the speech model is checked or still has to be installed. */
  setup: { open: boolean; model: SpeechModel };
  start(): void;
  begin(): void;
  stop(): void;
}

/** Owns the microphone for as long as the calling component is mounted. Voice the driver started comes back on the next mount and after a lost connection, until he stops it. */
export function useEngineerVoice(): EngineerVoice {
  const { displaySettings: { aiChatVoiceMode: mode, raceEngineerTalkKey } } = useSettings();
  const [mic] = useState(() => new EngineerMic(voiceCaptureSource));
  const snapshot = useSyncExternalStore(mic.subscribe, mic.getSnapshot, mic.getSnapshot);
  const [setupOpen, setSetupOpen] = useState(false);
  const attempt = useRef(0);
  const model = useSpeechModel(setupOpen);
  const desktopHost = typeof useOverlayTalkKeyStatus()?.talkKeyRegistered === "boolean";

  useEffect(() => mic.setMode(mode), [mic, mode]);

  const checkModel = useRef(model.check);
  checkModel.current = model.check;
  useEffect(() => {
    if (!isWanted() || !microphoneSupported()) return;
    const current = ++attempt.current;
    void checkModel.current().then((status) => {
      if (current === attempt.current && status.state === "installed") mic.start();
    }, () => {});
  }, [mic]);

  const isDisconnected = snapshot.phase === "off" && snapshot.error === "connection";
  useEffect(() => {
    if (!isDisconnected || !isWanted()) return;
    const retry = setTimeout(() => mic.start(), RECONNECT_MS);
    return () => clearTimeout(retry);
  }, [mic, isDisconnected]);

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
    setWanted(true);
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
      setWanted(false);
      setSetupOpen(false);
      mic.stop();
    },
  };
}
