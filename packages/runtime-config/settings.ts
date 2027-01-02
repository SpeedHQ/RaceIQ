import { LIVE_ENGINEER_CALLOUT_LANGUAGES, LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS, resolveCalloutLanguage, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { normalizeHudHostname } from "@raceiq/shared/platform/network/hud-hostname";
import { resolveDataDir } from "./data-dir";
import { isDesktopStartupOwned, isLaunchOnLoginEnabled } from "./platform/launch-on-login";
import { LOCALE_CODES } from "@raceiq/shared/platform/i18n/locales";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { FLAG_CALLOUT_MODES, type FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import { DEFAULT_SCREEN_STANDINGS_SETTINGS, ScreenStandingsSettingsSchema } from "@raceiq/shared/telemetry/live/screen-standings";
import { radioCalloutsForGame, type RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { TireThresholdOverrides } from "@raceiq/shared/racing/live/tire-thresholds";
import { DEFAULT_RECORDING_FREQUENCY_HZ, isRecordingRetentionPolicyValid } from "@raceiq/shared/platform/runtime/recording-frequency";
import { DEFAULT_RADAR_SENSITIVITY, DEFAULT_BEEP_MAX_FREQUENCY_HZ, RADAR_SENSITIVITY_MIN, RADAR_SENSITIVITY_MAX, BEEP_MAX_FREQUENCY_HZ_MIN, BEEP_MAX_FREQUENCY_HZ_MAX } from "@raceiq/shared/telemetry/live/radar";
import { LOCAL_REASONING_OPTIONS } from "@raceiq/shared/integrations/ai/local-reasoning";
import { OPENAI_REASONING_LEVELS } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { VOICE_CHAT_MODES } from "@raceiq/shared/platform/voice-chat/protocol";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";
import { IS_E2E } from "./env";
import { DEFAULT_OVERLAY_HIDE_HOTKEY, isOverlayHideHotkey } from "./overlay-hide-hotkey";
const SETTINGS_DIR = resolveDataDir();
const SETTINGS_PATH = `${SETTINGS_DIR}/settings.json`;
// Reading settings creates the file, and other modules read them while they load.
const startedWithoutSettings = !existsSync(SETTINGS_PATH);

// `""` retained in the enum only for backwards compatibility with previously
// stored settings files where the user hadn't picked a provider yet. Fresh
// installs and defaults resolve to "" (no provider selected) — the user must
// explicitly pick a provider in Settings before any AI feature runs.
const AiProviderSchema = z.enum(["", "gemini", "openai", "anthropic", "deepseek", "openai-compatible", "chatgpt-subscription"]).default("");

const LocalReasoningSelectionSchema = z.strictObject({
  endpoint: z.string().min(1),
  model: z.string().min(1),
  option: z.enum(LOCAL_REASONING_OPTIONS),
}).nullable().default(null);

const MAX_PAGE_NAME = 40;
const PanelPageSchema = z.object({
  widths: z.record(z.string(), z.number().positive()).default({}),
  railWidth: z.number().positive().nullable().default(null),
  railPanels: z.array(z.string()).optional(),
  order: z.array(z.string()).optional(),
  stacks: z.array(z.array(z.string())).optional(),
  heights: z.record(z.string(), z.number().positive()).optional(),
  docked: z.array(z.string()).optional(),
  preset: z.string().optional(),
  edited: z.boolean().optional(),
  name: z.string().transform((name) => name.slice(0, MAX_PAGE_NAME)).optional(),
});
// Truncated rather than rejected: a failed parse would reset every panel layout through `.catch({})`.
const MAX_EXTRA_PANEL_PAGES = 19;
/** Desktop Replay/Spectate right-panel arrangement: page 1 at the top level, extra dock pages in `pages`. */
export const PanelLayoutSchema = PanelPageSchema.extend({
  pages: z.array(PanelPageSchema).transform((pages) => pages.slice(0, MAX_EXTRA_PANEL_PAGES)).optional(),
  activePage: z.number().int().min(0).optional(),
  knownPresets: z.array(z.string()).optional(),
});
export const PanelLayoutKeySchema = z.string().regex(/^[a-z0-9-]{1,64}$/);

const AppSettingsSchema = z.object({
  onboardingComplete: z.boolean().default(false),
  /** App version in which setup was last completed. Only the server writes it. */
  setupVersion: z.string().default(""),
  /** The driver saved the games step; packs download only when this is true. */
  gamesChosen: z.boolean().default(false),
  driverName: z.string().default(""),
  hudHostname: z.string().trim().toLowerCase().refine(value => normalizeHudHostname(value) !== null).default(""),
  udpPort: z.number().int().min(1024).max(65535).default(5301),
  unit: z.enum(["metric", "imperial"]).default("metric"),
  temperatureUnit: z.enum(["C", "F"]).default("C"),
  // UI + AI output language (ISO code). Drives Paraglide client locale and the
  // AI "respond in <language>" instruction. Keep in sync with packages/shared/platform/i18n/locales.ts
  // and packages/client-platform/project.inlang/settings.json.
  language: z.enum(LOCALE_CODES as [string, ...string[]]).default("en"),
  aiProvider: AiProviderSchema.default(""),
  aiModel: z.string().default(""),
  aiThinkingBudget: z.number().int().min(0).nullable().default(null),
  aiReasoningLevel: z.enum(OPENAI_REASONING_LEVELS).default("medium"),
  aiLocalReasoning: LocalReasoningSelectionSchema,
  chatProvider: AiProviderSchema.default(""),
  chatModel: z.string().default(""),
  chatThinkingBudget: z.number().int().min(0).nullable().default(null),
  chatReasoningLevel: z.enum(OPENAI_REASONING_LEVELS).default("medium"),
  chatSubscriptionReasoningLevel: z.enum(OPENAI_REASONING_LEVELS).nullable().default(null),
  chatLocalReasoning: LocalReasoningSelectionSchema,
  aiChatVoiceMode: z.enum(VOICE_CHAT_MODES).default("auto"),
  // Auto-tune analyst provider/model. Independent of the lap-analysis
  // provider (aiProvider) so the user can point auto-tune at a different
  // model. Reuses the same stored API keys as the analysis section.
  autoTuneProvider: AiProviderSchema.default(""),
  autoTuneModel: z.string().default(""),
  // Driver profiling keeps its provider/model independent from other AI
  // features. Background coaching is opt-in and disabled on fresh installs.
  driverProfileBackgroundEnabled: z.boolean().default(false),
  driverProfileProvider: AiProviderSchema.default(""),
  driverProfileModel: z.string().default(""),
  driverProfileThinkingBudget: z.number().int().min(0).nullable().default(null),
  driverProfileMaxOutputTokens: z.number().int().min(512).max(32768).default(5000),
  // An empty provider uses the AI Chat provider and model.
  raceEngineerProvider: AiProviderSchema.default(""),
  raceEngineerModel: z.string().default(""),
  raceEngineerTalkKey: z.string().default(""),
  raceEngineerWakeWord: z.boolean().default(false),
  // An empty provider uses the AI Chat provider and model.
  paintShopProvider: AiProviderSchema.default(""),
  paintShopModel: z.string().default(""),
  screenStandings: ScreenStandingsSettingsSchema.default(DEFAULT_SCREEN_STANDINGS_SETTINGS),
  localEndpoint: z.string().default("http://localhost:1234/v1"),
  wsRefreshRate: z.enum(["60", "50", "40", "30"]).default("60"),
  // Max render rate for the 3D wireframe Canvas. Throttles gl.render
  // calls to cap GPU/CPU work when the scene is idle or when the user
  // wants to trade smoothness for battery/thermal headroom. 15–120 fps.
  renderFpsCap: z.number().int().min(15).max(120).default(60),
  // Max in-memory cache for parsed lap telemetry, in megabytes. Bounds the
  // size of the per-lap TelemetryPacket[] cache used by analyse/compare/chat
  // workflows. LRU eviction kicks in once the budget is exceeded.
  cacheMaxMB: z.number().int().min(16).max(2048).default(256),
  radioSpotterEnabled: z.boolean().default(false),
  radioRaceEngineerEnabled: z.boolean().default(false),
  radioStaticEnabled: z.boolean().default(true),
  radioVolume: z.number().min(0).max(1).default(0.8),
  radioProximityBeepVolume: z.number().min(0).max(1).default(0.5),
  radioProximityRadarSensitivity: z.number().min(RADAR_SENSITIVITY_MIN).max(RADAR_SENSITIVITY_MAX).default(DEFAULT_RADAR_SENSITIVITY),
  radioProximityBeepMaxFrequencyHz: z.number().min(BEEP_MAX_FREQUENCY_HZ_MIN).max(BEEP_MAX_FREQUENCY_HZ_MAX).default(DEFAULT_BEEP_MAX_FREQUENCY_HZ),
  radioStationaryCalloutsEnabled: z.boolean().default(true),
  radioGameCallouts: z.partialRecord(GameIdSchema, z.object({
    spotter: z.boolean().optional(),
    raceEngineer: z.boolean().optional(),
    stationaryCallouts: z.boolean().optional(),
  })).default({}),
  radioFlagCallouts: z.partialRecord(GameIdSchema, z.enum(FLAG_CALLOUT_MODES)).default({}),
  pocketTtsPath: z.string().default(""),
  liveEngineerVoiceIds: z.partialRecord(z.enum(LIVE_ENGINEER_CALLOUT_LANGUAGES), z.string()).default({}),
  liveEngineerCalloutLanguage: z.enum(LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS).default("default"),
  // Automatic deletion of raw captures is opt-in; session/lap metadata remains.
  recordingDirectory: z.string().nullable().default(null),
  recordingFrequencyHz: z.union([z.literal(50), z.literal(60), z.literal(70), z.literal(80), z.literal(90), z.literal(100)]).default(DEFAULT_RECORDING_FREQUENCY_HZ),
  recordLmuOpponents: z.boolean().default(true),
  sessionCleanupEnabled: z.boolean().default(false),
  sessionCleanupAgeDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]).default(90),
  opponentRemovalEnabled: z.boolean().default(false),
  opponentRemovalAgeDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(180), z.literal(365)]).default(30),
  sessionDownsampleEnabled: z.boolean().default(false),
  sessionDownsampleAgeDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]).default(30),
  sessionDownsampleFrequencyHz: z.union([z.literal(50), z.literal(60), z.literal(70), z.literal(80), z.literal(90), z.literal(100)]).default(50),
  pitLaneLossSeconds: z.number().finite().min(0).max(100_000).default(20),
  pitServiceBaseSeconds: z.number().finite().min(0).max(100_000).default(5),
  pitFuelSecondsPerUnit: z.number().finite().min(0).max(100_000).default(0),
  pitTyreChangeSeconds: z.number().finite().min(0).max(100_000).default(0),
  pitEnergySecondsPerFraction: z.number().finite().min(0).max(100_000).default(0),
  pitRepairSeconds: z.number().finite().min(0).max(100_000).nullable().default(null),
  autoRacePlanEnabled: z.boolean().default(true),
  tireThresholdOverrides: z.partialRecord(
    GameIdSchema,
    z.record(z.string(), z.object({
      cliffPct: z.number().finite().min(0).max(100),
      deadPct: z.number().finite().min(0).max(100),
    }).refine((thresholds) => thresholds.deadPct < thresholds.cliffPct, {
      message: "deadPct must be below cliffPct",
    })),
  ).default({}),
  iracingCaptureEnabled: z.boolean().default(false),
  hiddenGames: z.array(z.string()).default([]),
  launchOnLogin: z.boolean().default(false),
  // Community-tunes CDN sync bookkeeping. Not user-facing; written by the
  // sync job (packages/backend-core/tunes/community-sync.ts) to skip unchanged manifests.
  communityTunesVersion: z.string().nullable().default(null),
  communityTunesSyncedAt: z.string().nullable().default(null),
  // Keyed by workspace (`replay-panel-width`, `spectate-panel-width`). A malformed
  // entry resets layouts instead of failing the whole settings file.
  panelLayouts: z.record(PanelLayoutKeySchema, PanelLayoutSchema).catch({}),
  // The single overlay layout from before layouts were per game. Never written; kept as a backup
  // after its carry-over (packages/overlays/server/overlay-settings.ts).
  overlayLayout: z.unknown().default(null),
  // Named layout presets, stored raw and validated leniently on read
  // (packages/overlays/server/preset-store.ts).
  overlayPresets: z.unknown().default(null),
  // Active layout per game, stored raw and validated leniently on read
  // (packages/overlays/server/layout-store.ts). Null until the carry-over has run.
  overlayActiveLayouts: z.unknown().default(null),
  // Last game seen running; its overlay layout stays displayed after the game exits.
  overlayLastGameId: GameIdSchema.nullable().default(null).catch(null),
  // Whether overlay windows were running when the app last closed.
  experimentWidgetOfferDismissed: z.boolean().default(false),
  experimentLapCallouts: z.boolean().default(false),
  overlayHostRunning: z.boolean().default(false),
  // Global hotkey that hides game overlays while they run. Invalid stored values reset to the default.
  overlayHideHotkey: z.string().refine(isOverlayHideHotkey).catch(DEFAULT_OVERLAY_HIDE_HOTKEY),
});

