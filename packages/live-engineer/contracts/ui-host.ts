import type { ComponentProps, ComponentType, ReactElement, ReactNode } from "react";
import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import type { LiveEngineerMessages } from "./ui-messages";

export type { LiveEngineerMessages, ZeroArgMessageKey } from "./ui-messages";

export interface LiveEngineerDisplaySettings {
  radioSpotterEnabled: boolean;
  radioRaceEngineerEnabled: boolean;
  radioTextCalloutsEnabled: boolean;
  radioStaticEnabled: boolean;
  radioVolume: number;
  radioProximityBeepEnabled: boolean;
  radioProximityBeepVolume: number;
  pocketTtsPath: string;
}

export type LiveEngineerSettingsPatch = Partial<LiveEngineerDisplaySettings>;

export interface LiveEngineerButtonProps {
  type?: "button" | "submit" | "reset";
  size?: "sm" | "icon-lg";
  variant?: "outline" | "app-outline";
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  "aria-label"?: string;
  children?: ReactNode;
}

export interface LiveEngineerDialogTriggerProps { render?: ReactElement; children?: ReactNode }
export interface LiveEngineerDialogContentProps { size?: "sm"; children?: ReactNode }
export interface LiveEngineerDialogPartProps { children?: ReactNode }

export interface LiveEngineerVoicePackApi {
  status(): Promise<LiveEngineerVoicePackStatus>;
  run(action: "check" | "install"): Promise<LiveEngineerVoicePackStatus>;
}

export type LiveEngineerTtsStatus =
  | { state: "ready" | "starting" }
  | { state: "unavailable"; reason: string; detail?: string };

export interface LiveEngineerTtsApi {
  status(): Promise<LiveEngineerTtsStatus>;
  /** Resolves with an encoded WAV; rejects on any non-200 or when `signal` aborts. */
  synthesize(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface LiveEngineerVoice {
  voiceId: string;
  displayName: string;
  source: "built-in" | "pack" | "custom";
}

export interface LiveEngineerVoiceList {
  selectedVoiceId: string;
  voices: LiveEngineerVoice[];
}

export type LiveEngineerVoiceErrorCode = "invalid-audio" | "invalid-name" | "too-large" | "unavailable" | "export-failed" | "failed";

/** Methods reject with an Error whose `message` is a `LiveEngineerVoiceErrorCode` when the server reports one. */
export interface LiveEngineerVoicesApi {
  list(): Promise<LiveEngineerVoiceList>;
  upload(file: File, name: string): Promise<LiveEngineerVoice>;
  select(voiceId: string): Promise<void>;
  remove(voiceId: string): Promise<void>;
}

export interface LiveEngineerSaveSettings {
  mutate(patch: LiveEngineerSettingsPatch, options?: { onError?: () => void; onSuccess?: () => void }): void;
}

/** App dependencies injected into `@raceiq/live-engineer/ui` by the host. */
export interface LiveEngineerHost {
  m: LiveEngineerMessages;
  voicePack: LiveEngineerVoicePackApi;
  tts: LiveEngineerTtsApi;
  voices: LiveEngineerVoicesApi;
  /** Asks the server to broadcast the radio-check line to every playback surface at this volume (0..1). */
  testRadioVolume(volume: number): Promise<void>;
  /** Calls `listener` with the radar of every live frame (null when the frame carries none); returns the unsubscribe. */
  subscribeRadar(listener: (radar: LiveRadarData | null) => void): () => void;
  Button: ComponentType<LiveEngineerButtonProps>;
  Input: ComponentType<ComponentProps<"input">>;
  Dialog: ComponentType<LiveEngineerDialogPartProps>;
  DialogTrigger: ComponentType<LiveEngineerDialogTriggerProps>;
  DialogContent: ComponentType<LiveEngineerDialogContentProps>;
  DialogHeader: ComponentType<LiveEngineerDialogPartProps>;
  DialogTitle: ComponentType<LiveEngineerDialogPartProps>;
  DialogDescription: ComponentType<LiveEngineerDialogPartProps>;
  useSettings: () => { displaySettings: LiveEngineerDisplaySettings };
  useSaveSettings: () => LiveEngineerSaveSettings;
}
