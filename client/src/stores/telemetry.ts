import { createStore, useSelector, type StoreActionMap } from "@tanstack/react-store";
import { advanceReprocess, beginReprocess, completeReprocess, dismissReprocess, failReprocess, initialReprocessState, type ReprocessState } from "@/lib/reprocess-state";
import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveTelemetryView } from "../lib/live-telemetry-view";
import { buildLiveTelemetryView } from "../lib/live-telemetry-view";
import { DEFAULT_RECORDING_FREQUENCY_HZ, type RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import type { LmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import type { ReplayPanelLayout } from "@raceiq/lap-replay/contracts";
export interface DisplaySettings {
  recordingDirectory: string | null;
  recordingFrequencyHz: RecordingFrequencyHz;
  recordLmuOpponents: boolean;
  unit: "metric" | "imperial";
  temperatureUnit: "C" | "F";
  aiProvider: AiProvider;
  aiModel: string;
  aiThinkingBudget: number | null;
  aiReasoningLevel: OpenAiReasoningLevel;
  chatProvider: AiProvider;
  chatModel: string;
  chatThinkingBudget: number | null;
  chatReasoningLevel: OpenAiReasoningLevel;
  chatSubscriptionReasoningLevel: OpenAiReasoningLevel | null;
  autoTuneProvider: AiProvider;
  autoTuneModel: string;
  localEndpoint: string;
  wsRefreshRate: string;
  /** Max 3D Canvas render rate for the analyse wireframe (15–120 fps). */
  renderFpsCap: number;
  /** Max in-memory parsed-lap cache, in megabytes. */
  cacheMaxMB: number;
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
  /** Whether to launch RaceIQ automatically on Windows login */
  launchOnLogin?: boolean;
  /** UI + AI output language (ISO code, e.g. "en", "de"). */
  language?: string;
  /** True when running as compiled exe, false in dev (bun run dev) */
  isCompiled?: boolean;
  /** Whether the backend can manage launch on login on this host. */
  launchOnLoginSupported?: boolean;
  /** Which process owns launch on login. */
  launchOnLoginOwner?: "desktop" | "server";
  /** Desktop Replay/Spectate right-panel layouts by workspace key. */
  panelLayouts?: Record<string, ReplayPanelLayout>;
}

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  recordingDirectory: null,
  recordingFrequencyHz: DEFAULT_RECORDING_FREQUENCY_HZ,
  recordLmuOpponents: true,
  unit: "metric",
  temperatureUnit: "C",
  aiProvider: "gemini",
  aiModel: "",
  aiThinkingBudget: null,
  aiReasoningLevel: "medium",
  chatProvider: "gemini",
  chatModel: "",
  chatThinkingBudget: null,
  chatReasoningLevel: "medium",
  chatSubscriptionReasoningLevel: null,
  autoTuneProvider: "gemini",
  autoTuneModel: "",
  localEndpoint: "http://localhost:1234/v1",
  wsRefreshRate: "60",
  renderFpsCap: 60,
  cacheMaxMB: 256,
  sessionCleanupEnabled: false,
  sessionCleanupAgeDays: 90,
  sessionDownsampleEnabled: false,
  sessionDownsampleAgeDays: 30,
  sessionDownsampleFrequencyHz: 50,
  language: "en",
};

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

export interface ServerStatus {
  udpPps: number;
  /** Telemetry packets/sec accepted by the common live pipeline. */
  telemetryPps: number;
  isRaceOn: boolean;
  droppedPackets: number;
  udpPort: number;
  detectedGame: { id: string; name: string } | null;
  currentSession: {
    id: number;
    carId: string;
    trackId: string;
  } | null;
}


export interface TelemetryState {
  connected: boolean;
  telemetrySchema: LiveTelemetrySchemaMessageV1 | null;
  telemetryFrame: LiveTelemetryFrameMessageV1 | null;
  telemetryView: LiveTelemetryView | null;
  lmuLiveContext: LmuLiveContextWire | null;
  packetsPerSec: number;
  /** Full server status pushed via WebSocket */
  serverStatus: ServerStatus | null;
  /** UDP packets/sec reported by server (includes non-race packets) */
  udpPps: number;
  /** Whether the game is actively in a race session */
  isRaceOn: boolean;
  /** Timestamp of last UDP activity (for grace period) */
  lastUdpAt: number;
  /** Server-computed live sector data */
  sectors: LiveSectorData | null;
  /** Server-computed pit strategy data */
  pit: LivePitData | null;
  /** Current speed/distance unit system */
  unitSystem: "metric" | "imperial";
  /** Current temperature unit */
  temperatureUnit: "C" | "F";
  /** Version string if a server update is available, null otherwise */
  updateAvailable: string | null;
  /** Update progress tracking */
  updateProgress: {
    stage: "downloading" | "installing" | "reconnecting" | "complete";
    percent: number;
  } | null;
  /** Cached version info from /api/version */
  versionInfo: VersionInfo | null;
  /** Server-pushed recorded laps for the current session's track+car */
  sessionLaps: LapMeta[];
  /** Stale race-result notification — null if current or dismissed */
  staleRaceResults: { sessionCount: number; currentVersion: string } | null;
  /** Active race-result reconciliation progress */
  raceResultReprocessProgress: { done: number; total: number } | null;
  /** Legacy unprefixed progress slot retained for state-shape compatibility. */
  reprocessProgress: { done: number; total: number } | null;
  /** Race-result reconciliation error, if the latest attempt failed */
  raceResultReprocessError: string | null;
  staleLapDetection: { sessionCount: number; currentVersion: string } | null;
  /** Latest live recording lifecycle per session, retained across reconnects. */
  liveCaptureLifecycles: Record<number, { sessionId: number; gameId: string; captureEpoch: string; phase: "recording" | "finalizing" | "sealed" | "failed"; error?: string }>;
  /** Failure reported before a recording identity was established. */
  liveCaptureError: string | null;
  /** Latest opponent recording failure warning. */
  opponentRecordingError: string | null;
  reprocessState: ReprocessState;
  /** Live Tuning Dashboard: transient per-packet issues from the latest broadcast
   *  (only populated while `POST /api/live-analysis {enabled:true}` is active). */
  liveIssues: TuneIssue[];
  devState: unknown | null;
  devStatePaused: boolean;
  devStateConsumers: number;
}

const initialTelemetryState = {
  connected: false,
  telemetrySchema: null,
  telemetryFrame: null,
  telemetryView: null,
  lmuLiveContext: null,
  sectors: null,
  pit: null,
  packetsPerSec: 0,
  serverStatus: null,
  udpPps: 0,
  isRaceOn: false,
  lastUdpAt: 0,
  unitSystem: "metric",
  temperatureUnit: "C",
  updateAvailable: null,
  updateProgress: null,
  versionInfo: null,
  sessionLaps: [],
  staleRaceResults: null,
  raceResultReprocessProgress: null,
  reprocessProgress: null,
  raceResultReprocessError: null,
  staleLapDetection: null,
  liveCaptureLifecycles: {},
  liveCaptureError: null,
  opponentRecordingError: null,
  reprocessState: initialReprocessState,

  liveIssues: [],
  devState: null,
  devStatePaused: false,
  devStateConsumers: 0,
} as TelemetryState;

export interface TelemetryActions extends StoreActionMap {
  setConnected: (connected: boolean) => void;
  setTelemetrySchema: (schema: LiveTelemetrySchemaMessageV1) => void;
  setTelemetryFrame: (frame: LiveTelemetryFrameMessageV1) => void;
  setLmuLiveContext: (context: LmuLiveContextWire) => void;
  setSectors: (sectors: LiveSectorData) => void;
  setPit: (pit: LivePitData) => void;
  setLiveIssues: (issues: TuneIssue[]) => void;
  clearTelemetry: (preserveSchema?: boolean) => void;
  setPacketsPerSec: (pps: number) => void;
  setServerStatus: (status: ServerStatus | null) => void;
  setSessionLaps: (laps: LapMeta[]) => void;
  setUpdateAvailable: (version: string | null) => void;
  setUpdateProgress: (progress: TelemetryState["updateProgress"]) => void;
  setVersionInfo: (info: VersionInfo) => void;
  setStaleRaceResults: (data: { sessionCount: number; currentVersion: string } | null) => void;
  setRaceResultReprocessProgress: (progress: { done: number; total: number } | null) => void;
  setRaceResultReprocessError: (error: string | null) => void;
  setLiveCaptureLifecycle: (lifecycle: NonNullable<TelemetryState["liveCaptureLifecycles"][number]>) => void;
  beginReprocess: (total: number) => void;
  completeReprocess: () => void;
  failReprocess: (message: string) => void;
  dismissReprocess: () => void;
  incrementReprocessProgress: () => void;
  setDevState: (state: unknown) => void;
  toggleDevStatePause: () => void;
  acquireDevState: () => () => void;
  setDisplayUnits: (unit: "metric" | "imperial", temperatureUnit: "C" | "F") => void;
  setOpponentRecordingError: (error: string | null) => void;
}

export const telemetryStore = createStore(initialTelemetryState, (store): TelemetryActions => ({
  setConnected: (connected) =>
    store.setState((prev) =>
      connected && prev.updateProgress?.stage === "reconnecting" ? { ...prev, connected, updateProgress: { stage: "complete", percent: 100 }, updateAvailable: null } : { ...prev, connected },
    ),
  setSectors: (sectors) => store.setState((prev) => ({ ...prev, sectors })),
  setPit: (pit) => store.setState((prev) => ({ ...prev, pit })),
  setSessionLaps: (sessionLaps) => store.setState((prev) => ({ ...prev, sessionLaps })),
  setLiveIssues: (liveIssues) => store.setState((prev) => ({ ...prev, liveIssues })),
  setTelemetrySchema: (telemetrySchema) =>
    store.setState((prev) => (prev.telemetrySchema?.schemaId === telemetrySchema.schemaId ? { ...prev, telemetrySchema } : { ...prev, telemetrySchema, telemetryFrame: null, telemetryView: null, lmuLiveContext: null })),
  setTelemetryFrame: (telemetryFrame) =>
    store.setState((prev) => {
      const changedSession = prev.telemetryFrame?.sessionId !== telemetryFrame.sessionId || prev.telemetryFrame?.streamId !== telemetryFrame.streamId;
      const lmuLiveContext = telemetryFrame.lmu ?? (changedSession ? null : prev.lmuLiveContext);
      const telemetryView = prev.telemetrySchema ? (buildLiveTelemetryView(prev.telemetrySchema, telemetryFrame) ?? null) : null;
      return {
        ...prev,
        telemetryFrame,
        lmuLiveContext,
        telemetryView: telemetryView ? { ...telemetryView, ...(lmuLiveContext ? { lmu: lmuLiveContext } : {}) } : null,
        sectors: telemetryFrame.context.sectors ?? null,
        pit: telemetryFrame.context.pit ?? null,
        liveIssues: [...(telemetryFrame.context.liveIssues ?? [])],
      };
    }),
  setLmuLiveContext: (context) =>
    store.setState((prev) => ({
      ...prev,
      lmuLiveContext: context,
      telemetryView: prev.telemetryView ? { ...prev.telemetryView, lmu: context } : null,
    })),
  clearTelemetry: (preserveSchema = false) => store.setState((prev) => ({ ...prev, telemetryFrame: null, telemetryView: null, lmuLiveContext: null, telemetrySchema: preserveSchema ? prev.telemetrySchema : null, sectors: null, pit: null, liveIssues: [] })),
  setPacketsPerSec: (packetsPerSec) => store.setState((prev) => ({ ...prev, packetsPerSec })),
  setServerStatus: (status) =>
    store.setState((prev) =>
      status
        ? { ...prev, serverStatus: status, udpPps: status.udpPps, isRaceOn: status.isRaceOn, lastUdpAt: status.udpPps > 0 ? Date.now() : prev.lastUdpAt }
        : { ...prev, serverStatus: null, udpPps: 0, isRaceOn: false },
    ),
  setUpdateAvailable: (version) => store.setState((prev) => ({ ...prev, updateAvailable: version })),
  setStaleRaceResults: (data) => store.setState((prev) => ({ ...prev, staleRaceResults: data })),
  setRaceResultReprocessProgress: (progress) => store.setState((prev) => ({ ...prev, raceResultReprocessProgress: progress })),
  setRaceResultReprocessError: (error) => store.setState((prev) => ({ ...prev, raceResultReprocessError: error })),
  setLiveCaptureLifecycle: (lifecycle) => store.setState((prev) => {
    const liveCaptureLifecycles = { ...prev.liveCaptureLifecycles, [lifecycle.sessionId]: lifecycle };
    const ids = Object.keys(liveCaptureLifecycles);
    if (ids.length > 128) delete liveCaptureLifecycles[Number(ids[0])];
    return { ...prev, liveCaptureLifecycles, liveCaptureError: null };
  }),
  setOpponentRecordingError: (opponentRecordingError) => store.setState((prev) => ({ ...prev, opponentRecordingError })),
  setStaleLapDetection: (data) => store.setState((prev) => ({ ...prev, staleLapDetection: data })),

  beginReprocess: (total) => store.setState((prev) => ({ ...prev, reprocessState: beginReprocess(prev.reprocessState, total) })),
  completeReprocess: () => store.setState((prev) => ({ ...prev, reprocessState: completeReprocess(prev.reprocessState) })),
  failReprocess: (message) => store.setState((prev) => ({ ...prev, reprocessState: failReprocess(prev.reprocessState, message) })),
  dismissReprocess: () => store.setState((prev) => ({ ...prev, reprocessState: dismissReprocess(prev.reprocessState) })),
  incrementReprocessProgress: () => store.setState((prev) => ({ ...prev, reprocessState: advanceReprocess(prev.reprocessState) })),
  setUpdateProgress: (progress) => store.setState((prev) => ({ ...prev, updateProgress: progress })),
  setVersionInfo: (info) => store.setState((prev) => ({ ...prev, versionInfo: info })),
  setDevState: (state) => {
    if (store.get().devStatePaused) return;
    store.setState((prev) => ({ ...prev, devState: state }));
  },
  toggleDevStatePause: () => store.setState((prev) => ({ ...prev, devStatePaused: !prev.devStatePaused })),
  acquireDevState: () => {
    store.setState((prev) => ({ ...prev, devStateConsumers: prev.devStateConsumers + 1 }));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      store.setState((prev) => ({ ...prev, devStateConsumers: prev.devStateConsumers - 1 }));
    };
  },
  setDisplayUnits: (unit, temperatureUnit) => store.setState((prev) => ({ ...prev, unitSystem: unit, temperatureUnit })),
}));

export function useTelemetryStore<T>(selector: (state: TelemetryState) => T): T {
  return useSelector(telemetryStore, selector, { compare: Object.is });
}
