import type { ScreenStandingsSettings } from "../../telemetry/live/screen-standings";
import type { LiveEngineerCalloutLanguage, LiveEngineerCalloutLanguageSetting } from "../i18n/callout-languages";
import type { GameId } from "../../games/ids";
import type { FlagCalloutMode } from "../../racing/flag-sector-scope";
import type { RadioGameCallouts } from "../../racing/radio-callouts";
import type { AiProvider } from "../../integrations/ai/providers";
import type { LocalReasoningSelection } from "../../integrations/ai/local-reasoning";
import type { OpenAiReasoningLevel } from "../../integrations/ai/openai-reasoning";
import type { RecordingFrequencyHz } from "./recording-frequency";
import type { VoiceChatMode } from "../voice-chat/protocol";
import type { TireThresholdOverrides } from "../../racing/live/tire-thresholds";

/** Desktop right-panel arrangement. Mobile view keeps its own browser-local tab order. */
export interface ReplayPanelLayout {
  widths: Record<string, number>;
  railWidth: number | null;
  railPanels?: string[];
  order?: string[];
  /** Panels sharing one column, top to bottom. */
  stacks?: string[][];
  /** Relative heights of stacked panels within their column. */
  heights?: Record<string, number>;
  /** Panels in the dock, docked or collapsed to a tab. Absent on layouts saved before the dock was editable. */
  docked?: string[];
  /** Built-in page this page shows; such a page is read-only and takes its preset's panels. User pages have none. */
  preset?: string;
  /** Legacy: a built-in page rearranged before built-in pages became read-only; it is read as a user page. */
  edited?: boolean;
  /** The driver's name for a page of their own; unnamed pages read "Page n". */
  name?: string;
  /** Pages 2…n; the top-level fields are always page 1. */
  pages?: ReplayPanelPage[];
  /** 0 is page 1, 1 is `pages[0]`; out of range means page 1. */
  activePage?: number;
  /** Premade pages this layout has already been offered, so a deleted one is not added back. */
  knownPresets?: string[];
}
export type ReplayPanelPage = Omit<ReplayPanelLayout, "pages" | "activePage" | "knownPresets">;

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
  /** LM Studio thinking choice for lap and Compare analysis; null is the model default. */
  aiLocalReasoning: LocalReasoningSelection | null;
  chatProvider: AiProvider | "";
  chatModel: string;
  chatThinkingBudget: number | null;
  chatReasoningLevel: OpenAiReasoningLevel;
  chatSubscriptionReasoningLevel: OpenAiReasoningLevel | null;
  /** LM Studio thinking choice for AI chats; null is the model default. */
  chatLocalReasoning: LocalReasoningSelection | null;
  /** Voice mode of the in-app AI chats: the last one the user chose. Not for Race Engineer radio. */
  aiChatVoiceMode: VoiceChatMode;
  autoTuneProvider: AiProvider | "";
  autoTuneModel: string;
  /** Empty uses the AI Chat provider and model. */
  raceEngineerProvider: AiProvider | "";
  raceEngineerModel: string;
  raceEngineerTalkKey: string;
  /** Applies while the voice mode is hands-free. */
  raceEngineerWakeWord: boolean;
  /** Whether the driver last started or stopped voice; null until he does either. */
  raceEngineerVoice: "on" | "off" | null;
  /** Reading the in-game standings board from the screen, for each game. */
  screenStandings: ScreenStandingsSettings;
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
  opponentRemovalEnabled: boolean;
  opponentRemovalAgeDays: 7 | 30 | 90 | 180 | 365;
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
  /** The driver saved the games step of setup. */
  gamesChosen?: boolean;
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
  experimentLapCallouts: boolean;
  experimentWidgetOfferDismissed?: boolean;
}
