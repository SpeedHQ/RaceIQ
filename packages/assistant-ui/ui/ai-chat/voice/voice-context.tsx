import type { AssistantRuntime } from "@assistant-ui/react";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { useRouterState } from "@tanstack/react-router";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { VoiceChatMode } from "@raceiq/shared/platform/voice-chat/protocol";
import { microphoneSupported, type SpeechModel, useSpeechModel } from "@raceiq/voice-input";
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { voiceIo } from "./voice-io";
import { VoiceSession, type VoiceSnapshot } from "./voice-session";

export interface VoiceControls {
  snapshot: VoiceSnapshot;
  session: VoiceSession;
  disabled: boolean;
  setup: { open: boolean; model: SpeechModel };
  toggle(): void;
  begin(): void;
  setMode(mode: VoiceChatMode): void;
  close(): void;
}

export const VoiceContext = createContext<VoiceControls | null>(null);

export function useVoiceControls(): VoiceControls | null {
  return useContext(VoiceContext);
}

function useSessionGuards(session: VoiceSession, calloutActive: boolean, disabled: boolean) {
  useEffect(() => session.setCallout(calloutActive), [session, calloutActive]);
  useEffect(() => {
    if (disabled) session.stop();
  }, [session, disabled]);
  useEffect(() => {
    const stop = () => session.stop();
    window.addEventListener("pagehide", stop);
    return () => window.removeEventListener("pagehide", stop);
  }, [session]);
}

function useVoiceSetup(session: VoiceSession, api: string, routeKey: unknown): Pick<VoiceControls, "setup" | "toggle" | "begin" | "setMode" | "close"> {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [open, setOpen] = useState(false);
  const attemptRef = useRef(0);

  useEffect(() => () => {
    attemptRef.current += 1;
    session.stop();
    setOpen(false);
  }, [session, api, routeKey]);

  const model = useSpeechModel(open);

  // Settings update only after the save succeeds; until then the session holds the newest choice.
  const lastMode = saveSettings.isPending ? session.getSnapshot().mode : (displaySettings.aiChatVoiceMode ?? "auto");

  const begin = () => {
    setOpen(false);
    session.start(lastMode);
  };

  const setMode = (mode: VoiceChatMode) => {
    if (mode === session.getSnapshot().mode) return;
    session.setMode(mode);
    saveSettings.mutate({ aiChatVoiceMode: mode });
  };

  const toggle = () => {
    if (session.active) return session.stop();
    const attempt = ++attemptRef.current;
    if (open) return setOpen(false);
    session.stop();
    if (!microphoneSupported()) return session.start(lastMode);
    setOpen(true);
    void model.check().then((data) => {
      if (attempt === attemptRef.current && data.state === "installed") begin();
    }, () => {});
  };

  return {
    setup: { open, model },
    toggle,
    begin,
    setMode,
    close: () => {
      attemptRef.current += 1;
      session.stop();
      setOpen(false);
    },
  };
}

export function VoiceProvider({ runtime, api, keyTerms, disabled, activeRef, cancelServerRun, children }: {
  runtime: AssistantRuntime;
  api: string;
  keyTerms: string[];
  disabled: boolean;
  /** Read at send time so chat requests carry `voice: true` only while voice mode is on. */
  activeRef: RefObject<() => boolean>;
  /** Stops a run that outlives its client stream; resolves once a new turn may be sent. */
  cancelServerRun: () => Promise<void>;
  children: ReactNode;
}) {
  const keyTermsRef = useRef(keyTerms);
  keyTermsRef.current = keyTerms;
  const cancelServerRunRef = useRef(cancelServerRun);
  cancelServerRunRef.current = cancelServerRun;
  const [session] = useState(() => new VoiceSession(voiceIo, runtime.thread, () => keyTermsRef.current, () => cancelServerRunRef.current()));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const calloutActive = useLiveEngineerStore((state) => state.speaking);
  const routeKey = useRouterState({ select: (state) => state.location.pathname });
  activeRef.current = () => session.active;

  useSessionGuards(session, calloutActive, disabled);
  const setup = useVoiceSetup(session, api, routeKey);

  const controls: VoiceControls = { snapshot, session, disabled, ...setup };

  return <VoiceContext.Provider value={controls}>{children}</VoiceContext.Provider>;
}
