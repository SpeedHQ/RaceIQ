import { type LiveEngineerCalloutLanguage, type LiveEngineerCalloutLanguageSetting } from "@raceiq/shared/platform/i18n/callout-languages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import type { RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import type { Button as BaseButton } from "@base-ui/react/button";
import type { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReplayPanelLayout } from "@raceiq/lap-replay-contracts";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import type { ChatGptConnectResult, ChatGptSignOutResult, ChatGptSubscriptionState } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { IRacingCaptureStatus } from "@raceiq/shared/integrations/iracing-capture";
import type { RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import type { VoiceChatMode } from "@raceiq/shared/platform/voice-chat/protocol";
import type { TireThresholdOverrides } from "@raceiq/shared/racing/live/tire-thresholds";
import type { OpponentRemovalPreview, OpponentRemovalRequest, OpponentRemovalStatus } from "@raceiq/shared/racing/sessions/opponent-removal";
import type { SessionCleanupRequest, SessionCleanupResult } from "@raceiq/shared/racing/sessions/cleanup";
import type { SessionDownsampleRequest, SessionDownsampleSkip, SessionDownsampleStatus } from "@raceiq/shared/racing/sessions/downsample";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { SettingsMessages } from "./messages";

export type { SettingsMessages, ZeroArgMessageKey } from "./messages";

/** Persisted user settings as returned by `GET /api/settings`. */
export interface DisplaySettings {
  recordingDirectory: string | null;
  recordingFrequencyHz: RecordingFrequencyHz;
  recordLmuOpponents: boolean;
  unit: "metric" | "imperial";
  temperatureUnit: "C" | "F";
  aiProvider: AiProvider | "";
  aiModel: string;
  aiThinkingBudget: number | null;
  aiReasoningLevel: OpenAiReasoningLevel;
  chatProvider: AiProvider | "";
  chatModel: string;
  chatThinkingBudget: number | null;
  chatReasoningLevel: OpenAiReasoningLevel;
  chatSubscriptionReasoningLevel: OpenAiReasoningLevel | null;
  /** Voice mode of the in-app AI chats: the last one the user chose. Not for Race Engineer radio. */
  aiChatVoiceMode: VoiceChatMode;
  autoTuneProvider: AiProvider | "";
  autoTuneModel: string;
  localEndpoint: string;
  wsRefreshRate: string;
  /** Max 3D Canvas render rate for the analyse wireframe (15–120 fps). */
  renderFpsCap: number;
  /** Max in-memory parsed-lap cache, in megabytes. */
  cacheMaxMB: number;
  radioSpotterEnabled: boolean;
  radioRaceEngineerEnabled: boolean;
  radioStaticEnabled: boolean;
  radioVolume: number;
  radioProximityBeepVolume: number;
  radioProximityRadarSensitivity: number;
  radioProximityBeepMaxFrequencyHz: number;
  /** Keep race engineer callouts running while the player car is stationary. */
  radioStationaryCalloutsEnabled: boolean;
  /** Per-game choices; a missing value uses the matching app-wide setting. */
  radioGameCallouts: Partial<Record<GameId, RadioGameCallouts>>;
  /** Which flags are called, per game; a missing entry means all of them. */
  radioFlagCallouts: Partial<Record<GameId, FlagCalloutMode>>;
  /** Pocket TTS executable; empty resolves `pocket-tts` on PATH. */
  pocketTtsPath: string;
  /** Selected radio voice per callout language; a missing entry picks the voice pack default for that language. */
  liveEngineerVoiceIds: Partial<Record<LiveEngineerCalloutLanguage, string>>;
  /** Language of spoken and written engineer callouts; independent of the app UI language. */
  liveEngineerCalloutLanguage: LiveEngineerCalloutLanguageSetting;
  /** Opt-in background removal of old raw session captures. */
  sessionCleanupEnabled: boolean;
  sessionCleanupAgeDays: 30 | 90 | 180 | 365;
  sessionDownsampleEnabled: boolean;
  sessionDownsampleAgeDays: 30 | 90 | 180 | 365;
  sessionDownsampleFrequencyHz: RecordingFrequencyHz;
  /** Server-injected canonical active recording directory. */
  resolvedRecordingDirectory?: string;
  udpPort?: number;
  hudHostname?: string;
  /** Server-injected: whether a Gemini API key is stored */
  geminiApiKeySet?: boolean;
  /** Server-injected: whether a DeepSeek API key is stored */
  deepseekApiKeySet?: boolean;
  /** Server-injected: whether an OpenAI API key is stored */
  openaiApiKeySet?: boolean;
  /** Server-injected: whether an OpenAI-compatible API key is stored */
  openaiCompatibleApiKeySet?: boolean;
  /** Server-injected: whether an Anthropic API key is stored */
  anthropicApiKeySet?: boolean;
  /** Driver display name */
  driverName?: string;
  /** Whether the user has completed onboarding */
  onboardingComplete?: boolean;
  /** Game IDs excluded from nav and home page */
  hiddenGames?: string[];
  /** Per-game, per-compound remaining-health thresholds. */
  tireThresholdOverrides?: TireThresholdOverrides;
  /** Whether to launch RaceIQ automatically on Windows login */
  launchOnLogin?: boolean;
  /** UI + AI output language (ISO code, e.g. "en", "de"). */
  language?: string;
  /** True when running as compiled exe, false in dev (bun run dev) */
  isCompiled?: boolean;
  /** Whether the backend can manage launch on login on this host. */
  launchOnLoginSupported?: boolean;
  /** Which process owns launch on login. */
  launchOnLoginOwner?: string;
  /** Server-injected, desktop host only: keep running in the tray when the window closes. */
  keepRunningWhenClosed?: boolean;
  /** Desktop Replay/Spectate right-panel layouts by workspace key. */
  panelLayouts?: Record<string, ReplayPanelLayout>;
  pitLaneLossSeconds?: number;
  pitServiceBaseSeconds?: number;
  pitFuelSecondsPerUnit?: number;
  pitTyreChangeSeconds?: number;
  pitEnergySecondsPerFraction?: number;
  pitRepairSeconds?: number | null;
  /** Create a race plan automatically during races when none is selected. */
  autoRacePlanEnabled?: boolean;
}

export interface ReleaseInfo {
  version: string;
  notes: string;
  date: string;
}

export interface VersionInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  updatesDisabled: boolean;
  externalUpdateUrl: string | null;
  newReleases: ReleaseInfo[];
  fullReleaseNotes: string | null;
  currentReleaseNotes: string | null;
  currentReleaseDate: string | null;
  lastChecked: string | null;
  checked: boolean;
  /** The native desktop app installs updates; show the desktop update dialog. */
  desktop: boolean;
  /** Notes for the version the desktop app can install. */
  desktopRelease: { notes: string | null; date: string | null } | null;
}