/** Releases before 1.0.0 drop settings they do not know, so a driver who goes back to one would lose these two. */
const SETUP_STATE_PATH = `${SETTINGS_DIR}/setup-state.json`;
const SetupStateSchema = AppSettingsSchema.pick({ setupVersion: true, gamesChosen: true });

function readSetupState(): z.infer<typeof SetupStateSchema> | null {
  if (!existsSync(SETUP_STATE_PATH)) return null;
  try {
    return SetupStateSchema.parse(JSON.parse(readFileSync(SETUP_STATE_PATH, "utf-8")));
  } catch (err) {
    console.error(`[Settings] Failed to load ${SETUP_STATE_PATH}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

function writeAtomically(path: string, content: unknown): void {
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(content, null, 2)}\n`);
  renameSync(tmpPath, path);
}

/** End-to-end tests start the app as a later version. */
export const RUNNING_APP_VERSION = (IS_E2E && process.env.RACEIQ_APP_VERSION) || APP_VERSION;

const isVersion1 = (version: string) => Number.parseInt(version, 10) >= 1;

/** Everyone completes the wizard once on 1.0.0 or later, also after completing it on an earlier version. */
export function isSetupDue({ onboardingComplete, setupVersion }: Pick<AppSettings, "onboardingComplete" | "setupVersion">): boolean {
  return !onboardingComplete || (isVersion1(RUNNING_APP_VERSION) && !isVersion1(setupVersion));
}

/** Testers of versions before 1.0.0 finished setup without a games step that saves `gamesChosen`. */
export function areGamesChosen({ onboardingComplete, gamesChosen }: Pick<AppSettings, "onboardingComplete" | "gamesChosen">): boolean {
  return gamesChosen || (onboardingComplete && !isVersion1(RUNNING_APP_VERSION));
}

const DEFAULTS: AppSettings = AppSettingsSchema.parse({});

export type AppSettings = z.infer<typeof AppSettingsSchema>;

let cachedSettings = DEFAULTS;
let loadFailed = false;

/** True when the last load fell back to defaults because the file was unreadable; saving then would overwrite it. */
export function didSettingsLoadFail(): boolean {
  return loadFailed;
}

/** In-memory settings view for live consumers; never performs filesystem I/O. */
export function getTireThresholdOverrides(): TireThresholdOverrides {
  return cachedSettings.tireThresholdOverrides;
}

/** In-memory proximity beep settings for the live beeper; never performs filesystem I/O. */
export function getProximityBeepSettings(): { volume: number; sensitivity: number; maxFrequencyHz: number } {
  return {
    volume: cachedSettings.radioProximityBeepVolume,
    sensitivity: cachedSettings.radioProximityRadarSensitivity,
    maxFrequencyHz: cachedSettings.radioProximityBeepMaxFrequencyHz,
  };
}

/** In-memory flag for keeping race engineer callouts running while the player car is stationary; never performs filesystem I/O. */
export function getStationaryCalloutsEnabled(gameId: GameId): boolean {
  return getRadioCallouts(gameId).stationaryCallouts;
}

/** In-memory radio callout choices for a game; never performs filesystem I/O. */
export function getRadioCallouts(gameId: GameId): Required<RadioGameCallouts> {
  return radioCalloutsForGame(cachedSettings, gameId);
}

/** Race Engineer questions use their own provider, else the AI Chat one; without either nothing can answer. Never performs filesystem I/O. */
export function hasRaceEngineerProvider(): boolean {
  return cachedSettings.raceEngineerProvider !== "" || cachedSettings.chatProvider !== "";
}

/** In-memory flag callout mode for a game; never performs filesystem I/O. */
export function getFlagCalloutMode(gameId: GameId): FlagCalloutMode {
  return cachedSettings.radioFlagCallouts[gameId] ?? "all";
}

/** In-memory callout language for the live engineer; never performs filesystem I/O. */
export function getLiveEngineerCalloutLanguage(): LiveEngineerCalloutLanguage {
  return resolveCalloutLanguage(cachedSettings.liveEngineerCalloutLanguage, cachedSettings.language);
}

function ensureSettingsDir(): void {
  if (!existsSync(SETTINGS_DIR)) {
    mkdirSync(SETTINGS_DIR, { recursive: true });
  }
}

/** A fresh install had no settings file when this process started. */
export function isFirstRun(): boolean {
  return startedWithoutSettings;
}

export function loadSettings(options: { syncLaunchOnLogin?: boolean } = {}): AppSettings {
  ensureSettingsDir();
  if (!existsSync(SETTINGS_PATH)) {
    saveSettings(DEFAULTS);
    cachedSettings = { ...DEFAULTS };
    return { ...DEFAULTS };
  }
  try {
    const raw = readFileSync(SETTINGS_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed.setupVersion === undefined && parsed.gamesChosen === undefined) Object.assign(parsed, readSetupState());
    if (parsed.aiReasoningLevel === undefined && typeof parsed.aiReasoningEnabled === "boolean") {
      parsed.aiReasoningLevel = parsed.aiReasoningEnabled ? "medium" : "none";
    }
    if (parsed.chatReasoningLevel === undefined && typeof parsed.chatReasoningEnabled === "boolean") {
      parsed.chatReasoningLevel = parsed.chatReasoningEnabled ? "medium" : "none";
    }

    // Migrate legacy speedUnit/temperatureUnit → unit + temperatureUnit
    if (!parsed.unit && parsed.speedUnit) {
      parsed.unit = parsed.speedUnit === "mph" ? "imperial" : "metric";
    }
    if (parsed.temperatureUnit !== "C" && parsed.temperatureUnit !== "F") {
      parsed.temperatureUnit = parsed.unit === "imperial" ? "F" : "C";
    }
    // Migrate legacy claude-cli provider → gemini
    if (parsed.aiProvider === "claude-cli") {
      parsed.aiProvider = "gemini";
    }
    if (parsed.autoTuneProvider === "claude-cli") {
      parsed.autoTuneProvider = "gemini";
    }
    // Migrate the shipped Local provider ID to OpenAI-compatible.
    for (const providerKey of ["aiProvider", "chatProvider", "autoTuneProvider", "driverProfileProvider"]) {
      if (parsed[providerKey] === "local") parsed[providerKey] = "openai-compatible";
    }
    // Seed auto-tune provider/model from the legacy shared analysis provider
    // for settings written before auto-tune had its own entry.
    if (parsed.autoTuneProvider === undefined && parsed.aiProvider !== undefined) {
      parsed.autoTuneProvider = parsed.aiProvider;
    }
    if (parsed.autoTuneModel === undefined && parsed.aiModel !== undefined) {
      parsed.autoTuneModel = parsed.aiModel;
    }
    if (typeof parsed.liveEngineerVoiceId === "string" && parsed.liveEngineerVoiceId !== "" && parsed.liveEngineerVoiceIds === undefined) {
      parsed.liveEngineerVoiceIds = { en: parsed.liveEngineerVoiceId };
    }
    delete parsed.liveEngineerVoiceId;
    if (!(LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS as readonly unknown[]).includes(parsed.liveEngineerCalloutLanguage)) {
      delete parsed.liveEngineerCalloutLanguage;
    }
    // Strip legacy color-threshold fields — now owned by game adapters
    delete parsed.tireTempCelsiusThresholds;
    delete parsed.tireTemperatureThresholds;
    delete parsed.tireHealthThresholds;
    delete parsed.suspensionThresholds;
    // Migrate removed Codex provider selections to an unconfigured state.
    for (const [providerKey, modelKey] of [
      ["aiProvider", "aiModel"],
      ["chatProvider", "chatModel"],
      ["autoTuneProvider", "autoTuneModel"],
      ["driverProfileProvider", "driverProfileModel"],
    ] as const) {
      if (parsed[providerKey] === "codex") {
        parsed[providerKey] = "";
        parsed[modelKey] = "";
      }
    }

    const result = AppSettingsSchema.parse(parsed);
    if (!isRecordingRetentionPolicyValid(result)) {
      console.error("[Settings] Conflicting retention policies; automatic deletion disabled");
      result.sessionCleanupEnabled = false;
    }
    // Never mirror or mutate the shell's startup entry from backend settings.
    if (isDesktopStartupOwned()) {
      if (result.launchOnLogin) {
        result.launchOnLogin = false;
        try {
          saveSettings(result);
        } catch (err) {
          console.error("[Settings] Failed to reconcile desktop startup setting:", err instanceof Error ? err.message : err);
        }
      }
    } else if (options.syncLaunchOnLogin !== false) {
      result.launchOnLogin = isLaunchOnLoginEnabled();
    }
    cachedSettings = result;
    loadFailed = false;
    return result;
  } catch (err) {
    console.error(`[Settings] Failed to load ${SETTINGS_PATH}:`, err instanceof Error ? err.message : err);
    cachedSettings = { ...DEFAULTS };
    loadFailed = true;
    return { ...DEFAULTS };
  }
}

const settingsSavedListeners = new Set<() => void>();

/** Other threads hold their own settings cache and must reload it after a save. */
export function subscribeSettingsSaved(listener: () => void): () => void {
  settingsSavedListeners.add(listener);
  return () => { settingsSavedListeners.delete(listener); };
}

export function saveSettings(settings: AppSettings): void {
  ensureSettingsDir();
  // Validate before writing
  const validated = AppSettingsSchema.parse(isDesktopStartupOwned() ? { ...settings, launchOnLogin: false } : settings);
  if (!isRecordingRetentionPolicyValid(validated)) {
    throw new Error("Automatic deletion must be scheduled after automatic downsampling.");
  }
  if (validated.setupVersion !== cachedSettings.setupVersion || validated.gamesChosen !== cachedSettings.gamesChosen) {
    writeAtomically(SETUP_STATE_PATH, { setupVersion: validated.setupVersion, gamesChosen: validated.gamesChosen });
  }
  writeAtomically(SETTINGS_PATH, validated);
  cachedSettings = validated;
  loadFailed = false;
  for (const listener of settingsSavedListeners) listener();
}

/** Persisted community-tunes sync state (manifest version + last sync time). */
export function getCommunityTunesSyncState(): {
  version: string | null;
  syncedAt: string | null;
} {
  const s = loadSettings();
  return {
    version: s.communityTunesVersion,
    syncedAt: s.communityTunesSyncedAt,
  };
}

/** Persist the manifest version and sync timestamp after a successful sync. */
export function setCommunityTunesSyncState(version: string): void {
  const s = loadSettings();
  s.communityTunesVersion = version;
  s.communityTunesSyncedAt = new Date().toISOString();
  saveSettings(s);
}

/** A client sends only what it changes, and a default would reset the rest. */
const partialScreenStandingsGame = ScreenStandingsSettingsSchema.shape["fm-2023"].unwrap().extend({
  enabled: z.boolean(),
  region: ScreenStandingsSettingsSchema.shape["fm-2023"].unwrap().shape.region.unwrap(),
}).partial();
const PartialScreenStandingsSchema = z.object({ "fm-2023": partialScreenStandingsGame, "ac-evo": partialScreenStandingsGame }).partial();
export type PartialScreenStandings = z.infer<typeof PartialScreenStandingsSchema>;

/**
 * Schema for partial updates from the API. The server sets `setupVersion` itself. Overlay fields are omitted (and so stripped):
 * only /api/overlays/active-layout, /api/overlays/presets, /api/overlays/host/hide-hotkey and the overlay stores may write them.
 */
export const PartialSettingsSchema = AppSettingsSchema.omit({ setupVersion: true, overlayLayout: true, overlayPresets: true, overlayActiveLayouts: true, overlayLastGameId: true, overlayHostRunning: true, overlayHideHotkey: true }).partial().extend({ keepRunningWhenClosed: z.boolean().optional(), screenStandings: PartialScreenStandingsSchema.optional() });
