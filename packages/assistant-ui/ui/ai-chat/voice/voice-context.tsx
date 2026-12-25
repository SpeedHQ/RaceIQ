import type { AssistantRuntime } from "@assistant-ui/react";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import type { VoiceChatMode, VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { fetchVoiceModelStatus, installVoiceModel } from "../../rpc";
import { microphoneSupported } from "./capture";
import { voiceIo } from "./voice-io";
import { VoiceSession, type VoiceSnapshot } from "./voice-session";

const STATUS_KEY = ["voice-chat-model"];

export interface VoiceControls {
  snapshot: VoiceSnapshot;
  session: VoiceSession;
  disabled: boolean;
  setup: { open: boolean; status?: VoiceChatModelStatus; failed: boolean; installing: boolean };
  toggle(): void;
  begin(): void;
  setMode(mode: VoiceChatMode): void;
  install(): void;
  close(): void;
}

const VoiceContext = createContext<VoiceControls | null>(null);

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

function useVoiceSetup(session: VoiceSession, api: string, routeKey: unknown): Pick<VoiceControls, "setup" | "toggle" | "begin" | "setMode" | "install" | "close"> {
  const queryClient = useQueryClient();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [open, setOpen] = useState(false);
  const attemptRef = useRef(0);

  useEffect(() => () => {
    attemptRef.current += 1;
    session.stop();
    setOpen(false);
  }, [session, api, routeKey]);

  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: fetchVoiceModelStatus,
    enabled: open,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => (query.state.data?.state === "installing" ? 1000 : false),
  });
  const install = useMutation({
    mutationFn: installVoiceModel,
    onSuccess: (data) => queryClient.setQueryData(STATUS_KEY, data),
  });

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
    install.reset();
    setOpen(true);
    void queryClient.fetchQuery({ queryKey: STATUS_KEY, queryFn: fetchVoiceModelStatus, staleTime: 0, retry: false }).then((data) => {
      if (attempt === attemptRef.current && data.state === "installed") begin();
    }, () => {});
  };

  return {
    setup: { open, status: status.data, failed: status.isError || install.isError, installing: install.isPending },
    toggle,
    begin,
    setMode,
    install: () => install.mutate(),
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