export interface SearchSelectOption {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
  /** Short tag shown after the label in the list, e.g. "Recommended". */
  badge?: string;
}

export interface SearchSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  fallbackLabel?: string;
  popupHeader?: ReactNode;
  clearOnOpen?: boolean;
}

export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link" | "app-outline" | "app-primary" | "app-ghost" | "plain" | "app-danger" | "menu-action" | "ai-action" | "close-action" | "destructive-outline" | "selected-toggle" | "full-width-action" | "form-section-toggle" | "analysis-summary" | "settings-nav" | "settings-nav-selected" | "focus-option" | "focus-option-selected" | "search-select-trigger" | "search-select-clear" | "focus-toggle" | "focus-toggle-driver" | "focus-toggle-setup";
export type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg" | "icon-destructive" | "app-sm" | "app-md" | "app-lg" | "content";
export type BadgeVariant = "neutral" | "form-section-empty" | "info" | "success" | "warning" | "danger" | "catalog-category" | "game-brand" | "ai-status";
export type CardVariant = "default" | "settings-section" | "transparent-panel" | "tune-summary" | "form-section" | "gradient";
type TabsVariant = "default" | "pills" | "underline";
type TabsValueProps = {
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string, eventDetails: BaseTabs.Root.ChangeEventDetails) => void;
};

