import { DEFAULT_SCREEN_STANDINGS_SETTINGS } from "@raceiq/shared/telemetry/live/screen-standings";
import { createStore, useSelector, type StoreActionMap } from "@tanstack/react-store";
import type { LapReprocessProgressNotification } from "@raceiq/shared/racing/laps/lap-reprocess";
import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { buildLiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { DEFAULT_RECORDING_FREQUENCY_HZ } from "@raceiq/shared/platform/runtime/recording-frequency";
import { DEFAULT_BEEP_MAX_FREQUENCY_HZ, DEFAULT_RADAR_SENSITIVITY } from "@raceiq/shared/telemetry/live/radar";
import type { LmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import type { RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";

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
  aiLocalReasoning: null,
  chatProvider: "gemini",
  chatModel: "",
  chatThinkingBudget: null,
  aiChatVoiceMode: "auto",
  chatReasoningLevel: "medium",
  chatSubscriptionReasoningLevel: null,
  chatLocalReasoning: null,
  raceEngineerProvider: "",
  raceEngineerModel: "",
  raceEngineerTalkKey: "",
  raceEngineerWakeWord: false,
  raceEngineerVoice: null,
  screenStandings: DEFAULT_SCREEN_STANDINGS_SETTINGS,
  autoTuneProvider: "gemini",
  autoTuneModel: "",
  localEndpoint: "http://localhost:1234/v1",
  wsRefreshRate: "60",
  renderFpsCap: 60,
  cacheMaxMB: 256,
  radioSpotterEnabled: false,
  radioRaceEngineerEnabled: false,
  radioStaticEnabled: true,
  radioVolume: 0.8,
  radioStationaryCalloutsEnabled: true,
  radioGameCallouts: {},
  experimentLapCallouts: false,
  radioFlagCallouts: {},
  radioProximityBeepVolume: 0.5,
  radioProximityRadarSensitivity: DEFAULT_RADAR_SENSITIVITY,
  radioProximityBeepMaxFrequencyHz: DEFAULT_BEEP_MAX_FREQUENCY_HZ,
  pocketTtsPath: "",
  liveEngineerVoiceIds: {},
  liveEngineerCalloutLanguage: "default",
  sessionCleanupEnabled: false,
  sessionCleanupAgeDays: 90,
  opponentRemovalEnabled: false,
  opponentRemovalAgeDays: 30,
  sessionDownsampleEnabled: false,
  sessionDownsampleAgeDays: 30,
  sessionDownsampleFrequencyHz: 50,
  language: "en",
};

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
  /** Whether the server chose this window to play the sector sounds. */
  isSectorSoundOwner: boolean;
  /** Server-computed pit strategy data */
  pit: LivePitData | null;
  raceStrategySnapshot: RaceStrategySnapshot | null;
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
  /** Server-reported lap re-detection progress; null when no run is shown. */
  reprocessProgress: Omit<LapReprocessProgressNotification, "type"> | null;
  /** True while the server reports background processing. */
  backgroundProcessing: boolean;
  staleLapDetection: { sessionCount: number; currentVersion: string } | null;
  /** Latest live recording lifecycle per session, retained across reconnects. */
  liveCaptureLifecycles: Record<number, { sessionId: number; gameId: string; captureEpoch: string; phase: "recording" | "finalizing" | "sealed" | "failed"; error?: string }>;
  /** Failure reported before a recording identity was established. */
  liveCaptureError: string | null;
  /** Latest opponent recording failure warning. */
  opponentRecordingError: string | null;
  /** Live Tuning Dashboard: transient per-packet issues from the latest broadcast
   *  (only populated while `POST /api/live-analysis {enabled:true}` is active). */
  liveIssues: TuneIssue[];
  devState: unknown | null;
  devStatePaused: boolean;
  devStateConsumers: number;
  lmuContextConsumers: number;
}

const initialTelemetryState = {
  connected: false,
  telemetrySchema: null,
  telemetryFrame: null,
  telemetryView: null,
  lmuLiveContext: null,
  sectors: null,
  isSectorSoundOwner: false,
  pit: null,
  raceStrategySnapshot: null,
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
  reprocessProgress: null,
  backgroundProcessing: false,
  staleLapDetection: null,
  liveCaptureLifecycles: {},
  liveCaptureError: null,
  opponentRecordingError: null,

  liveIssues: [],
  devState: null,
  devStatePaused: false,
  devStateConsumers: 0,
  lmuContextConsumers: 0,
} as TelemetryState;

interface TelemetryActions extends StoreActionMap {
  setConnected: (connected: boolean) => void;
  setTelemetrySchema: (schema: LiveTelemetrySchemaMessageV1) => void;
  setTelemetryFrame: (frame: LiveTelemetryFrameMessageV1) => void;
  setLmuLiveContext: (context: LmuLiveContextWire) => void;
  setSectors: (sectors: LiveSectorData) => void;
  setSectorSoundOwner: (isSectorSoundOwner: boolean) => void;
  setPit: (pit: LivePitData) => void;
  setRaceStrategySnapshot: (snapshot: RaceStrategySnapshot) => void;
  setLiveIssues: (issues: TuneIssue[]) => void;
  clearTelemetry: (preserveSchema?: boolean) => void;
  setPacketsPerSec: (pps: number) => void;
  setServerStatus: (status: ServerStatus | null) => void;
  setSessionLaps: (laps: LapMeta[]) => void;
  setUpdateAvailable: (version: string | null) => void;
  setUpdateProgress: (progress: TelemetryState["updateProgress"]) => void;
  setVersionInfo: (info: VersionInfo) => void;
  /** Ignored until version info has loaded; that request carries the same list. */
  setGamePacks: (packs: GamePackStatus[]) => void;
  setLiveCaptureLifecycle: (lifecycle: NonNullable<TelemetryState["liveCaptureLifecycles"][number]>) => void;
  setReprocessProgress: (progress: TelemetryState["reprocessProgress"]) => void;
  setBackgroundProcessing: (active: boolean) => void;
  setDevState: (state: unknown) => void;
  toggleDevStatePause: () => void;
  acquireDevState: () => () => void;
  /** Keeps `lmuLiveContext` streaming until the returned release runs. */
  acquireLmuLiveContext: () => () => void;
  setDisplayUnits: (unit: "metric" | "imperial", temperatureUnit: "C" | "F") => void;
  setOpponentRecordingError: (error: string | null) => void;
}

export const telemetryStore = createStore(initialTelemetryState, (store): TelemetryActions => ({
  setConnected: (connected) =>
    store.setState((prev) =>
      connected && prev.updateProgress?.stage === "reconnecting" ? { ...prev, connected, updateProgress: { stage: "complete", percent: 100 }, updateAvailable: null } : { ...prev, connected },
    ),
  setSectors: (sectors) => store.setState((prev) => ({ ...prev, sectors })),
  setSectorSoundOwner: (isSectorSoundOwner) => store.setState((prev) => ({ ...prev, isSectorSoundOwner })),
  setPit: (pit) => store.setState((prev) => ({ ...prev, pit })),
  setSessionLaps: (sessionLaps) => store.setState((prev) => ({ ...prev, sessionLaps })),
  setLiveIssues: (liveIssues) => store.setState((prev) => ({ ...prev, liveIssues })),
  setTelemetrySchema: (telemetrySchema) =>
    store.setState((prev) => (prev.telemetrySchema?.schemaId === telemetrySchema.schemaId ? { ...prev, telemetrySchema } : { ...prev, telemetrySchema, telemetryFrame: null, telemetryView: null, lmuLiveContext: null })),
  setTelemetryFrame: (telemetryFrame) =>
    store.setState((prev) => {
      const lmuLiveContext = prev.lmuLiveContext;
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
  setLmuLiveContext: (context) => {
    if (store.get().lmuContextConsumers === 0) return;
    store.setState((prev) => ({
      ...prev,
      lmuLiveContext: context,
      telemetryView: prev.telemetryView ? { ...prev.telemetryView, lmu: context } : null,
    }));
  },
  setRaceStrategySnapshot: (snapshot) => store.setState((prev) => {
    const current = prev.raceStrategySnapshot;
    if (current && current.sessionId === snapshot.sessionId && snapshot.revision <= current.revision) return prev;
    return { ...prev, raceStrategySnapshot: snapshot };
  }),
  clearTelemetry: (preserveSchema = false) => store.setState((prev) => ({ ...prev, telemetryFrame: null, telemetryView: null, lmuLiveContext: null, telemetrySchema: preserveSchema ? prev.telemetrySchema : null, sectors: null, pit: null, raceStrategySnapshot: null, liveIssues: [] })),
  setPacketsPerSec: (packetsPerSec) => store.setState((prev) => ({ ...prev, packetsPerSec })),
  setServerStatus: (status) =>
    store.setState((prev) =>
      status
        ? { ...prev, serverStatus: status, udpPps: status.udpPps, isRaceOn: status.isRaceOn, lastUdpAt: status.udpPps > 0 ? Date.now() : prev.lastUdpAt }
        : { ...prev, serverStatus: null, udpPps: 0, isRaceOn: false },
    ),
  setUpdateAvailable: (version) => store.setState((prev) => ({ ...prev, updateAvailable: version })),
  setLiveCaptureLifecycle: (lifecycle) => store.setState((prev) => {
    const liveCaptureLifecycles = { ...prev.liveCaptureLifecycles, [lifecycle.sessionId]: lifecycle };
    const ids = Object.keys(liveCaptureLifecycles);
    if (ids.length > 128) delete liveCaptureLifecycles[Number(ids[0])];
    return { ...prev, liveCaptureLifecycles, liveCaptureError: null };
  }),
  setOpponentRecordingError: (opponentRecordingError) => store.setState((prev) => ({ ...prev, opponentRecordingError })),
  setStaleLapDetection: (data) => store.setState((prev) => ({ ...prev, staleLapDetection: data })),

  setReprocessProgress: (progress) => store.setState((prev) => ({ ...prev, reprocessProgress: progress })),
  setBackgroundProcessing: (active) => store.setState((prev) => ({ ...prev, backgroundProcessing: active })),
  setUpdateProgress: (progress) => store.setState((prev) => ({ ...prev, updateProgress: progress })),
  setVersionInfo: (info) => store.setState((prev) => ({ ...prev, versionInfo: info })),
  setGamePacks: (packs) => store.setState((prev) => (prev.versionInfo ? { ...prev, versionInfo: { ...prev.versionInfo, packs } } : prev)),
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
  acquireLmuLiveContext: () => {
    store.setState((prev) => ({ ...prev, lmuContextConsumers: prev.lmuContextConsumers + 1 }));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      store.setState((prev) => prev.lmuContextConsumers > 1
        ? { ...prev, lmuContextConsumers: prev.lmuContextConsumers - 1 }
        : { ...prev, lmuContextConsumers: 0, lmuLiveContext: null, telemetryView: prev.telemetryView ? { ...prev.telemetryView, lmu: undefined } : null });
    };
  },
  setDisplayUnits: (unit, temperatureUnit) => store.setState((prev) => ({ ...prev, unitSystem: unit, temperatureUnit })),
}));

export function useTelemetryStore<T>(selector: (state: TelemetryState) => T): T {
  return useSelector(telemetryStore, selector, { compare: Object.is });
}
