import type { ComponentProps, ComponentType, ReactElement, ReactNode } from "react";
import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveEngineerMessages } from "./ui-messages";

export type { LiveEngineerMessages, ZeroArgMessageKey } from "./ui-messages";

export interface LiveEngineerDisplaySettings {
  radioSpotterEnabled: boolean;
  radioRaceEngineerEnabled: boolean;
  radioTextCalloutsEnabled: boolean;
  radioVolume: number;
  raceEngineerVoice: "clips" | "live-tts";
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
  | { state: "ready" | "starting" | "disabled" }
  | { state: "unavailable"; reason: string; detail?: string };

export interface LiveEngineerTtsApi {
  status(): Promise<LiveEngineerTtsStatus>;
  /** Resolves with an encoded WAV; rejects on any non-200 or when `signal` aborts. */
  synthesize(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface LiveEngineerSaveSettings {
  mutate(patch: LiveEngineerSettingsPatch, options?: { onError?: () => void }): void;
}

/** App dependencies injected into `@raceiq/live-engineer/ui` by the host. */
export interface LiveEngineerHost {
  m: LiveEngineerMessages;
  voicePack: LiveEngineerVoicePackApi;
  tts: LiveEngineerTtsApi;
  Button: ComponentType<LiveEngineerButtonProps>;
  Input: ComponentType<ComponentProps<"input">>;
  NativeSelect: ComponentType<ComponentProps<"select">>;
  Dialog: ComponentType<LiveEngineerDialogPartProps>;
  DialogTrigger: ComponentType<LiveEngineerDialogTriggerProps>;
  DialogContent: ComponentType<LiveEngineerDialogContentProps>;
  DialogHeader: ComponentType<LiveEngineerDialogPartProps>;
  DialogTitle: ComponentType<LiveEngineerDialogPartProps>;
  DialogDescription: ComponentType<LiveEngineerDialogPartProps>;
  useSettings: () => { displaySettings: LiveEngineerDisplaySettings };
  useSaveSettings: () => LiveEngineerSaveSettings;
}