/** App-owned design-system primitives. */
export interface SettingsPrimitives {
  Button: ComponentType<BaseButton.Props & { variant?: ButtonVariant; size?: ButtonSize }>;
  Label: ComponentType<ComponentProps<"label">>;
  Input: ComponentType<ComponentProps<"input">>;
  Switch: ComponentType<BaseSwitch.Root.Props & { size?: "sm" | "default" }>;
  SearchSelect: ComponentType<SearchSelectProps>;
  Badge: ComponentType<ComponentProps<"span"> & { variant?: BadgeVariant; size?: "compact" | "default" }>;
  Alert: ComponentType<ComponentProps<"div"> & { variant?: "default" | "destructive" }>;
  AlertTitle: ComponentType<ComponentProps<"div">>;
  AlertDescription: ComponentType<ComponentProps<"div">>;
  Dialog: ComponentType<BaseDialog.Root.Props>;
  DialogContent: ComponentType<BaseDialog.Popup.Props & { showCloseButton?: boolean; size?: "default" | "sm" | "md" | "lg" | "wide"; layout?: "default" | "scrollable" | "fullscreen"; overlayClassName?: string }>;
  DialogHeader: ComponentType<ComponentProps<"div">>;
  DialogFooter: ComponentType<ComponentProps<"div">>;
  DialogTitle: ComponentType<BaseDialog.Title.Props & { variant?: "default" | "import" }>;
  DialogDescription: ComponentType<BaseDialog.Description.Props>;
  Tabs: ComponentType<Omit<BaseTabs.Root.Props, keyof TabsValueProps> & TabsValueProps>;
  TabsList: ComponentType<BaseTabs.List.Props & { variant?: TabsVariant }>;
  TabsTrigger: ComponentType<Omit<BaseTabs.Tab.Props, "value"> & { value: string; variant?: TabsVariant }>;
  TabsContent: ComponentType<Omit<BaseTabs.Panel.Props, "value"> & { value: string }>;
  Field: ComponentType<ComponentProps<"div"> & { orientation?: "vertical" | "horizontal" | "responsive" }>;
  FieldSet: ComponentType<ComponentProps<"fieldset">>;
  FieldContent: ComponentType<ComponentProps<"div">>;
  FieldLabel: ComponentType<ComponentProps<"label">>;
  FieldTitle: ComponentType<ComponentProps<"div">>;
  FieldDescription: ComponentType<ComponentProps<"p">>;
  Card: ComponentType<ComponentProps<"div"> & { size?: "default" | "sm"; variant?: CardVariant }>;
  CardHeader: ComponentType<ComponentProps<"div">>;
  CardTitle: ComponentType<ComponentProps<"div">>;
  CardDescription: ComponentType<ComponentProps<"div">>;
  CardContent: ComponentType<ComponentProps<"div">>;
  CardFooter: ComponentType<ComponentProps<"div">>;
}

export interface RecordingDirectoryPreflight {
  current: string;
  destination: string;
  containsFiles: boolean;
}

export interface RecordingDirectoryMoveStatus {
  operationId: string | null;
  state: "idle" | "moving" | "complete" | "error";
  phase: "copying" | "committing" | "removing-sources" | null;
  completedFiles: number;
  totalFiles: number;
  directory: string;
  code: string | null;
  error: string | null;
}

export interface RecordingLayoutMigrationStatus {
  directory: string;
  destinationDirectory: string | null;
  fileCount: number;
  sessionCount: number;
  progress: {
    status: "idle" | "running" | "success" | "partial" | "error";
    phase: "waiting-for-session" | "organizing" | "relocating" | null;
    done: number;
    total: number;
    migrated: number;
    failed: number;
    error: string | null;
  };
}

export interface DashboardAuthStatus {
  pending: boolean;
  authenticated: boolean;
  protected: boolean;
  upgrade: boolean;
  method: string | null;
  overrides: readonly string[];
  [key: string]: unknown;
}

export interface SettingsTelemetryState {
  packetsPerSec: number;
  udpPps: number;
  lastUdpAt: number;
  updateAvailable: string | null;
  updateProgress: { stage: "downloading" | "installing" | "reconnecting" | "complete"; percent: number } | null;
  versionInfo: VersionInfo | null;
}

export interface SettingsTelemetryStore {
  actions: {
    setVersionInfo: (info: VersionInfo) => void;
    setUpdateProgress: (progress: SettingsTelemetryState["updateProgress"]) => void;
  };
}

