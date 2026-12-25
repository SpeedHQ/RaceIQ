import { type LiveEngineerCalloutLanguage, type LiveEngineerCalloutLanguageSetting } from "@raceiq/shared/platform/i18n/callout-languages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import type { RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { ComponentProps, ComponentType, MouseEvent, ReactElement, ReactNode } from "react";
import type { LiveEngineerVoicePackCollection, LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveEngineerEngineStatus } from "@raceiq/live-engineer-core/engine-package";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { VoiceChatMode } from "@raceiq/shared/platform/voice-chat/protocol";
import type { SpeechModelHost, VoiceInputUi } from "@raceiq/voice-input";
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
  radioFlagCallouts: Partial<Record<GameId, FlagCalloutMode>>;
  pocketTtsPath: string;
  liveEngineerCalloutLanguage: LiveEngineerCalloutLanguageSetting;
  language?: string;
  /** Shared with AI Chat. */
  aiChatVoiceMode: VoiceChatMode;
  /** Empty uses the AI Chat provider and model. */
  raceEngineerProvider: AiProvider | "";
  raceEngineerModel: string;
  raceEngineerTalkKey: string;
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
  size?: "sm" | "icon-lg" | "app-sm" | "app-md";
  variant?: "outline" | "app-outline" | "app-primary" | "app-ghost" | "destructive";
  disabled?: boolean;
  onClick?: () => void;
  onMouseDown?: (event: MouseEvent) => void;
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

export interface LiveEngineerQuestionsApi {
  /** The answer arrives as conversation state; rejects when the question could not be sent. */
  ask(text: string): Promise<"accepted" | "no-live-session">;
  cancel(): Promise<void>;
  /** Opens the audio stream the server named; rejects on any non-200 or when `signal` aborts. */
  openSpeech(url: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
}

export interface LiveEngineerVoiceInputApi extends SpeechModelHost {
  listenUrl: () => string;
  workletUrl: string;
}

export interface LiveEngineerOverlayHostStatus {
  hideHotkey: string;
  /** Null without the desktop host; false when the key was refused or is taken by another app. */
  talkKeyRegistered: boolean | null;
}

export interface LiveEngineerModelInfo { id: string; name: string }

export interface LiveEngineerModelData {
  aiProviders?: { id: string; name: string; ready?: boolean }[];
  aiModels?: Partial<Record<Exclude<AiProvider, "chatgpt-subscription">, LiveEngineerModelInfo[]>> & {
    "chatgpt-subscription"?: (LiveEngineerModelInfo & { features: string[] })[];
  };
  aiModelsFetching: boolean;
  aiModelsError: boolean;
  modelsRefreshing: boolean;
  refreshModels: { mutate: () => void };
}

/** The AI settings controls, shared with the other AI features. */
export interface LiveEngineerAiSettings {
  useKeyStatus: () => Record<string, boolean>;
  useAiModelData: (providers: AiProvider[], keyStatus: Record<string, boolean>) => LiveEngineerModelData;
  modelsOrFallback: (provider: string, models: LiveEngineerModelInfo[]) => LiveEngineerModelInfo[];
  defaultModelForProvider: (provider: string) => string;
  AiProviderPicker: ComponentType<{ id: string; value: string; onChange: (value: string) => void; providers?: { id: string; name: string }[]; keyStatus: Record<string, boolean>; emptyLabel?: string }>;
  AiModelPicker: ComponentType<{ id: string; value: string; onChange: (value: string) => void; models: LiveEngineerModelInfo[]; explicit?: boolean; className?: string; fast?: boolean }>;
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
  questions: LiveEngineerQuestionsApi;
  voiceInput: LiveEngineerVoiceInputApi;
  voiceInputUi: VoiceInputUi;
  aiSettings: LiveEngineerAiSettings;
  useOverlayHostStatus: () => LiveEngineerOverlayHostStatus | undefined;
  openSettings: (section: "live-engineer") => void;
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
