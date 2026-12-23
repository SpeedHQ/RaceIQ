import { type LiveEngineerCalloutLanguage, type LiveEngineerCalloutLanguageSetting } from "@raceiq/shared/platform/i18n/callout-languages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import type { RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { ComponentProps, ComponentType, ReactElement, ReactNode } from "react";
import type { LiveEngineerVoicePackCollection, LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveEngineerEngineStatus } from "@raceiq/live-engineer-core/engine-package";
import type { LiveEngineerMessages } from "./ui-messages";

export type { LiveEngineerMessages, ZeroArgMessageKey } from "./ui-messages";

export interface LiveEngineerDisplaySettings {
  radioSpotterEnabled: boolean;
  radioRaceEngineerEnabled: boolean;
  radioStaticEnabled: boolean;
  radioVolume: number;
  radioProximityBeepVolume: number;
  radioProximityRadarSensitivity: number;
  radioProximityBeepMaxFrequencyHz: number;
  radioStationaryCalloutsEnabled: boolean;
  radioGameCallouts: Partial<Record<GameId, RadioGameCallouts>>;
  experimentLapCallouts: boolean;
  radioFlagCallouts: Partial<Record<GameId, FlagCalloutMode>>;
  pocketTtsPath: string;
  liveEngineerCalloutLanguage: LiveEngineerCalloutLanguageSetting;
  language?: string;
}

export type LiveEngineerSettingsPatch = Partial<LiveEngineerDisplaySettings>;

export interface LiveEngineerSearchSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; disabled?: boolean; action?: ReactNode }[];
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

export interface LiveEngineerButtonProps {
  type?: "button" | "submit" | "reset";
  size?: "sm" | "icon-lg";
  variant?: "outline" | "app-outline" | "destructive";
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  "aria-label"?: string;
  children?: ReactNode;
}

export interface LiveEngineerDialogRootProps { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }
export interface LiveEngineerDialogTriggerProps { render?: ReactElement; children?: ReactNode }
export interface LiveEngineerDialogContentProps { size?: "sm"; children?: ReactNode }
export interface LiveEngineerDialogPartProps { children?: ReactNode }
export interface LiveEngineerTabsProps { defaultValue?: string; className?: string; children?: ReactNode }
export interface LiveEngineerTabsListProps { variant?: "underline"; "aria-label"?: string; children?: ReactNode }
export interface LiveEngineerTabsTriggerProps { value: string; variant?: "underline"; children?: ReactNode }
export interface LiveEngineerTabsContentProps { value: string; className?: string; children?: ReactNode }

export interface LiveEngineerVoicePackApi {
  status(): Promise<LiveEngineerVoicePackStatus>;
  run(action: "check" | "install", language?: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackStatus>;
  list(): Promise<LiveEngineerVoicePackCollection>;
  checkAll(): Promise<LiveEngineerVoicePackCollection>;
  updateAll(): Promise<LiveEngineerVoicePackCollection>;
  remove(language: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackCollection>;
}

export interface LiveEngineerEngineApi {
  status(): Promise<LiveEngineerEngineStatus>;
  install(): Promise<LiveEngineerEngineStatus>;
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
  source: "pack" | "custom";
  gender?: "female" | "male";
}

export interface LiveEngineerVoiceList {
  language: LiveEngineerCalloutLanguage;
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
  engine: LiveEngineerEngineApi;
  tts: LiveEngineerTtsApi;
  voices: LiveEngineerVoicesApi;
  /** Asks the server to broadcast the radio-check line to every playback surface at this volume (0..1). */
  testRadioVolume(volume: number): Promise<void>;
  Button: ComponentType<LiveEngineerButtonProps>;
  Input: ComponentType<ComponentProps<"input">>;
  SearchSelect: ComponentType<LiveEngineerSearchSelectProps>;
  Dialog: ComponentType<LiveEngineerDialogRootProps>;
  DialogTrigger: ComponentType<LiveEngineerDialogTriggerProps>;
  DialogContent: ComponentType<LiveEngineerDialogContentProps>;
  DialogHeader: ComponentType<LiveEngineerDialogPartProps>;
  DialogTitle: ComponentType<LiveEngineerDialogPartProps>;
  DialogDescription: ComponentType<LiveEngineerDialogPartProps>;
  Tabs: ComponentType<LiveEngineerTabsProps>;
  TabsList: ComponentType<LiveEngineerTabsListProps>;
  TabsTrigger: ComponentType<LiveEngineerTabsTriggerProps>;
  TabsContent: ComponentType<LiveEngineerTabsContentProps>;
  useSettings: (options?: { enabled?: boolean }) => { displaySettings: LiveEngineerDisplaySettings };
  useSaveSettings: () => LiveEngineerSaveSettings;
}