export interface SettingsUiStore {
  actions: { openOnboarding: () => void };
}

export interface GameStorageStats {
  binCount: number;
  gzCount: number;
  binBytes: number;
  gzBytes: number;
}

export interface SessionStorageStats {
  total: number;
  binCount: number;
  gzCount: number;
  totalBytes: number;
  binBytes: number;
  gzBytes: number;
  byGame: Record<string, GameStorageStats>;
  diskTotal: number;
  diskFree: number;
}

export interface WheelOption {
  id: string;
  name: string;
  src: string;
}

export interface AiProviderSummary {
  id: string;
  name: string;
  ready?: boolean;
}

/**
 * Response of a Hono RPC client call. Discriminated on `ok` like Hono's typed
 * client so `if (!response.ok)` narrows to the success body.
 */
export type RpcResponse<T> =
  | { ok: true; status: number; statusText: string; json(): Promise<T>; blob(): Promise<Blob> }
  | { ok: false; status: number; statusText: string; json(): Promise<unknown>; blob(): Promise<Blob> };

export type CodexUsage =
  | { status: "available"; windows: { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }[] }
  | { status: "cli_missing" | "sign_in_required" | "quota_unavailable" | "read_failed" };

export interface SettingsRpcClient {
  api: {
    version: { $get(): Promise<RpcResponse<VersionInfo>> };
    update: {
      check: { $post(): Promise<RpcResponse<unknown>> };
      apply: { $post(): Promise<RpcResponse<unknown>> };
    };
    wheels: { $get(): Promise<RpcResponse<WheelOption[]>> };
    diagnostics: { $get(args: { query: Record<string, string> }): Promise<RpcResponse<unknown>> };
    storage: { sessions: { $get(): Promise<RpcResponse<SessionStorageStats>> } };
    iracing: {
      capture: {
        $get(): Promise<RpcResponse<IRacingCaptureStatus>>;
        $put(args: { json: { connected: boolean } }): Promise<RpcResponse<IRacingCaptureStatus>>;
      };
    };
    "ai-providers": { $get(): Promise<RpcResponse<AiProviderSummary[]>> };
    auth: {
      discord: {
        start: {
          $post(args: { json: { language: string } }): Promise<{
            ok: boolean;
            json(): Promise<{ authorizationUrl: string } | { error?: unknown }>;
          }>;
        };
      };
      "chatgpt-subscription": {
        $get(): Promise<RpcResponse<ChatGptSubscriptionState>>;
        "codex-usage": { $post(): Promise<RpcResponse<CodexUsage>> };
        connect: {
          $post(args: { json: { accountId: string | null } }): Promise<RpcResponse<ChatGptConnectResult>>;
          ":attemptId": { $delete(args: { param: { attemptId: string } }): Promise<RpcResponse<unknown>> };
        };
        active: { $put(args: { json: { accountId: string } }): Promise<RpcResponse<ChatGptSubscriptionState>> };
        accounts: { ":accountId": { session: { $delete(args: { param: { accountId: string } }): Promise<RpcResponse<ChatGptSignOutResult>> } } };
      };
    };
  };
}

export interface SettingsQueryKeys {
  storageSessions: readonly unknown[];
  sessions: readonly unknown[];
  laps: readonly unknown[];
  cacheStatus: readonly unknown[];
  userTunes: readonly unknown[];
  recordingDirectoryMove: readonly unknown[];
  recordingLayoutMigrationStart: readonly unknown[];
  recordingDirectorySelect: readonly unknown[];
  settings: readonly unknown[];
}

export interface SettingsSoundPreset {
  id: string;
  label: string;
  [key: string]: unknown;
}

/** App-owned components the settings and onboarding screens embed. */
export interface SettingsAppComponents {
  RecordingLayoutMigration: ComponentType<{ compact?: boolean; onSuccessDismissed?: () => void; onPrecedenceChange?: (active: boolean) => void }>;
  SessionCleanupDialog: ComponentType<{ request: SessionCleanupRequest | null; onClose: () => void; onCompleted: (result: SessionCleanupResult) => void }>;
  SessionDownsampleDialog: ComponentType<{ open: boolean; busy: boolean; initialRequest?: SessionDownsampleRequest | null; onClose: () => void; onStarted: () => void }>;
  SessionDownsampleSkipSummary: ComponentType<{ skips: SessionDownsampleSkip[]; title: string }>;
  ReleaseNotes: ComponentType<{ notes: string; className?: string }>;
  ClassificationMigrationMaintenance: ComponentType;
  ProcessingMaintenance: ComponentType;
  AccessSection: ComponentType;
  AccessSetupForm: ComponentType<{ setup?: boolean; protectedAccess?: boolean; overridden?: boolean; language?: string; submitContainer?: HTMLElement | null; onComplete: () => Promise<void> }>;
  LiveEngineerSection: ComponentType;
  LiveEngineerVoiceUpdateCard: ComponentType<{ checkRequest?: number }>;
  LiveEngineerPackageStep: ComponentType;
}

/** App-owned data hooks. */
export interface SettingsDataHooks {
  useSettings: (options?: { enabled?: boolean }) => { displaySettings: DisplaySettings; settingsLoaded: boolean };
  useSaveSettings: () => UseMutationResult<Record<string, unknown>, Error, Record<string, unknown>>;
  useTelemetryStore: <T>(selector: (state: SettingsTelemetryState) => T) => T;
  useDashboardAuth: () => { status: DashboardAuthStatus; refresh: () => Promise<void> };
  useSelectRecordingDirectory: () => UseMutationResult<{ directory: string | null }, Error, string | undefined>;
  useRecordingDirectoryStatus: () => UseQueryResult<RecordingDirectoryMoveStatus, Error>;
  useRecordingLayoutMigration: () => UseQueryResult<RecordingLayoutMigrationStatus, Error>;
  useStartRecordingLayoutMigration: () => UseMutationResult<unknown, Error, string | undefined>;
  useMoveRecordingDirectory: () => UseMutationResult<unknown, Error, string>;
  usePreflightRecordingDirectory: () => UseMutationResult<RecordingDirectoryPreflight, Error, string>;
  useSessionDownsampleStatus: () => UseQueryResult<SessionDownsampleStatus, Error>;
  useSessions: (options?: { allGames?: boolean }) => UseQueryResult<SessionMeta[], Error>;
  useOpponentRemovalStatus: () => UseQueryResult<OpponentRemovalStatus, Error>;
  useStartOpponentRemoval: () => UseMutationResult<unknown, Error, OpponentRemovalRequest>;
  /** Voice-pack state while the onboarding package step is active: `busy` blocks navigation, `ready` means installed. */
  useLiveEngineerVoicePackOnboarding: (active: boolean) => { busy: boolean; ready: boolean };
}

export interface SettingsHost extends SettingsPrimitives, SettingsAppComponents, SettingsDataHooks {
  m: SettingsMessages;
  getLocale: () => string;
  accessErrorMessage: (error: unknown, fallback?: () => string) => string;
  client: SettingsRpcClient;
  authenticatedFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  queryKeys: SettingsQueryKeys;
  uiStore: SettingsUiStore;
  telemetryStore: SettingsTelemetryStore;
  formatBytes: (bytes: number) => string;
  previewRecordingDirectories: (root: string) => { own: string; others: string } | null;
  previewOpponentRemoval: (request: OpponentRemovalRequest) => Promise<OpponentRemovalPreview>;
  applyLocale: (code: string) => void;
  getSteeringLock: () => number;
  getWheelStyle: () => string;
  STEER_LOCK_KEY: string;
  WHEEL_STYLE_KEY: string;
  getSoundEnabled: () => boolean;
  setSoundEnabled: (enabled: boolean) => void;
  getSoundVolume: () => number;
  setSoundVolume: (volume: number) => void;
  getCountdownVolume: () => number;
  setCountdownVolume: (volume: number) => void;
  previewCountdownTone: () => void;
  SOUND_PRESETS: readonly SettingsSoundPreset[];
  getSoundType: () => string;
  setSoundType: (type: string) => void;
  getSoundUrl: () => string;
  setSoundUrl: (url: string) => void;
  playBlip: (pitch?: number) => void;
  previewProximityBeep: (volume: number) => void;
  preloadSound: (url: string) => void;
  removeCachedSound: (url: string) => void;
}
