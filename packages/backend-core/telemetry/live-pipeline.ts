import { logger } from "../runtime/logger";
import { getLapProcessingByIds } from "../db/lap-read-queries";
import { registerActiveSessionQuery } from "../session-capture/session-activity";
import type { PacketSourceReference } from "@raceiq/game-sdk/games/host-ports";
export type { PacketSourceReference };
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { NO_LAP_SNAPSHOTS, RealDbAdapter, SparseSessionRecorderAdapter, type LiveLapSnapshots } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { type DbAdapter, type WsAdapter, type SessionRecorderAdapter, type LiveTelemetryPublication } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryProjector, type LiveProjection, type LiveProjectionInput } from "@raceiq/telemetry-core/telemetry/live-projector";
import { getRemoteLivePipeline, type RemoteLiveState } from "./remote-live-pipeline";
import type { ILapDetector, LapCompleteEvent, LapDetectorCallbacks, SessionState } from "@raceiq/game-sdk/lap-detection/types";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import { SuspensionIdleTracker, type SuspensionIdlePacket } from "@raceiq/shared/telemetry/suspension-idle";
import { resolveTrackBoundaryReference } from "../lap-analysis/insights";
import { withBoardDrivers } from "../live-strategy/screen-standings/board-drivers";
import { BoardDriverNames } from "../live-strategy/screen-standings/driver-names";
import { SectorTracker } from "../live-strategy/sector-tracker";
import { SegmentTracker } from "../live-strategy/segment-tracker";
import { GapLapHistory, screenCarId, type TrackedCar } from "../live-strategy/gap-lap-history";
import { liveScreenStandings, type LiveScreenStandings } from "../live-strategy/screen-standings/live";
import { RaceLapHistory } from "../live-strategy/race-lap-history";
import { RivalSectionHistory } from "../live-strategy/rival-section-history";
import { SegmentLapHistory } from "../live-strategy/segment-lap-history";
import { raceStrategyRuntime, type DurableStrategyPort } from "./race-strategy-ports";
import { InputMarkerTracker, loadAllTimeBestMarkerLap, markerLapDistanceM } from "../live-strategy/input-marker-tracker";
import type { MarkerReferenceLap } from "../live-strategy/input-markers";
import { loadRacingLineReference } from "../live-strategy/racing-line-markers";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { LiveRunRoute, LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import { LAP_DETECTOR_ID } from "@raceiq/game-sdk/lap-detection/detector";
import { detectLiveIssues } from "../ai/tune-issues";
import { reconcileSessionResult } from "../race-results/reconcile";
import { encodeFrameLength, encodeParserBootstrapFrame, encodeSegmentContextEndFrame, encodeSegmentContextFrame } from "@raceiq/capture-formats/session/framing";
import { applyFrameTime } from "../session-capture/frame-time";
import { liveGameLost, observeLiveSession } from "../experiments/run-service";
import { wsManager } from "../runtime/websocket-manager";
import { withSessionCaptureMaintenanceLock } from "../session-capture/maintenance-lock";
import { publishTransient } from "@raceiq/event-pipeline";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { GapTrendTracker, type ScreenGaps } from "@raceiq/live-engineer-core/gap-trend";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenCar, ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import { ProximityRadar, isProximityMuted, semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { isLiveEngineerVoiceLineMessageV3, type LiveEngineerDeliveryStatusV3, type LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { isLiveEngineerEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { SPOTTER_GAMES } from "@raceiq/shared/racing/radio-callouts";

import { enqueueSessionCaptureSplit } from "../db/session-queries";
import { liveNativeValuesFor, readNativeValuesFor, materializeParserInitializationPlan, RetainedParserHistory, subscribeParserSource, subscribeParserDriverEvidenceInvalidation, type ParserSourceInput, type ParserReplayLocator } from "../games/packet-dispatch";
import { DirectSessionRecorderAdapter, type DirectCaptureRecording } from "../session-capture/direct-recorder";
import { getPacketTireCompound, getTireThresholds, type TireThresholdOverrides, type TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { getProximityBeepSettings, getRadioCallouts, hasRaceEngineerProvider, getStationaryCalloutsEnabled, getFlagCalloutMode, getLiveEngineerCalloutLanguage, getTireThresholdOverrides, loadSettings } from "@raceiq/runtime-config/settings";
import { ProximityBeeper } from "@raceiq/live-engineer-core/proximity-beeper";
import { isProximityBeepMessageV1, type ProximityBeepMessageV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";

import { beginSessionSourceMutation, SessionSourceMutationActiveError } from "../session-capture/source-mutation-activity";
import { DashboardCaptureObservation } from "../session-capture/dashboard-observation";
import { markDashboardCaptureCheckpoint, publishObservedDashboardCaptureFacts } from "../session-capture/dashboard-processor";
import { registerProcessDisposer } from "../runtime/process-disposers";
import { NativeAttributionTracker, NativeBindingCandidateCache, nativeDriverBindings, getNativeSourceClock, nativeDriverEvidenceMaxAgeMs } from "@raceiq/game-sdk/lap-detection/native-attribution";
import type { DriverActorBinding, NativeDriverActor } from "@raceiq/shared/driver-attribution";
type CaptureObservationEntry = { observation: DashboardCaptureObservation; rawFile: string | null };
type RecordingSession = { sessionId: number; gameId: GameId; sessionUID?: string; directCapture?: DirectCaptureRecording };
function isF1SessionRotation(previous: RecordingSession | null, next: SessionState): boolean {
  return previous?.gameId === "f1-2025" && next.gameId === "f1-2025" &&
    !!previous.sessionUID && !!next.sessionUID && previous.sessionUID !== next.sessionUID;
}
type CapturedParserSource = {
  awaitingDetector?: boolean;
  parserSequence: number; epoch: number; locator: ParserReplayLocator | null;
  rawOffset?: number; rawEndOffset?: number; rawOrdinal?: number;
  pendingDirect?: boolean;
  timestampMs?: number;
};
type PendingDirectSource = { input: ParserSourceInput; reference: CapturedParserSource; bytes: number };
/** Where this thread's live pipeline sends its audio. */
export interface RadioOutput {
  line(line: LiveEngineerVoiceLineMessageV3): void;
  beep(pan: number, volume: number): void;
  /** The session or its timeline started over, so earlier lines no longer apply. */
  reset(): void;
}
interface LiveContext {
  sessionId: number | undefined;
  input: Pick<LiveProjectionInput, "sectors" | "pit" | "liveIssues" | "inputMarkers" | "segments" | "runRoute">;
  derived: Pick<LiveTelemetryFrameMessageV1["context"], "radar" | "gapTrend">;
}

/** What the race engineer's session queries may read. */
export interface LiveSessionHistory {
  /** Newest packet on which the trackers ran, with its native channels. */
  readonly latest: {
    packet: TelemetryPacket;
    nativeValues: Readonly<Record<string, unknown>> | undefined;
    gapTrend: LiveGapTrendData | null;
    /** Read from the screen; null while the board is not read. */
    standings?: ScreenStandings | null;
    readAllNativeValues(): Readonly<Record<string, unknown>> | undefined;
    /** Cars seen on the standings board that RaceIQ timed itself, wherever they are on track. */
    trackedCars?(): readonly TrackedCar[];
  } | null;
  readonly gaps: Pick<GapLapHistory, "crossings" | "changes" | "report">;
  readonly sections: Pick<SegmentLapHistory, "laps" | "sessionBest" | "sections" | "lookup" | "lossIn" | "rankLosses">;
  readonly rivals: Pick<RivalSectionHistory, "lap" | "playerMinSpeed" | "locatesRivals">;
  readonly race: Pick<RaceLapHistory, "laps" | "events" | "recordingStart" | "nameOf">;
  readonly reference: Pick<SectorTracker, "referenceTrace" | "getTrackLength" | "getLapDistStart">;
}

/** The live session as the race engineer's queries see it. */
export interface LiveEngineerSession {
  readonly session: SessionState;
  readonly packetReceivedAtMs: number;
  readonly history: LiveSessionHistory;
  readonly sectors: LiveSectorData | null;
  readonly pit: LivePitData | null;
  readonly laps: readonly LapMeta[];
  readonly lapDistanceM: number | null;
  readonly lapIsValid: boolean;
  /** Saved lap number minus the game's own lap counter, which a restart sets back. */
  readonly lapNumberOffset?: number;
  readonly recordsEvents: boolean;
  readonly lapSnapshots: LiveLapSnapshots;
  markerLap(reference: "last" | "session-best"): MarkerReferenceLap | null;
}
const CURRENT_SESSION_LAP_SNAPSHOT_LIMIT = 500;
// Both queues hold a lap save that is blocked for 15 s at 1,000 packets/s of the largest F1 packet (1,470 bytes).
export const LIVE_INGRESS_QUEUE_BYTES = 288 * 1024 * 1024;
export const DIRECT_SOURCE_QUEUE_BYTES = 64 * 1024 * 1024;
const GAME_LOST_AFTER_MS = 10_000;
/** Longer than any packet takes unless the database or disk holds it up. */
const PACKETS_HELD_UP_MS = 1_000;
export const LIVE_INGRESS_PACKET_OVERHEAD_BYTES = 16 * 1024;

function screenGapsOf(standings: ScreenStandings | null): ScreenGaps | null {
  const gapOn = (side: ScreenCar["side"]): ScreenGaps["ahead"] => {
    const car = standings?.cars.find((entry) => entry.side === side && entry.gapS !== null);
    return car ? { carId: screenCarId(car.position), gapS: car.gapS! } : null;
  };
  return standings && { ahead: gapOn("ahead"), behind: gapOn("behind") };
}

function defaultRecorderFor(db: DbAdapter): SessionRecorderAdapter {
  return db instanceof RealDbAdapter
    ? new DirectSessionRecorderAdapter()
    : new SparseSessionRecorderAdapter("mine", {}, "offline");
}

function derivedLiveContext(radarResult: ReturnType<ProximityRadar["feed"]> | null, gapTrend: LiveGapTrendData | null): LiveContext["derived"] {
  return { ...(radarResult?.radar ? { radar: radarResult.radar } : {}), ...(gapTrend ? { gapTrend } : {}) };
}

function inputMarkerTrackerFor(skipHistorySeeding: boolean, racingLineMarkers: boolean): InputMarkerTracker {
  return new InputMarkerTracker(
    skipHistorySeeding ? null : loadAllTimeBestMarkerLap,
    undefined,
    skipHistorySeeding || !racingLineMarkers ? null : loadRacingLineReference,
  );
}

export class LiveTelemetryPipeline {
  private sectorTracker = new SectorTracker();
  private segmentTracker = new SegmentTracker();
  private readonly _gapHistory = new GapLapHistory();
  private readonly _segmentHistory = new SegmentLapHistory();
  private readonly _raceHistory = new RaceLapHistory();
  private readonly _rivalSections = new RivalSectionHistory();
  private _latestPacket: TelemetryPacket | null = null;
  private _latestPacketAtMs = 0;
  private _latestGapTrend: LiveGapTrendData | null = null;
  private readonly _boardNames = new BoardDriverNames();
  private _trackerSessionId: number | null = null;
  private _trackerTrackId = "";
  private _trackerCarId = "";
  private pitTracker = raceStrategyRuntime().createPitTracker();
  private inputMarkerTracker: InputMarkerTracker;
  private _lapDetector: ILapDetector | null = null;
  private _lapDetectorGameId: GameId | null = null;
  private db: DbAdapter;
  private ws: WsAdapter;
  private recorder: SessionRecorderAdapter;
  private _bypassPacketRateFilter: boolean;
  private _skipHistorySeeding: boolean;
  private _skipDevState: boolean;
  private readonly _engineerEnabled: boolean | ((gameId: GameId) => boolean);
  private readonly prepareOnly: boolean;
  private readonly _onTimelineReset?: () => void;
  private readonly _screenStandings?: LiveScreenStandings;
  private _raceTimelineEpoch: number | null = null;
  private projector: LiveTelemetryProjector;
  private _sessionLaps: LapMeta[] = [];
  private readonly strategy: DurableStrategyPort | null;
  private strategyInput: TelemetryPacket | null = null;
  /** Live Tuning Dashboard: gates the per-packet transient issue detector.
   *  Off by default — client opts in via `POST /api/live-analysis`. */
  private _liveIssuesEnabled = false;
  private _engineerEnabledGameId: GameId | null = null;
  private _engineerEnabledCached = false;
  private readonly _engineerWanted: ((gameId: GameId) => boolean) | undefined;
  private _engineerRunning = false;
  private _voiceEngine: LiveEngineerVoiceEngine;
  private _raceEventDetector = new RaceEventDetector();
  private _proximityRadar = new ProximityRadar();
  private _proximityBeeper = new ProximityBeeper((pan) => {
    const { volume } = getProximityBeepSettings();
    if (volume > 0) this.ws.broadcastNotification({ type: "proximity-beep", pan, volume } satisfies ProximityBeepMessageV1);
  });
  private _gapTrend = new GapTrendTracker();
  private _runRouteTracker: { gameId: string; track: ((packet: TelemetryPacket) => LiveRunRoute | null) | undefined } | null = null;
  private _markerRouteId: string | null = null;

  private liveRunRoute(adapter: ServerGameAdapter, packet: TelemetryPacket): LiveRunRoute | null {
    if (this._runRouteTracker?.gameId !== packet.gameId) {
      this._runRouteTracker = { gameId: packet.gameId, track: adapter.runtime.createLiveRunRouteTracker?.() };
    }
    return this._runRouteTracker.track?.(packet) ?? null;
  }
  private _recordingSession: RecordingSession | null = null;
  /** Retain the paused operation's source after its recorder detaches for durability. */
  private _dashboardCaptureObservations = new Map<number, CaptureObservationEntry>();
  private _continuingSegment = false;
  private _pendingSessionContextFrames: Buffer[] = [];
  private _expectCompleteLapStart = false;
  private _enqueueSessionCaptureSplits = true;
  private readonly _experimentRuns: boolean;
  /** `performance.now()` of the last live packet, 0 once the game counts as lost. */
  private _lastRunPacketAt = 0;
  private _suspensionIdle: { sessionId: number; tracker: SuspensionIdleTracker } | null = null;
  /** `performance.now()` when packets could last continue after they had been held up. */
  private _heldUpUntil = -Infinity;
  private _finalizedResultSessions = new Set<number>();
  private _onSessionFinalized?: (sessionId: number, gameId: GameId) => Promise<void>;
  private _resultFinalizations = new Map<number, Promise<void>>();
  private _ingressBarrier: Promise<void> | null = null;
  private _activePacketProcessing = new Set<Promise<void>>();
  private _packetQueue = Promise.resolve();
  private _queuedPacketBytes = 0;
  private readonly _queuedPacketHistory = new RetainedParserHistory();
  private _lastLiveContext: LiveContext | null = null;
  private _previewedThroughMs = -Infinity;
  private _pendingPreview: { packet: TelemetryPacket; frameTimeMs: number } | null = null;
  private _sourceOverflow: Error | null = null;
  private readonly _parserSourceFrames = new WeakMap<Buffer, CapturedParserSource>();
  private _latestSource: CapturedParserSource | null = null;
  private _pendingDirectSources: Array<PendingDirectSource | undefined> = [];
  private _pendingDirectHead = 0;
  private _pendingDirectBytes = 0;
  private _pendingDirectHistory = new RetainedParserHistory();
  private _processingSource: CapturedParserSource | null = null;
  private _pendingRecordingStarts = 0;
  private readonly _retiringCaptures = new Set<Promise<void>>();
  private _processingNativeFrame: Buffer | null = null;
  private _processingTimestamp: number | undefined;
  private _attributionTracker = new NativeAttributionTracker();
  private _attributionSessionId: number | null = null;
  private _driverBindings: DriverActorBinding[] = [];
  private _driverBindingRevision = -1;
  private _bindingReadSequence = 0;
  private _bindingAppliedSequence = 0;
  private _processingDriverBindings: readonly DriverActorBinding[] = [];
  private readonly _nativeBindingCandidates: NativeBindingCandidateCache | null;
  private _processingPacket: TelemetryPacket | null = null;
  private _lastAttributionLap: number | null = null;
  private readonly _completeNativeSources = new Set<number>();
  private readonly _driverEvidenceEpochs = new Map<GameId, number>();
  private _attributionEvidenceEpoch = -1;
  private _originalSourceIntegrityComplete = true;

  /** Native OFF/replay/status suppression breaks proof even when no telemetry packet is emitted. */
  invalidateNativeDriverEvidence(gameId: GameId, timestampMs?: number): void {
    this._driverEvidenceEpochs.set(gameId, (this._driverEvidenceEpochs.get(gameId) ?? 0) + 1);
    this._nativeBindingCandidates?.invalidate(gameId, timestampMs);
    if (this._lapDetectorGameId === gameId) this._attributionTracker.sourceComplete = false;
  }

  private async _readDriverBindings(actor?: NativeDriverActor | null): Promise<DriverActorBinding[]> {
    const sequence = ++this._bindingReadSequence;
    const snapshot = await this.db.getDriverBindings(actor);
    const bindings = snapshot.revision === this._driverBindingRevision
      ? this._driverBindings : nativeDriverBindings(snapshot.bindings);
    if (sequence >= this._bindingAppliedSequence) {
      this._bindingAppliedSequence = sequence;
      this._driverBindings = bindings;
      this._driverBindingRevision = snapshot.revision;
      this._nativeBindingCandidates?.updateBindings(snapshot);
    }
    return bindings;
  }

  async refreshNativeDriverBindings(): Promise<void> {
    await this._readDriverBindings();
  }

  private async _closeNativeAttribution(): Promise<void> {
    const sessionId = this._attributionSessionId;
    if (sessionId === null) return;
    await this.db.setSessionDriverAttribution(sessionId, this._attributionTracker.stints);
    if (this.db instanceof RealDbAdapter) {
      try { await this.db.drainLapWrites(sessionId); }
      catch (error) {
        this._originalSourceIntegrityComplete = false;
        console.error(`[NativeAttribution] Incomplete source ${sessionId}:`, error);
        this.ws.broadcastNotification({ type: "recording-failed", sessionId,
          error: "Native capture could not be fully saved; original activity remains incomplete" });
      }
    }
    const observation = this._dashboardCaptureObservations.get(sessionId)?.observation;
    if (this.db instanceof RealDbAdapter && observation) {
      const capture = this._recordingSession?.sessionId === sessionId
        ? this._recordingSession.directCapture : this._retiringSessions.get(sessionId)?.directCapture;
      // Recorded native originals retain the manifest's actual revision. A
      // recording-off original has only its observed native packet-pass revision.
      this.db.setOriginalActivitySourceRevision(sessionId, capture?.sourceRevision ?? observation.toFacts().captureRevision);
    }
    if (this._originalSourceIntegrityComplete && observation) {
      // Recording can stop while native detection continues. Its earlier file close
      // cannot complete the original, but a later genuine detector close can.
      if (this._finalizedResultSessions.has(sessionId)) await this.db.finalizeOriginalActivitySource(sessionId);
      else this._completeNativeSources.add(sessionId);
    } else if (this.db instanceof RealDbAdapter) {
      this.db.releaseSessionSourceTracking(sessionId);
    }
    this._attributionSessionId = null;
    this._attributionTracker = new NativeAttributionTracker();
    this._lastAttributionLap = null;
    this._attributionEvidenceEpoch = -1;
    this._originalSourceIntegrityComplete = true;
  }

  private _processingCaptureSource: Extract<PacketSourceReference, { frame: Buffer }> | null = null;
  private _processingCapturePrefixes: readonly Buffer[] | undefined;
  private _processingCaptureRecorded = false;

  private resolvedThresholdOverrides: TireThresholdOverrides | null = null;
  private resolvedThresholdGameId: GameId | null = null;
  private resolvedThresholdCompounds: [string, string, string, string] | null = null;
  private resolvedTireThresholds: [TireThresholds, TireThresholds, TireThresholds, TireThresholds] | null = null;

  private tireThresholdsFor(packet: TelemetryPacket): [TireThresholds, TireThresholds, TireThresholds, TireThresholds] {
    const overrides = getTireThresholdOverrides();
    const compound0 = getPacketTireCompound(packet, 0);
    const compound1 = getPacketTireCompound(packet, 1);
    const compound2 = getPacketTireCompound(packet, 2);
    const compound3 = getPacketTireCompound(packet, 3);
    const prior = this.resolvedThresholdCompounds;
    if (this.resolvedTireThresholds && this.resolvedThresholdOverrides === overrides &&
      this.resolvedThresholdGameId === packet.gameId && prior &&
      prior[0] === compound0 && prior[1] === compound1 &&
      prior[2] === compound2 && prior[3] === compound3) return this.resolvedTireThresholds;
    this.resolvedThresholdOverrides = overrides;
    this.resolvedThresholdGameId = packet.gameId;
    this.resolvedThresholdCompounds = [compound0, compound1, compound2, compound3];
    this.resolvedTireThresholds = [
      getTireThresholds(overrides, packet.gameId, compound0),
      getTireThresholds(overrides, packet.gameId, compound1),
      getTireThresholds(overrides, packet.gameId, compound2),
      getTireThresholds(overrides, packet.gameId, compound3),
    ];
    return this.resolvedTireThresholds;
  }
  /** Expose the current lap detector for external readers (routes, UDP handler). */
  get lapDetector(): ILapDetector | null {
    return this._lapDetector;
  }

  /** Read-only view for session queries; its contents change with every packet. */
  get sessionHistory(): LiveSessionHistory {
    const packet = this._latestPacket;
    return {
      latest: packet && { packet, nativeValues: liveNativeValuesFor(packet), gapTrend: this._latestGapTrend, standings: this._screenStandings?.standings ?? null, readAllNativeValues: () => readNativeValuesFor(packet), trackedCars: () => this._trackedCars() },
      gaps: this._gapHistory,
      sections: this._segmentHistory,
      rivals: this._rivalSections,
      race: this._raceHistory,
      reference: this.sectorTracker,
    };
  }

  /** Null until a packet of the current session has passed every tracker. */
  get engineerSession(): LiveEngineerSession | null {
    const session = this._lapDetector?.session;
    const packet = this._latestPacket;
    const context = this._lastLiveContext;
    if (!session || !packet || context?.sessionId !== session.sessionId) return null;
    const { sectors, pit } = context.input;
    return {
      session,
      packetReceivedAtMs: this._latestPacketAtMs,
      history: this.sessionHistory,
      sectors: sectors ?? null,
      pit: pit ?? null,
      laps: this._sessionLaps,
      lapDistanceM: markerLapDistanceM(packet, sectors ?? null, this.sectorTracker.getTrackLength(), this.sectorTracker.getLapDistStart()),
      lapIsValid: this._lapDetector?.getDebugState?.().lapIsValid !== false,
      lapNumberOffset: (this._lapDetector?.openLapNumber ?? packet.LapNumber) - packet.LapNumber,
      recordsEvents: this._isEngineerEnabled(session.gameId),
      lapSnapshots: this.recorder instanceof SparseSessionRecorderAdapter ? this.recorder.lapSnapshots() : NO_LAP_SNAPSHOTS,
      markerLap: (reference) => this.inputMarkerTracker.referenceLap(reference),
    };
  }

  /** Whether the live transient issue detector is currently active. */
  get liveIssuesEnabled(): boolean {
    return this._liveIssuesEnabled;
  }

  /** Toggled by `POST /api/live-analysis {enabled}`. */
  setLiveIssuesEnabled(enabled: boolean): void {
    this._liveIssuesEnabled = enabled;
  }

  /** Maintenance stays excluded while recording starts, runs, or drains. */
  get isSessionActive(): boolean {
    return this._pendingRecordingStarts > 0 || this.recorder.active || this._recordingSession?.directCapture !== undefined ||
      this._retiringSessions.size > 0 || this._retiringCaptures.size > 0;
  }

  /** Per-session ownership includes retired captures until their I/O finishes. */
  isRecordingSession(sessionId: number): boolean {
    return this._recordingSession?.sessionId === sessionId || this._retiringSessions.has(sessionId);
  }

  get remoteState(): RemoteLiveState {
    const recording = this._recordingSession;
    return {
      session: this._lapDetector?.session ?? null,
      fuelHistory: this._lapDetector?.fuelHistory ?? [],
      tireWearHistory: this._lapDetector?.tireWearHistory ?? [],
      sessionLaps: this._sessionLaps,
      active: this.isSessionActive,
      recordingSessionIds: [...(recording ? [recording.sessionId] : []), ...this._retiringSessions.keys()],
    };
  }

  /** Mark the recording failed because its source dropped frames before they reached the pipeline. */
  failOverflowedRecording(error: Error): void {
    this._originalSourceIntegrityComplete = false;
    this._attributionTracker.invalidate();
    const capture = this._recordingSession?.directCapture;
    if (capture) capture.fail(error);
    else this._sourceOverflow = error;
  }

  /** Whether this frame was already shown. Reaching the newest previewed frame ends the preview. */
  takePreviewed(frameTimeMs: number | undefined): boolean {
    if (frameTimeMs === undefined) return false;
    const previewed = frameTimeMs <= this._previewedThroughMs;
    if (frameTimeMs >= this._previewedThroughMs) this._previewedThroughMs = -Infinity;
    if (!previewed) this._pendingPreview = null;
    return previewed;
  }

  markPreviewed(frameTimeMs: number): void {
    this._previewedThroughMs = frameTimeMs;
  }

  /**
   * Show a frame that still waits for processing behind a database write.
   * Processing it later records it without publishing it again.
   * Frames that arrive in one burst are shown once, as the newest of them.
   */
  previewPacket(packet: TelemetryPacket, frameTimeMs: number): void {
    this.markPreviewed(frameTimeMs);
    if (!this._pendingPreview) setImmediate(() => this._showPendingPreview());
    this._pendingPreview = { packet, frameTimeMs };
  }

  private _showPendingPreview(): void {
    if (!this._pendingPreview) return;
    const { packet, frameTimeMs } = this._pendingPreview;
    this._pendingPreview = null;
    applyFrameTime(packet, frameTimeMs);
    const adapter = getServerGame(packet.gameId);
    normalizeTelemetryPacket(packet, adapter.suspensionTravelRangeMm);
    const session = this._lapDetector?.session;
    if (adapter.runtime.bestLapFromSession && session && session.bestLapTime > 0) packet.BestLap = session.bestLapTime;
    const context = this._lastLiveContext?.sessionId === session?.sessionId ? this._lastLiveContext : null;
    const projection = this.projector.project({ packet, sessionId: session?.sessionId, ...context?.input, receivedAtMs: Date.now() });
    if (projection.frame && context) projection.frame = { ...projection.frame, context: { ...projection.frame.context, ...context.derived } };
    this.ws.publishPreview?.(projection);
  }

  /** In-memory session laps — sent to newly connected WS clients. */
  get sessionLaps(): readonly LapMeta[] {
    return this._sessionLaps;
  }

  constructor(
    db: DbAdapter,
    ws: WsAdapter,
    options?: {
      bypassPacketRateFilter?: boolean;
      skipHistorySeeding?: boolean;
      /** False while replaying a capture: a line built mid-import would cache laps whose telemetry is not yet readable. */
      racingLineMarkers?: boolean;
      skipDevState?: boolean;
      /** Whether this build offers the engineer for a game; read once per game. */
      engineerEnabled?: boolean | ((gameId: GameId) => boolean);
      /** Whether anything uses the callouts right now; may change at any packet. */
      engineerWanted?: (gameId: GameId) => boolean;
      prepareOnly?: boolean;
      recorder?: SessionRecorderAdapter;
      enqueueSessionCaptureSplits?: boolean;
      nativeBindingCandidates?: NativeBindingCandidateCache;
      onSessionFinalized?: (sessionId: number, gameId: GameId) => Promise<void>;
      /** Only the pipeline fed by the running game may end, resume or add laps to an experiment run. */
      experimentRuns?: boolean;
      onTimelineReset?: () => void;
      /** The board read from the screen, for a pipeline that follows the running game. */
      screenStandings?: LiveScreenStandings;
    },
  ) {
    this._engineerEnabled = options?.engineerEnabled ?? false;
    this._engineerWanted = options?.engineerWanted;
    this.projector = new LiveTelemetryProjector({
      engineerEnabled: this._engineerWanted ? (gameId) => this._isEngineerActive(gameId) : this._engineerEnabled,
    });
    this.db = db;
    this.ws = ws;
    this._nativeBindingCandidates = options?.nativeBindingCandidates ?? null;
    this.strategy = db instanceof RealDbAdapter ? raceStrategyRuntime().createLiveTracker((message) => ws.broadcastNotification(message)) : null;
    this.prepareOnly = options?.prepareOnly ?? false;
    this.recorder = options?.recorder ?? defaultRecorderFor(db);
    this._bypassPacketRateFilter = options?.bypassPacketRateFilter ?? false;
    this._skipHistorySeeding = options?.skipHistorySeeding ?? false;
    this.inputMarkerTracker = inputMarkerTrackerFor(this._skipHistorySeeding, options?.racingLineMarkers ?? true);
    this._skipDevState = options?.skipDevState ?? false;
    this._enqueueSessionCaptureSplits = options?.enqueueSessionCaptureSplits ?? true;
    this._onSessionFinalized = options?.onSessionFinalized;
    this._experimentRuns = options?.experimentRuns ?? false;
    this._onTimelineReset = options?.onTimelineReset;
    this._screenStandings = options?.screenStandings;
    this._voiceEngine = new LiveEngineerVoiceEngine({
      emit: (message) => this.ws.broadcastNotification(message.type === "live-engineer-voice-line" ? { ...message, gameId: this._lapDetectorGameId ?? undefined, sentAtUnixMs: Date.now() } : { ...message }),
      isEnabled: () => !!this._lapDetectorGameId && this._isEngineerActive(this._lapDetectorGameId) &&
        (!this._engineerWanted || this._engineerRunning),
      flagCalloutsEnabled: () => !this._lapDetectorGameId || getFlagCalloutMode(this._lapDetectorGameId) !== "off",
      calloutLanguage: getLiveEngineerCalloutLanguage,
      onQueueChange: (snapshot) => publishTransient("race-engineer", "queue-snapshot", snapshot),
    });
    this._voiceEngine.attachEventPipeline();
    if (db instanceof RealDbAdapter) {
      db.subscribeLapBindings((binding) => {
        if (binding.sessionId === this._recordingSession?.sessionId) this._recordingSession.directCapture?.bindLap(binding);
        else this._retiringSessions.get(binding.sessionId)?.directCapture?.bindLap(binding);
      });
      db.subscribeLapWriteFailures((sessionId, lapNumber, error) => {
        const session = sessionId === this._recordingSession?.sessionId ? this._recordingSession : this._retiringSessions.get(sessionId);
        session?.directCapture?.fail(error);
        this.strategy?.lapWriteFailed(sessionId, lapNumber, error);
      });
      db.subscribeLapInvalidations((lapId) => {
        this._recordingSession?.directCapture?.invalidateLap(lapId);
        for (const session of this._retiringSessions.values()) session.directCapture?.invalidateLap(lapId);
        const index = this._sessionLaps.findIndex((lap) => lap.id === lapId);
        if (index >= 0) {
          this._sessionLaps.splice(index, 1);
          this._broadcastSessionLaps();
        }
      });
    }
  }

  /** Capture recognized native input before parsing, including parser-null records. */
  captureParserSource(input: ParserSourceInput): void {
    this._nativeBindingCandidates?.observeRawSource(input.gameId, input.frame, input.timestampMs);
    const reference: CapturedParserSource = { parserSequence: input.sequence, epoch: this.recorder.epoch, locator: input.locator, timestampMs: input.timestampMs };
    this._parserSourceFrames.set(input.frame, reference);
    if (input.deferCapture) return;
    if (this.recorder instanceof DirectSessionRecorderAdapter && this.recorder.active && !this._recordingSession?.directCapture?.hasFailed) {
      const bytes = input.frame.byteLength + 128;
      const pendingBytes = this._pendingDirectBytes + this._pendingDirectHistory.bytes;
      if (pendingBytes + bytes + this._pendingDirectHistory.growth(input.locator) > DIRECT_SOURCE_QUEUE_BYTES) {
        this._originalSourceIntegrityComplete = false;
        this._failRecordingAfterOverflow(new Error("Direct recording source queue capacity exhausted"));
        return;
      }
      reference.pendingDirect = true;
      this._pendingDirectSources.push({ input, reference, bytes });
      this._pendingDirectBytes += bytes;
      this._pendingDirectHistory.retain(input.locator);
      try {
        if (this._activePacketProcessing.size === 0 && !this._ingressBarrier) this._flushDirectSourcesThrough(reference);
      } catch (error) {
        this._originalSourceIntegrityComplete = false;
        this._recordingSession?.directCapture?.fail(error);
      }
      return;
    }
    if (!this.recorder.active || this._recordingSession?.gameId !== input.gameId || this._recordingSession.directCapture?.hasFailed) return;
    try {
      reference.rawOffset = this.recorder.getCurrentByteOffset();
      this.recorder.writeRecord(input.frame, input.timestampMs);
      reference.rawEndOffset = this.recorder.getCurrentByteOffset();
      if (this.recorder instanceof SparseSessionRecorderAdapter) {
        reference.rawOrdinal = this.recorder.sourceOrdinal;
      }
      this._latestSource = reference;
    } catch (error) {
      this._originalSourceIntegrityComplete = false;
      this._recordingSession?.directCapture?.fail(error);
      this.ws.broadcastNotification({
        type: "recording-failed",
        sessionId: this._recordingSession?.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Overflow persists for every packet of a stall; the driver hears about the failed recording once. */
  private _failRecordingAfterOverflow(error: Error): void {
    const capture = this._recordingSession?.directCapture;
    if (!capture || capture.hasFailed) return;
    this.ws.broadcastNotification({ type: "recording-failed", sessionId: this._recordingSession?.sessionId, error: error.message });
    capture.fail(error);
  }

  private _consumeDirectSource(): PendingDirectSource {
    const pending = this._pendingDirectSources[this._pendingDirectHead]!;
    this._pendingDirectSources[this._pendingDirectHead++] = undefined;
    this._pendingDirectBytes -= pending.bytes;
    this._pendingDirectHistory.release(pending.input.locator);
    if (this._pendingDirectHead === this._pendingDirectSources.length) {
      this._pendingDirectSources.length = 0;
      this._pendingDirectHead = 0;
    } else if (this._pendingDirectHead >= 256 && this._pendingDirectHead * 2 >= this._pendingDirectSources.length) {
      this._pendingDirectSources.splice(0, this._pendingDirectHead);
      this._pendingDirectHead = 0;
    }
    return pending;
  }

  /** Keep future native input behind the current detector decision, not behind disk I/O. */
  private _flushDirectSourcesThrough(target?: CapturedParserSource): void {
    if (!(this.recorder instanceof DirectSessionRecorderAdapter) || !this.recorder.active || (target && !target.pendingDirect)) return;
    while (this._pendingDirectHead < this._pendingDirectSources.length) {
      const next = this._pendingDirectSources[this._pendingDirectHead]!;
      if (next.reference.pendingDirect && next.input.gameId !== this._recordingSession?.gameId) break;
      // A lap can start at any packet the detector has yet to see, so writing past one would lose that lap's start.
      if (!target && next.reference.awaitingDetector) break;
      const { input, reference } = this._consumeDirectSource();
      if (reference.pendingDirect) {
        reference.pendingDirect = false;
        reference.epoch = this.recorder.epoch;
        reference.rawOffset = this.recorder.getCurrentByteOffset();
        this.recorder.writeRecord(input.frame, input.timestampMs);
        reference.rawEndOffset = this.recorder.getCurrentByteOffset();
        reference.rawOrdinal = this.recorder.sourceOrdinal;
        this._latestSource = reference;
      }
      if (reference === target) break;
    }
  }

  /** A newly started capture's original parser primer already represents these inputs. */
  private _discardDirectSourcesThrough(target: CapturedParserSource): void {
    if (!target.pendingDirect) return;
    while (this._pendingDirectHead < this._pendingDirectSources.length) {
      const { reference } = this._consumeDirectSource();
      reference.pendingDirect = false;
      if (reference === target) break;
    }
  }

  private _noteIfHeldUp(since: number): void {
    const now = performance.now();
    if (now - since >= PACKETS_HELD_UP_MS) this._heldUpUntil = now;
  }

  private async _withIngressPaused<T>(operation: () => Promise<T>): Promise<T> {
    while (this._ingressBarrier) await this._ingressBarrier;

    let releaseIngress!: () => void;
    const ingressBarrier = new Promise<void>((resolve) => {
      releaseIngress = resolve;
    });
    this._ingressBarrier = ingressBarrier;
    let operationStartedAt = Infinity;
    try {
      await Promise.allSettled([...this._activePacketProcessing]);
      operationStartedAt = performance.now();
      return await operation();
    } finally {
      this._noteIfHeldUp(operationStartedAt);
      if (this._ingressBarrier === ingressBarrier) this._ingressBarrier = null;
      releaseIngress();
    }
  }

  private _reconcileRecordedSession(session: RecordingSession): Promise<void> {
    if (this._finalizedResultSessions.has(session.sessionId)) {
      return Promise.resolve();
    }
    const pending = this._resultFinalizations.get(session.sessionId);
    if (pending) return pending;
    const finalization = (async () => {
      try {
        if (this._enqueueSessionCaptureSplits && !session.directCapture) {
          await enqueueSessionCaptureSplit(session.sessionId);
        }
      } catch (error) {
        console.error(`[CaptureSplit] Failed to enqueue closed session ${session.sessionId}:`, error);
      }
      if (this._completeNativeSources.has(session.sessionId)) {
        await this.db.finalizeOriginalActivitySource(session.sessionId);
        this._completeNativeSources.delete(session.sessionId);
      }
      await this._onSessionFinalized?.(session.sessionId, session.gameId);
      this._finalizedResultSessions.add(session.sessionId);
    })();
    this._resultFinalizations.set(session.sessionId, finalization);
    void finalization
      .finally(() => {
        if (this._resultFinalizations.get(session.sessionId) === finalization) {
          this._resultFinalizations.delete(session.sessionId);
        }
      })
      .catch(() => {});
    return finalization;
  }

  private async _finishRecordedSession(session = this._recordingSession, sourceClosed = false): Promise<void> {
    if (!session?.directCapture) {
      try {
        await withSessionCaptureMaintenanceLock(async () => {
          if (session && this._recordingSession?.sessionId === session.sessionId) this._recordingSession = null;
          await this.recorder.stop();
        });
      } catch (error) {
        if (session) this._releaseSourceMutation(session.sessionId);
        throw error;
      }
    } else {
      this._flushDirectSourcesThrough();
      this._drainOwnership(session);
      if (!(this.recorder instanceof DirectSessionRecorderAdapter)) {
        this._releaseSourceMutation(session.sessionId);
        throw new Error("Direct capture lost its recorder");
      }
      const source = this.recorder.detachCapture();
      this._recordingSession = null;
      if (source) {
        this._retiringSessions.set(session.sessionId, session);
        try { await this._finishDirectCapture(session, source, sourceClosed); }
        catch (error) {
          this._retiringSessions.delete(session.sessionId);
          this._releaseSourceMutation(session.sessionId);
          throw error;
        }
      }
    }
    if (session) {
      try {
        await this.finalizeDashboardCaptureFacts([session.sessionId]);
        await this._reconcileRecordedSession(session);

      } finally {
        this._retiringSessions.delete(session.sessionId);
        this._releaseSourceMutation(session.sessionId);
      }
    }
  }

  private readonly _retiringSessions = new Map<number, RecordingSession>();
  private readonly _sourceMutationReleases = new Map<number, () => void>();

  private _beginSourceMutation(sessionId: number): void {
    if (!this._sourceMutationReleases.has(sessionId)) {
      this._sourceMutationReleases.set(sessionId, beginSessionSourceMutation(sessionId));
    }
  }
  private _releaseSourceMutation(sessionId: number): void {
    this._sourceMutationReleases.get(sessionId)?.();
    this._sourceMutationReleases.delete(sessionId);
  }
  private _drainOwnership(session = this._recordingSession): void {
    const transitions = this._lapDetector?.drainOwnershipTransitions?.() ?? [];
    const source = this._processingSource;
    session?.directCapture?.processTransitions(transitions, source?.locator ?? null);
  }

  private async _finishDirectCapture(session: RecordingSession, capture: DirectCaptureRecording, sourceClosed = false): Promise<void> {
    try {
      if (this.db instanceof RealDbAdapter) await this.db.drainLapWrites(session.sessionId);
      await capture.stop(sourceClosed);
    } catch (error) {
      this._completeNativeSources.delete(session.sessionId);
      if (this.db instanceof RealDbAdapter) this.db.releaseSessionSourceTracking(session.sessionId);
      capture.fail(error);
      await capture.stop(sourceClosed).catch((failure) => console.error("[DirectCapture] Failed to drain capture:", failure));
      throw error;
    }
  }

  private _writePrecedingRecords(records: readonly Pick<ParserSourceInput, "frame" | "timestampMs">[]): void {
    if (records.length === 0) return;
    const directCapture = this.recorder instanceof DirectSessionRecorderAdapter ? this.recorder.capture : null;
    this.recorder.writeRawCaptureBytes(encodeSegmentContextFrame());
    for (const { frame, timestampMs } of records) {
      const stored = directCapture?.withoutUnstoredChannels(frame) ?? frame;
      this.recorder.writeRawCaptureBytes(Buffer.concat([encodeFrameLength(stored.length, timestampMs), stored]));
    }
    this.recorder.writeRawCaptureBytes(encodeSegmentContextEndFrame());
  }

  private _writeProcessingTrigger(updateLapStart = true): void {
    const frame = this._processingNativeFrame;
    if (!frame || !this.recorder.active) return;
    const captured = this._parserSourceFrames.get(frame);
    if (captured?.epoch === this.recorder.epoch && captured.rawOffset !== undefined) return;
    const captureSource = this._processingCaptureSource;
    const initialCapture = this.recorder instanceof SparseSessionRecorderAdapter && this.recorder.sourceOrdinal === undefined;
    for (const context of this._pendingSessionContextFrames) this.recorder.writeRawCaptureBytes(context);
    this._pendingSessionContextFrames = [];
    if (captured?.locator && this.recorder instanceof SparseSessionRecorderAdapter && this.recorder.sourceOrdinal === undefined) {
      const plan = materializeParserInitializationPlan(captured.locator);
      if (!plan) throw new Error("Canonical parser initialization exceeded retained source history");
      if (plan.anchorPayload.byteLength > 0) {
        const gameId = this._recordingSession!.gameId;
        this.recorder.writeRawCaptureBytes(encodeParserBootstrapFrame(gameId, plan.anchorPayload));
        this._writePrecedingRecords(plan.precedingRecords);
      }
    }
    const reference: CapturedParserSource = captured ?? { parserSequence: -1, epoch: this.recorder.epoch, locator: null };
    if (this.recorder instanceof DirectSessionRecorderAdapter) this._discardDirectSourcesThrough(reference);
    reference.epoch = this.recorder.epoch;
    const sourceContext = initialCapture ? captureSource?.captureSessionContextRecords?.() : undefined;
    if (sourceContext?.length) {
      this.recorder.writeRawCaptureBytes(encodeSegmentContextFrame());
      for (const record of sourceContext) this.recorder.writeRawCaptureBytes(record);
      this.recorder.writeRawCaptureBytes(encodeSegmentContextEndFrame());
    }
    const prefixes = captureSource ? this._processingCapturePrefixes ??= captureSource.capturePrefixRecords() : undefined;
    if (prefixes && this.recorder instanceof DirectSessionRecorderAdapter) {
      reference.rawOffset = this.recorder.writePrefixedRecord(frame, this._processingTimestamp, prefixes, captureSource?.captureSessionContextRecords);
    } else {
      reference.rawOffset = this.recorder.getCurrentByteOffset();
      if (prefixes) for (const prefix of prefixes) this.recorder.writeRawCaptureBytes(prefix);
      this.recorder.writeRecord(frame, this._processingTimestamp);
    }
    if (captureSource) this._processingCaptureRecorded = true;
    reference.rawEndOffset = this.recorder.getCurrentByteOffset();
    if (this.recorder instanceof SparseSessionRecorderAdapter) reference.rawOrdinal = this.recorder.sourceOrdinal;
    this._parserSourceFrames.set(frame, reference);
    this._processingSource = reference;
    this._latestSource = reference;
    if (updateLapStart) this._lapDetector?.setCurrentLapByteOffset?.(reference.rawOffset, reference.rawOrdinal);
    if (reference.rawOrdinal !== undefined) this._lapDetector?.observeSourceRecord?.(reference.rawOffset, reference.rawEndOffset, reference.rawOrdinal);
  }

  private _observeSourceTail(): void {
    this._flushDirectSourcesThrough();
    const source = this._latestSource;
    if (source?.epoch === this.recorder.epoch && source.rawOffset !== undefined && source.rawEndOffset !== undefined && source.rawOrdinal !== undefined) {
      this._processingSource = source;
      this._lapDetector?.observeSourceRecord?.(source.rawOffset, source.rawEndOffset, source.rawOrdinal);
    }
  }

  private _observeDashboardPacket(
    sessionId: number | undefined,
    packet: TelemetryPacket,
    frameTimeMs?: number,
  ): void {
    if (sessionId === undefined) return;
    const entry = this._dashboardCaptureObservations.get(sessionId);
    if (entry) {
      const clock = getNativeSourceClock(packet, frameTimeMs);
      entry.observation.observe(packet, frameTimeMs, clock ? {
        sessionId: clock.sessionId, clockDomain: clock.domain, sourceTimeMs: clock.atMs,
        stints: this._attributionTracker.stints,
      } : undefined);
    }
  }

  /** Persist packet-pass facts only after raw capture is closed and source revision checkpointed. */
  async finalizeDashboardCaptureFacts(sessionIds?: readonly number[]): Promise<void> {
    if (this.prepareOnly) return;
    const requested = new Set(sessionIds ?? this._dashboardCaptureObservations.keys());
    const selected = new Set<number>();
    for (const id of requested) {
      const entry = this._dashboardCaptureObservations.get(id);
      if (!entry) {
        selected.add(id);
        continue;
      }
      for (const [otherId, other] of this._dashboardCaptureObservations) {
        if (entry.rawFile !== null && other.rawFile === entry.rawFile) selected.add(otherId);
      }
      selected.add(id);
    }

    const groups = new Map<string, number[]>();
    for (const id of selected) {
      const entry = this._dashboardCaptureObservations.get(id);
      const key = entry?.rawFile ? `file:${entry.rawFile}` : `session:${id}`;
      const group = groups.get(key);
      if (group) group.push(id);
      else groups.set(key, [id]);
    }

    for (const ids of groups.values()) {
      const checkpointId = ids[0]!;
      await markDashboardCaptureCheckpoint(checkpointId, false);
      let complete = true;
      for (const id of ids) {
        const entry = this._dashboardCaptureObservations.get(id);
        if (!entry) {
          complete = false;
          continue;
        }
        try {
          const published = await publishObservedDashboardCaptureFacts(id, entry.observation.toFacts());
          complete = complete && published;
        } catch (error) {
          complete = false;
          console.error(`[DashboardProcessor] Packet-pass publication failed for session ${id}:`, error);
        }
      }
      if (!complete) await markDashboardCaptureCheckpoint(checkpointId, true);
      for (const id of ids) this._dashboardCaptureObservations.delete(id);
    }
  }

  private async _waitForRetirementSlot(): Promise<void> {
    while (this._retiringCaptures.size >= 2) {
      const oldestRetirement = this._retiringCaptures.values().next().value;
      if (!oldestRetirement) break;
      await oldestRetirement;
    }
  }

  private _detachDirectCapture(previousSession: RecordingSession, recorder: DirectSessionRecorderAdapter, sourceClosed: boolean): void {
    if (this._retiringCaptures.size >= 2) throw new Error("Direct recording finalization budget exhausted");
    this._drainOwnership(previousSession);
    const source = recorder.detachCapture();
    if (!source) {
      this._releaseSourceMutation(previousSession.sessionId);
      return;
    }
    this._retiringSessions.set(previousSession.sessionId, previousSession);
    const retirement = this._finishDirectCapture(previousSession, source, sourceClosed).then(async () => {
      await this.finalizeDashboardCaptureFacts([previousSession.sessionId]);
      await this._reconcileRecordedSession(previousSession);
    }).finally(() => this._releaseSourceMutation(previousSession.sessionId));
    this._retiringCaptures.add(retirement);
    void retirement.catch((error) => console.error("[DirectCapture] Retired capture failed:", error));
    void retirement.finally(() => {
      this._retiringCaptures.delete(retirement);
      this._retiringSessions.delete(previousSession.sessionId);
    }).catch(() => {});
  }

  private _startRecorder(session: SessionState): RecordingSession {
    this._recordingSession = null;
    this.recorder.start(session.gameId);
    this.recorder.writeMetaFrame();
    const recording: RecordingSession = { sessionId: session.sessionId, gameId: session.gameId, sessionUID: session.sessionUID };
    this._recordingSession = recording;
    return recording;
  }

  private async _publishRecordingStart(session: SessionState, recording: RecordingSession): Promise<void> {
    const rawFile = this.recorder.path;
    if (!this.prepareOnly) {
      this._dashboardCaptureObservations.set(session.sessionId, {
        observation: new DashboardCaptureObservation(session.gameId, session.trackId ?? null), rawFile,
      });
    }
    if (rawFile) await this._registerRawRecording(session, recording, rawFile);
  }

  private _captureForStart(): DirectCaptureRecording | null {
    if (!(this.prepareOnly || this.db instanceof RealDbAdapter)) return null;
    return this.recorder instanceof DirectSessionRecorderAdapter ? this.recorder.capture : null;
  }

  private async _registerRawRecording(session: SessionState, recording: RecordingSession, rawFile: string): Promise<void> {
    const registration = this.db.updateSessionRawFile(
      session.sessionId, rawFile, this._lapDetector?.detectorId ?? LAP_DETECTOR_ID,
      this.recorder instanceof SparseSessionRecorderAdapter,
    );
    const capture = this._captureForStart();
    if (capture) {
      recording.directCapture = capture;
      capture.attachSession(session.sessionId, registration, (event) => this._handleDirectCaptureEvent(event));
    }
    this._writeProcessingTrigger();
    await registration;
    await recording.directCapture?.ready;
    if (!this.prepareOnly) await markDashboardCaptureCheckpoint(session.sessionId, false);
  }

  private _handleDirectCaptureEvent(event: Record<string, unknown>): void {
    this.ws.broadcastNotification(event);
    if (event.type !== "lap-capture-ready") return;
    const lap = this._sessionLaps.find((entry) => entry.id === event.lapId && entry.sessionId === event.sessionId);
    if (lap) this._refreshCapturedLap(event.sessionId, lap.id);
  }

  private _refreshCapturedLap(sessionId: unknown, lapId: number): void {
    void getLapProcessingByIds([lapId]).then(([projected]) => {
      const current = this._sessionLaps.find((entry) => entry.id === lapId && entry.sessionId === sessionId);
      if (!current || !projected) return;
      current.standaloneCaptureReady = true;
      current.processing = projected.processing;
      this._broadcastSessionLaps();
    }).catch((error) => console.error("[LivePipeline] Failed to refresh lap processing metadata:", error));
  }

  private async _beginSessionRecording(session: SessionState, previousSession: RecordingSession | null, previousCapture: CaptureObservationEntry | null, confirmedSourceClosed = false): Promise<void> {
    this._pendingRecordingStarts++;
    let recorderOwnsStart = false;
    try {
      if (previousSession?.directCapture && this.recorder instanceof DirectSessionRecorderAdapter) {
        await this._waitForRetirementSlot();
      }
      await withSessionCaptureMaintenanceLock(async () => {
        if (previousSession?.directCapture && this.recorder instanceof DirectSessionRecorderAdapter) {
          this._detachDirectCapture(previousSession, this.recorder, confirmedSourceClosed);
        } else {
          await this.recorder.stop();
        }
        const recording = this._startRecorder(session);
        recorderOwnsStart = true;
        this._pendingRecordingStarts--;
        await this._publishRecordingStart(session, recording);
      });
    } finally {
      if (!recorderOwnsStart) this._pendingRecordingStarts--;
    }
    await this._finalizePreviousRecording(previousSession, previousCapture);
  }

  private async _finalizePreviousRecording(previousSession: RecordingSession | null, previousCapture: CaptureObservationEntry | null): Promise<void> {
    if (!previousSession || previousSession.directCapture) return;
    if (previousCapture && previousCapture.rawFile !== this.recorder.path) {
      await this.finalizeDashboardCaptureFacts([previousSession.sessionId]);
    }
    void this._reconcileRecordedSession(previousSession).catch((error) => {
      console.error(`[Race Results] Failed to reconcile session ${previousSession.sessionId}:`, error);
    }).finally(() => this._releaseSourceMutation(previousSession.sessionId));
  }

  private async _resetSessionTrackers(session: SessionState): Promise<void> {
    const adapter = getServerGame(session.gameId);

    this.strategy?.bindCaptureEpoch(String(this.recorder.epoch));
    loadSettings();
    this.pitTracker.reset();
    try {
      this._voiceEngine.reset();
    } catch (error) {
      logger.error({ err: error }, "Live engineer voice engine reset failed");
    }
    this._raceEventDetector.reset();
    this._proximityRadar.reset();
    this._proximityBeeper.reset();
    this._gapTrend.reset();
    this._onTimelineReset?.();
    await this._resetTrackTrackers(session);
    if (this._screenStandings) void this._boardNames.start(session.sessionId);
    this.pitTracker.setTireWearAvailable(resolveAnalysisTelemetry(adapter).tireWearRate.source !== "unavailable");
    if (this._skipHistorySeeding) this._sessionLaps = [];
    else await this._seedSessionLaps(session.sessionId, session.gameId);
    this._broadcastSessionLaps();
  }

  private _setTrackEdges(gameId: GameId, trackIdentity: SessionState["trackId"]): void {
    const boundary = gameId === "ac-evo" || gameId === "fm-2023" ? resolveTrackBoundaryReference(gameId, trackIdentity) : null;
    const corridor = boundary?.source === "track-data" ? boundary.corridor : null;
    this._gapTrend.setTrackCorridor(gameId === "ac-evo" ? corridor : null);
    this._raceEventDetector.setTrackCorridor(gameId === "fm-2023" ? corridor : null);
  }

  /** Trackers keyed by track and car; rerun when the detector backfills an identity the session started without. */
  private async _resetTrackTrackers(session: SessionState): Promise<void> {
    const { gameId, trackId: trackIdentity, carId: carIdentity } = session;
    const isSameRun = this._trackerSessionId === session.sessionId && this._trackerTrackId === trackIdentity && this._trackerCarId === carIdentity;
    this._trackerSessionId = session.sessionId;
    this._trackerTrackId = trackIdentity;
    this._trackerCarId = carIdentity;
    this._markerRouteId = null;
    await this.sectorTracker.reset(trackIdentity, gameId, carIdentity);
    await this.segmentTracker.reset(gameId, trackIdentity);
    // A recording split restarts the trackers within the same session.
    if (!isSameRun) this._resetHistories();
    this._gapTrend.setTrackSegments(this.segmentTracker.trackSegments);
    this._setTrackEdges(gameId, trackIdentity);
    this.inputMarkerTracker.reset({ gameId, trackIdentity, carIdentity }, this.sectorTracker.getTrackLength());
  }

  private _resetHistories(): void {
    this._gapHistory.reset();
    this._segmentHistory.reset(this.segmentTracker.trackSegments);
    this._raceHistory.reset();
    this._rivalSections.reset(this.segmentTracker.trackSegments);
    this._latestPacket = null;
    this._latestGapTrend = null;
    this._screenStandings?.reset();
  }

  private _reportLapToHistories({ packets, lapNumber, lapTime, isValid, invalidReason, isPartial, classification, sectors }: LapCompleteEvent): void {
    // The detector's lap number can differ from the game's counter, which the histories follow.
    const lap = packets[packets.length >> 1]?.LapNumber ?? lapNumber;
    this._gapHistory.onLapReport({ lap, isValid, classification });
    this._segmentHistory.onLapReport({ lap, lapTimeS: lapTime, isValid, invalidReason, isPartial, classification, sectors });
  }

  private _isEngineerEnabled(gameId: GameId): boolean {
    if (typeof this._engineerEnabled !== "function") return this._engineerEnabled;
    if (this._engineerEnabledGameId !== gameId) {
      this._engineerEnabledCached = this._engineerEnabled(gameId);
      this._engineerEnabledGameId = gameId;
    }
    return this._engineerEnabledCached;
  }

  private _isEngineerActive(gameId: GameId): boolean {
    return this._isEngineerEnabled(gameId) && (this._engineerWanted?.(gameId) ?? true);
  }

  private _detectRaceEvents(packet: TelemetryPacket, projection: LiveProjection, gapTrend: LiveContext["derived"]["gapTrend"] | null, radar: ReturnType<ProximityRadar["feed"]> | null): void {
    const gameId = packet.gameId as GameId;
    const active = this._isEngineerActive(gameId);
    const resumed = active && !this._engineerRunning && this._engineerWanted !== undefined;
    this._engineerRunning = active;
    if (!active) return;
    try {
      if (resumed) {
        this._voiceEngine.reset();
        this._raceEventDetector.reset();
      }
      const flagMode = getFlagCalloutMode(gameId);
      this._raceEventDetector.setFlagSectorScope(flagMode === "off" ? "all" : flagMode);
      this._raceEventDetector.setTireThresholds(this.tireThresholdsFor(packet));
      const batch = this._raceEventDetector.detect(projection.semanticFrame, {
        gapTrend, radar: radar?.radar, spotter: radar?.spotter, screenPenalties: this._screenStandings?.penalties, screenTotalLaps: packet.screenTotalLaps,
      });
      this._raceHistory.onEvents(batch);
      if (batch.timelineEpoch !== this._raceTimelineEpoch) {
        this._raceTimelineEpoch = batch.timelineEpoch;
        // Resuming opens a new epoch on an unchanged timeline, so speech already on the radio still applies.
        if (!resumed) this._onTimelineReset?.();
      }
      publishTransient("race-events", "batch", batch);
    } catch (error) {
      logger.error({ err: error }, "Live engineer voice engine failed");
    }
  }

  handleLiveEngineerMessage(message: LiveEngineerDeliveryStatusV3): void {
    if (!this._lapDetectorGameId || !this._isEngineerActive(this._lapDetectorGameId)) return;
    try {
      this._voiceEngine.handle(message);
    } catch (error) {
      logger.error({ err: error }, "Live engineer voice engine failed to handle message");
    }
  }

  private async _switchNativeAttribution(): Promise<void> {
    await this._closeNativeAttribution();
    if (this._processingPacket) this._attributionTracker.observe(this._processingPacket, this._processingDriverBindings, this._processingTimestamp);
  }

  private _buildCallbacks(): LapDetectorCallbacks {
    return {
      onSessionStart: async (session) => {
        if (this.db.tryBeginSourceMutation) this._beginSourceMutation(session.sessionId);
        try {
        if (this.db.tryBeginSourceMutation && !await this.db.tryBeginSourceMutation(session.sessionId)) {
          throw new SessionSourceMutationActiveError(session.sessionId);
        }
        if (this._attributionSessionId !== null && this._attributionSessionId !== session.sessionId) {
          await this._switchNativeAttribution();
        }
        this._attributionSessionId = session.sessionId;
        // Reserve durable ownership before exposing an empty session to startup cleanup.
        if (this.strategyInput) await this.strategy?.start(session, this.strategyInput, session.sessionUID ?? `session-${session.sessionId}`);
        const previousSession = this._recordingSession;
        const previousCapture = previousSession
          ? this._dashboardCaptureObservations.get(previousSession.sessionId) ?? null
          : null;
        const confirmedF1SessionRotation = isF1SessionRotation(previousSession, session);
        if (previousSession && previousSession.sessionId !== session.sessionId) {
          previousCapture?.observation.finishSegment();
        }
        const continuing = this._continuingSegment && previousSession?.sessionId === session.sessionId && previousSession.gameId === session.gameId;
        this._continuingSegment = false;
        if (!continuing) await this._beginSessionRecording(session, previousSession, previousCapture, confirmedF1SessionRotation);
        await this._resetSessionTrackers(session);
        } catch (error) {
          this._releaseSourceMutation(session.sessionId);
          throw error;
        }
      },

      onLapComplete: (event) => {
        this.strategy?.prepareLap(event);
        this.inputMarkerTracker.onLapComplete(event, this.sectorTracker.getTrackLength());
        this.segmentTracker.onLapComplete(event.lapTime);
        this._reportLapToHistories(event);
        this.sectorTracker.recordLap(
          event.packets,
          event.lapTime,
          event.sectors,
          event.isValid && isPaceLap(event.classification),
        );
        if (event.isValid) {
          // Update distance-based wear curves when enabled by the adapter.
          const session = this._lapDetector?.session ?? null;
          if (session && getServerGame(session.gameId).runtime.pit.useDistanceBasedWearCurves) {
            this.pitTracker.updateWearCurves(event.packets, event.lapDistStart);
          }
        }
      },

      onLapSaved: (event) => {
        this.strategy?.savedLap(event);
        this.inputMarkerTracker.onLapSaved();
        this.ws.broadcastNotification({ type: "lap-saved", ...event });

        // Only populate the active session snapshot with laps owned by that session.
        const recording = this._recordingSession;
        if (!recording || recording.sessionId !== event.sessionId) return;
        const session = this._lapDetector?.session ?? null;
        if (!session || session.sessionId !== event.sessionId) return;
        const standaloneCaptureReady = recording.directCapture?.isLapReady(event.lapId);
        this._sessionLaps.push({
          id: event.lapId,
          sessionId: event.sessionId,
          lapNumber: event.lapNumber,
          lapTime: event.lapTime,
          isValid: event.isValid,
          ...(event.invalidReason !== null && { invalidReason: event.invalidReason }),
          classification: event.classification,
          createdAt: new Date().toISOString(),
          gameId: session.gameId,
          carId: session.carId,
          trackId: session.trackId,
          sectorTimes: event.sectors ?? undefined,
          processing: standaloneCaptureReady === true
            ? { state: "ready", stage: null, error: null }
            : { state: "processing", stage: "capture", error: null },
          standaloneCaptureReady,
        });
        if (this._sessionLaps.length > CURRENT_SESSION_LAP_SNAPSHOT_LIMIT) {
          this._sessionLaps.splice(0, this._sessionLaps.length - CURRENT_SESSION_LAP_SNAPSHOT_LIMIT);
        }
        this._broadcastSessionLaps();
      },
    };
  }


  private _getOrCreateDetector(gameId: GameId): ILapDetector {
    // Create a fresh detector if none exists, or if the game changed
    if (this._lapDetector === null || this._lapDetectorGameId !== gameId) {
      const serverAdapter = getServerGame(gameId);
      this._lapDetector = serverAdapter.createLapDetector({
        db: this.db,
        logger,
        bypassPacketRateFilter: this._bypassPacketRateFilter,
        callbacks: this._buildCallbacks(),
      });
      this._lapDetectorGameId = gameId;
      if (this._expectCompleteLapStart) {
        this._lapDetector.expectCompleteLapStart?.();
        this._expectCompleteLapStart = false;
      }
    }
    return this._lapDetector;
  }

  /**
   * Flush any in-progress lap at end-of-stream as an invalid incomplete lap.
   * Called when the recording ends or a session terminates.
   */
  async flushIncompleteLap(): Promise<void> {
    await this._withIngressPaused(async () => {
      this._observeSourceTail();
      await this._lapDetector?.flushIncompleteLap?.();
      this._drainOwnership();
    });
  }
  /** Persist a replaceable snapshot without ending the active session. */
  async snapshotIncompleteLap(): Promise<void> {
    await this._withIngressPaused(async () => {
      this._observeSourceTail();
      await this._lapDetector?.snapshotIncompleteLap?.();
      this._drainOwnership();
    });
  }

  /** Finalize detector and durable capture; readiness requires confirmed close evidence. */
  async finalizeCurrentSession(sourceClosed = false): Promise<void> {
    await this._withIngressPaused(() => this._finalizeCurrentSession(sourceClosed));
  }

  async clearStrategyHistory(sessionId: number, driverKey: string): Promise<number> {
    return this._withIngressPaused(async () => {
      await this.strategy?.admitClearBoundary(sessionId, driverKey);
      return raceStrategyRuntime().clearEstimates(sessionId, driverKey);
    });
  }

  private async _finalizeCurrentSession(sourceClosed = false): Promise<void> {
    const retirements = [...this._retiringCaptures];
    const finishCurrent = async () => {
      const session = this._recordingSession;
      this._observeSourceTail();
      await this._lapDetector?.finalizeCurrentSession?.();
      if (this.db instanceof RealDbAdapter && session) await this.db.drainLapWrites(session.sessionId);
      await this.strategy?.finish();
      await this._closeNativeAttribution();
      await this._finishRecordedSession(session, sourceClosed);
    };
    const results = await Promise.allSettled([finishCurrent(), ...retirements]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  /** Detect game-specific stale finalization and finish its durable capture. */
  async flushStaleSession(): Promise<void> {
    await this._withIngressPaused(async () => {
      // The game kept sending while packets were held up; they count as received only once they are processed.
      if (performance.now() - this._heldUpUntil < GAME_LOST_AFTER_MS) return;
      const session = this._recordingSession;
      this._observeSourceTail();
      await this._lapDetector?.flushStaleLap?.();
      if (!this._lapDetector?.session) await this._closeNativeAttribution();
      this._drainOwnership();
      if (session && !this._lapDetector?.session) {
        await this.strategy?.finish();
        await this._finishRecordedSession(session);
      }
      if (this._lastRunPacketAt && performance.now() - this._lastRunPacketAt >= GAME_LOST_AFTER_MS) {
        this._lastRunPacketAt = 0;
        await liveGameLost();
      }
    });
  }
  /** Seed in-memory session laps from DB (called once on session start). */
  private async _seedSessionLaps(sessionId: number, gameId: GameId): Promise<void> {
    try {
      const allLaps = await this.db.getLaps(gameId, CURRENT_SESSION_LAP_SNAPSHOT_LIMIT);
      const sessionLaps = allLaps.filter((l) => l.sessionId === sessionId).sort((a, b) => a.id - b.id);
      if (sessionLaps.length > CURRENT_SESSION_LAP_SNAPSHOT_LIMIT) {
        sessionLaps.splice(0, sessionLaps.length - CURRENT_SESSION_LAP_SNAPSHOT_LIMIT);
      }
      this._sessionLaps = sessionLaps;
    } catch {
      this._sessionLaps = [];
    }
  }

  /** Push in-memory session laps to all WS clients. */
  private _broadcastSessionLaps(): void {
    this.ws.broadcastNotification({ type: "session-laps", laps: this._sessionLaps });
  }

  /** Ends driver and source proof where the dropped packet would have been processed: behind every packet already waiting. */
  private async _breakProofAtOverflow(): Promise<void> {
    while (this._ingressBarrier) await this._ingressBarrier;
    await this._packetQueue;
    this._originalSourceIntegrityComplete = false;
    this._attributionTracker.invalidate();
  }

  /** Queued historical frames must not inherit a later user confirmation. */
  private _bindingsAtIngress(gameId: GameId): DriverActorBinding[] | undefined {
    if (this._driverBindingRevision < 0) return undefined;
    const queued = this._ingressBarrier || this._queuedPacketBytes > 0
      || (this._lapDetectorGameId && this._lapDetectorGameId !== gameId);
    return queued ? this._driverBindings : undefined;
  }

  /**
   * Shared telemetry processing pipeline used by every telemetry source.
   *
   * Capture and tracking stay full-rate; WebSocket publication has its own cadence.
   * Stages: record sourceFrame → optional native dev copy → normalize → detector/sector/pit/BestLap → project → publish.
   */
  async processPacket(packet: TelemetryPacket, source?: PacketSourceReference, frameTimeMs?: number): Promise<void> {
    const nativeFrame = Buffer.isBuffer(source) ? source : null;
    const captured = nativeFrame ? this._parserSourceFrames.get(nativeFrame) : undefined;
    frameTimeMs ??= captured?.timestampMs;
    this._nativeBindingCandidates?.observeSource(packet, getNativeSourceClock(packet, frameTimeMs), frameTimeMs);
    const evidenceEpoch = this._driverEvidenceEpochs.get(packet.gameId) ?? 0;
    const bindingsAtIngress = this._bindingsAtIngress(packet.gameId);
    const reservedBytes = LIVE_INGRESS_PACKET_OVERHEAD_BYTES + (nativeFrame?.length ?? 0);
    const locator = captured?.locator ?? null;
    const history = this._queuedPacketHistory;
    if (this._queuedPacketBytes + history.bytes + reservedBytes + history.growth(locator) > LIVE_INGRESS_QUEUE_BYTES) {
      const error = new Error("Recording detector queue capacity exhausted");
      this._originalSourceIntegrityComplete = false;
      void this._breakProofAtOverflow();
      this._failRecordingAfterOverflow(error);
      throw error;
    }
    // Waiting for lifecycle operations consumes the same budget as detector work.
    this._queuedPacketBytes += reservedBytes;
    history.retain(locator);
    if (captured) captured.awaitingDetector = true;
    try {
      while (this._ingressBarrier) await this._ingressBarrier;
      const previous = this._packetQueue;
      let release!: () => void;
      this._packetQueue = new Promise<void>((resolve) => { release = resolve; });
      const processing = (async () => {
        await previous;
        const startedAt = performance.now();
        try {
          const capture = this._recordingSession?.directCapture;
          if (capture?.active && !capture.standbyReady) await capture.waitForStandby();
          await this._processPacket(packet, source, frameTimeMs, evidenceEpoch, bindingsAtIngress);
        } catch (error) {
          this._recordingSession?.directCapture?.fail(error);
          this._originalSourceIntegrityComplete = false;
          this._attributionTracker.invalidate();
          throw error;
        } finally {
          this._processingNativeFrame = null;
          this._processingSource = null;
          this._processingTimestamp = undefined;
          this._processingCaptureSource = null;
          this._processingCapturePrefixes = undefined;
          this._processingCaptureRecorded = false;
          this._processingPacket = null;
          this._noteIfHeldUp(startedAt);
          if (captured) captured.awaitingDetector = false;
          release();
        }
      })();
      this._activePacketProcessing.add(processing);
      try {
        await processing;
      } finally {
        this._activePacketProcessing.delete(processing);
        if (this._activePacketProcessing.size === 0 && !this._ingressBarrier) this._flushDirectSourcesThrough();
      }
    } finally {
      this._queuedPacketBytes -= reservedBytes;
      history.release(locator);
      if (captured) captured.awaitingDetector = false;
    }
  }

  private _feedInputMarkers(packet: TelemetryPacket, sectors: LiveSectorData | null) {
    const trackLength = this.sectorTracker.getTrackLength();
    const lapDistanceM = markerLapDistanceM(packet, sectors, trackLength, this.sectorTracker.getLapDistStart());
    return this.inputMarkerTracker.feed(packet, lapDistanceM, trackLength);
  }

  private _rawOrdinalFor(frame: Buffer | null): number | undefined {
    if (this._recordingSession?.directCapture?.hasFailed || !frame) return undefined;
    return this._parserSourceFrames.get(frame)?.rawOrdinal
      ?? (this.recorder instanceof SparseSessionRecorderAdapter ? this.recorder.sourceOrdinal : undefined);
  }

  private _beginProcessing(source: PacketSourceReference | undefined, frameTimeMs: number | undefined): void {
    this._processingCaptureSource = source && !Buffer.isBuffer(source) && "frame" in source ? source : null;
    this._processingNativeFrame = Buffer.isBuffer(source) ? source : this._processingCaptureSource?.frame ?? null;
    this._processingTimestamp = frameTimeMs;
    this._processingSource = this._processingNativeFrame ? this._parserSourceFrames.get(this._processingNativeFrame) ?? null : null;
  }

  private _canRecordPacketsOf(gameId: GameId): boolean {
    if (!this.recorder.active || this._recordingSession?.directCapture?.hasFailed) return false;
    return !(this.recorder instanceof DirectSessionRecorderAdapter) || this._recordingSession?.gameId === gameId;
  }

  /** Returns the packet's byte offset in the recording, or undefined when it is not recorded. */
  private _recordPacketSource(gameId: GameId, source: PacketSourceReference | undefined, detector: ILapDetector, frameTimeMs: number | undefined): number | undefined {
    if (!source || !this._canRecordPacketsOf(gameId)) return undefined;
    if (Buffer.isBuffer(source)) return this._recordNativeFrame(source, detector, frameTimeMs);
    if (!("frame" in source)) return source.rawOffset;
    this._writeProcessingTrigger(false);
    return this._processingSource?.rawOffset;
  }

  private _recordNativeFrame(frame: Buffer, detector: ILapDetector, frameTimeMs: number | undefined): number {
    const epoch = this.recorder.epoch;
    const captured = this._parserSourceFrames.get(frame);
    if (captured?.epoch === epoch && captured.rawOffset !== undefined) return captured.rawOffset;
    const rawByteOffset = this.recorder.getCurrentByteOffset();
    this.recorder.writeRecord(frame, frameTimeMs);
    const reference: CapturedParserSource = captured ?? { parserSequence: -1, epoch, locator: null };
    reference.epoch = epoch;
    reference.rawOffset = rawByteOffset;
    reference.rawEndOffset = this.recorder.getCurrentByteOffset();
    reference.rawOrdinal = this.recorder instanceof SparseSessionRecorderAdapter ? this.recorder.sourceOrdinal : undefined;
    this._parserSourceFrames.set(frame, reference);
    this._processingSource = reference;
    this._latestSource = reference;
    if (reference.rawOrdinal !== undefined) detector.observeSourceRecord?.(rawByteOffset, this.recorder.getCurrentByteOffset(), reference.rawOrdinal);
    return rawByteOffset;
  }

  private _observeRecordedPacket(detector: ILapDetector, packet: TelemetryPacket, rawByteOffset: number | undefined, rawOrdinal: number | undefined): void {
    if (rawByteOffset === undefined || rawOrdinal === undefined) return;
    const end = this._processingSource?.rawEndOffset ?? this.recorder.getCurrentByteOffset();
    detector.observeSourceRecord?.(rawByteOffset, end, rawOrdinal);
    if (detector.shouldCheckpointBeforeWrite(packet)) this.recorder.requestFullCheckpoint?.();
  }

  private _observeExperimentRun(detector: ILapDetector, packet: TelemetryPacket): Promise<void> | undefined {
    if (!this._experimentRuns) return undefined;
    this._lastRunPacketAt = performance.now();
    const session = detector.session;
    return session ? observeLiveSession(session, packet) : undefined;
  }

  private _failOverflowedSource(): void {
    if (!this._sourceOverflow || !this._recordingSession?.directCapture) return;
    this._recordingSession.directCapture.fail(this._sourceOverflow);
    this._sourceOverflow = null;
  }

  /** A recording that started while the detector ran does not yet hold the packet that started it. */
  private _recordSourceInNewEpoch(source: PacketSourceReference | undefined, epochBefore: number, detector: ILapDetector): void {
    if (!source || !this.recorder.active || this.recorder.epoch === epochBefore) return;
    if (this._processingNativeFrame) this._writeProcessingTrigger();
    else if ("rawOffset" in source) detector.setCurrentLapByteOffset?.(source.rawOffset);
  }

  private _hasNewTrackOrCar(session: SessionState): boolean {
    return session.sessionId === this._trackerSessionId &&
      (session.trackId !== this._trackerTrackId || session.carId !== this._trackerCarId);
  }

  private async _observeNativeAttribution(packet: TelemetryPacket, frameTimeMs: number | undefined, evidenceEpoch: number, bindingsAtIngress: readonly DriverActorBinding[] | undefined): Promise<void> {
    this._processingPacket = packet;
    const clock = getNativeSourceClock(packet, frameTimeMs);
    const actor = packet.driverActor;
    const freshActor = packet.IsRaceOn === 1 && actor && actor.gameId === packet.gameId && clock && actor.clockDomain === clock.domain && actor.sessionId === clock.sessionId &&
      Number.isFinite(actor.observedAtMs) && actor.observedAtMs <= clock.atMs &&
      clock.atMs - actor.observedAtMs <= nativeDriverEvidenceMaxAgeMs(packet.gameId) &&
      (actor.evidenceExpiresAtMs === undefined || clock.atMs <= actor.evidenceExpiresAtMs)
      ? actor : null;
    const bindings = await this._readDriverBindings(freshActor);
    const automaticNativeRole = bindings.some((binding) => binding.gameId === packet.gameId &&
      binding.snapshot?.confirmation === "native_verified" && (binding.source === "ac-evo-shared-memory" ||
        binding.source === "lmu-shared-memory-player-scoring" || binding.source === "f1-2025-udp-local-controller"));
    this._processingDriverBindings = bindingsAtIngress && !automaticNativeRole ? bindingsAtIngress : bindings;
    if (this._attributionEvidenceEpoch !== -1 && this._attributionEvidenceEpoch !== evidenceEpoch) this._attributionTracker.invalidate();
    this._attributionEvidenceEpoch = evidenceEpoch;
    this._attributionTracker.observe(packet, this._processingDriverBindings, frameTimeMs);
  }

  private async _processPacket(packet: TelemetryPacket, source: PacketSourceReference | undefined, frameTimeMs?: number,
    evidenceEpoch = 0, bindingsAtIngress?: readonly DriverActorBinding[]): Promise<void> {
    applyFrameTime(packet, frameTimeMs);
    if (this._lapDetector && this._lapDetectorGameId !== packet.gameId) {
      this._observeSourceTail();
      await this._lapDetector.finalizeCurrentSession?.();
      await this._closeNativeAttribution();
      this._drainOwnership();
    }
    const detector = this._getOrCreateDetector(packet.gameId);
    this._beginProcessing(source, frameTimeMs);
    await this._observeNativeAttribution(packet, frameTimeMs, evidenceEpoch, bindingsAtIngress);
    if (this._processingSource) this._flushDirectSourcesThrough(this._processingSource);

    const epochBefore = this.recorder.epoch;
    const rawByteOffset = this._recordPacketSource(packet.gameId, source, detector, frameTimeMs);

    const adapter = getServerGame(packet.gameId);
    if (this.ws.wantsDevTelemetry) {
      this.ws.stageDevTelemetry(structuredClone(packet));
    }

    normalizeTelemetryPacket(packet, adapter.suspensionTravelRangeMm);

    const rawOrdinal = this._rawOrdinalFor(this._processingNativeFrame);
    this._observeRecordedPacket(detector, packet, rawByteOffset, rawOrdinal);
    this.strategyInput = packet;
    this.strategy?.beginFrame(packet);
    await detector.feed(packet, rawByteOffset, rawOrdinal);
    if (detector.session && packet.LapNumber !== this._lastAttributionLap) {
      await this.db.setSessionDriverAttribution(detector.session.sessionId, this._attributionTracker.stints);
      this._lastAttributionLap = packet.LapNumber;
    }
    if (adapter.suspensionThresholds.calibrateFromIdle) await this._observeSuspensionIdle(detector.session?.sessionId, packet);
    const observing = this._observeExperimentRun(detector, packet);
    if (observing) await observing;
    this._failOverflowedSource();
    this._recordSourceInNewEpoch(source, epochBefore, detector);
    this._drainOwnership();
    const currentSession = detector.session;
    if (currentSession && this._hasNewTrackOrCar(currentSession)) await this._resetTrackTrackers(currentSession);
    this._publishPacket(packet, adapter, detector, currentSession, frameTimeMs);
  }

  private _publishPacket(packet: TelemetryPacket, adapter: ServerGameAdapter, detector: ILapDetector, currentSession: SessionState | null, frameTimeMs: number | undefined): void {
    const screen = this._screenStandings;
    if (screen) {
      screen.observe(packet);
      packet.screenTotalLaps = screen.totalLaps ?? packet.screenTotalLaps;
      packet.screenPracticeTimeLeftS = screen.practiceTimeLeftS ?? undefined;
      packet.screenTireCompound = screen.tireCompound ?? packet.screenTireCompound;
    }
    const strategyIdentityMatches = this._strategyMatches(packet, currentSession);
    this._observeStrategy(packet, adapter, strategyIdentityMatches);
    if (this._processingCaptureRecorded) this._processingCaptureSource?.acknowledgeRecorded();

    this._observeDashboardPacket(detector.session?.sessionId, packet, frameTimeMs);
    const runRoute = this.liveRunRoute(adapter, packet);
    if (runRoute) this._followMarkerRoute(runRoute);
    const sectors = this.sectorTracker.feed(packet);
    this._applySessionBestLap(packet, adapter, detector);
    const pit = strategyIdentityMatches ? this._feedPitTracker(packet) : null;

    // Live Tuning Dashboard transient detector — gated, off by default. Stateless
    // per-packet call; skipped entirely (no cost) unless the client opted in.
    const liveIssues = this._liveIssuesEnabled ? detectLiveIssues(packet, this.sectorTracker.getTrackLength()) : undefined;

    const inputMarkers = this._feedInputMarkers(packet, sectors);
    const segmentTrackLengthM = this.sectorTracker.getTrackLength();
    const segmentLapDistanceM = markerLapDistanceM(packet, sectors, segmentTrackLengthM, this.sectorTracker.getLapDistStart());
    const segments = this.segmentTracker.feed(packet, segmentLapDistanceM, segmentTrackLengthM);

    const nativeValues = liveNativeValuesFor(packet);
    if (currentSession) this._observeHistories(packet, nativeValues, segmentLapDistanceM, segmentTrackLengthM);

    const contextInput = { sectors, pit, liveIssues, inputMarkers, segments, runRoute };
    const projection = this.projector.project({
      packet,
      nativeValues,
      sessionId: detector.session?.sessionId,
      ...contextInput,
      receivedAtMs: Date.now(),
    });
    this._publishProjection(packet, projection, contextInput, detector, frameTimeMs);
    this._broadcastDevState(detector);
  }

  private _strategyMatches(packet: TelemetryPacket, session: SessionState | null): boolean {
    if (!this.strategy) return true;
    return session != null &&
      session.gameId === packet.gameId && session.carId === packet.carId && session.trackId === packet.trackId;
  }

  private _observeStrategy(packet: TelemetryPacket, adapter: ServerGameAdapter, identityMatches: boolean): void {
    if (identityMatches) this.strategy?.observe(packet);
    if (!this.strategy?.consumeTireReset()) return;
    this.pitTracker.setTireWearAvailable(false);
    this.pitTracker.setTireWearAvailable(resolveAnalysisTelemetry(adapter).tireWearRate.source !== "unavailable");
  }

  private _followMarkerRoute(runRoute: LiveRunRoute): void {
    if (!runRoute.routeId || runRoute.routeId === this._markerRouteId) return;
    this._markerRouteId = runRoute.routeId;
    this.inputMarkerTracker.setRoute(runRoute.routeId);
  }

  /** Prefer detector state when the adapter marks native best-lap data weak. */
  private _applySessionBestLap(packet: TelemetryPacket, adapter: ServerGameAdapter, detector: ILapDetector): void {
    if (!adapter.runtime.bestLapFromSession) return;
    const sessionBest = detector.session?.bestLapTime ?? 0;
    if (sessionBest > 0) packet.BestLap = sessionBest;
  }

  private _feedPitTracker(packet: TelemetryPacket): LivePitData {
    const pit = this.pitTracker.feed(packet, this.sectorTracker.getTrackLength(), this.sectorTracker.getLapDistStart(), this.tireThresholdsFor(packet));
    this.strategy?.apply(packet, pit);
    return pit;
  }

  private _observeHistories(packet: TelemetryPacket, nativeValues: ReturnType<typeof liveNativeValuesFor>, lapDistanceM: number | null, trackLengthM: number): void {
    this._latestPacket = packet;
    this._latestPacketAtMs = Date.now();
    this._segmentHistory.observe(this.segmentTracker.completedLap);
    this._raceHistory.observe(packet, this._gapHistory.observe(packet, nativeValues, this._latestGapTrend));
    const playerFraction = lapDistanceM === null || trackLengthM <= 0 ? null : lapDistanceM / trackLengthM;
    this._rivalSections.observe(packet, nativeValues, this._latestGapTrend, playerFraction, trackLengthM);
  }

  private _publishProjection(
    packet: TelemetryPacket,
    projection: LiveProjection,
    contextInput: LiveContext["input"] & Pick<LiveTelemetryPublication, "liveIssues">,
    detector: ILapDetector,
    frameTimeMs: number | undefined,
  ): void {
    const { sensitivity, maxFrequencyHz } = getProximityBeepSettings();
    const radarResult = projection.radarFrame ? this._proximityRadar.feed(projection.radarFrame, semanticFrameTimeMs(projection.radarFrame), sensitivity, isProximityMuted(packet)) : null;
    const gapTrend = this._feedGapTrend(packet, projection);
    const derived = derivedLiveContext(radarResult, gapTrend);
    if (projection.frame) projection.frame = { ...projection.frame, context: { ...projection.frame.context, ...derived } };
    this._lastLiveContext = { sessionId: detector.session?.sessionId, input: contextInput, derived };
    if (this.takePreviewed(frameTimeMs)) projection.frame = undefined;
    const { sectors, pit, liveIssues, inputMarkers } = contextInput;
    this.ws.publishTelemetry({ packet, sectors, pit, liveIssues, inputMarkers, projection });
    this._detectRaceEvents(packet, projection, gapTrend, radarResult);
    if (projection.radarFrame && this._isEngineerEnabled(packet.gameId as GameId)) this._proximityBeeper.update(radarResult?.radar ?? null, maxFrequencyHz);
  }

  private _feedGapTrend(packet: TelemetryPacket, projection: LiveProjection): LiveGapTrendData | null {
    this._gapTrend.setStationaryCallouts(getStationaryCalloutsEnabled(packet.gameId as GameId));
    if (projection.radarFrame) {
      this._latestGapTrend = this._gapTrend.feed(projection.radarFrame, semanticFrameTimeMs(projection.radarFrame));
    } else if (this._screenStandings) {
      this._latestGapTrend = this._gapTrend.feedScreen(screenGapsOf(this._screenStandings.standings), semanticFrameTimeMs(projection.semanticFrame), packet.LastLap);
    } else return null;
    this._screenStandings?.observeGaps(this._latestGapTrend);
    const board = this._screenStandings?.spokenBoard;
    if (board && this._latestGapTrend) this._latestGapTrend = withBoardDrivers(this._latestGapTrend, board);
    if (this._screenStandings) this._boardNames.observe(this._screenStandings.standings, this._latestGapTrend, packet.TimestampMS, this._screenStandings.readId);
    return this._latestGapTrend;
  }

  private _trackedCars(): TrackedCar[] {
    return this._gapTrend.trackedCars().map((tracked) => ({ ...tracked, name: this._boardNames.nameOf(tracked.carId) ?? null }));
  }

  private _broadcastDevState(detector: ILapDetector): void {
    if (this._skipDevState || !this.ws.wantsDevState) return;
    this.ws.broadcastDevState({
      lapDetector: detector.getDebugState?.() ?? {},
      sectorTracker: this.sectorTracker.getDebugState(),
      pitTracker: this.pitTracker.getDebugState(),
    });
  }

  private async _observeSuspensionIdle(sessionId: number | undefined, packet: SuspensionIdlePacket): Promise<void> {
    if (sessionId === undefined) return;
    if (this._suspensionIdle?.sessionId !== sessionId) this._suspensionIdle = { sessionId, tracker: new SuspensionIdleTracker() };
    const idle = this._suspensionIdle.tracker.observe(packet);
    if (!idle) return;
    try {
      await this.db.saveSuspensionIdle?.(sessionId, idle);
    } catch (error) {
      logger.error({ err: error, sessionId }, "Saving the parked suspension height failed");
    }
  }

  /** Returns the packet's byte offset in the recording, or undefined when it is not recorded. */
  private _recordLapIndexSource(packet: LapIndexPacket, source: PacketSourceReference | undefined, detector: ILapDetector, frameTimeMs: number | undefined): number | undefined {
    if (!source || !this.recorder.active) return undefined;
    if (!Buffer.isBuffer(source)) {
      if (!("frame" in source)) return source.rawOffset;
      this._writeProcessingTrigger(false);
      return this._processingSource?.rawOffset;
    }
    const captured = this._parserSourceFrames.get(source);
    if (captured?.epoch === this.recorder.epoch && captured.rawOffset !== undefined) return captured.rawOffset;
    if (detector.shouldCheckpointBeforeWrite(packet as TelemetryPacket)) this.recorder.requestFullCheckpoint?.();
    const rawByteOffset = this.recorder.getCurrentByteOffset();
    this.recorder.writeRecord(source, frameTimeMs);
    return rawByteOffset;
  }

  private _lapIndexOrdinal(source: PacketSourceReference | undefined): number | undefined {
    const currentOrdinal = this.recorder instanceof SparseSessionRecorderAdapter ? this.recorder.sourceOrdinal : undefined;
    if (this._processingNativeFrame) return this._parserSourceFrames.get(this._processingNativeFrame)?.rawOrdinal ?? currentOrdinal;
    // Source-less import completion context is stored outside the owned window.
    // Its boundary is one native record beyond the last owned record, not that record's ordinal.
    return source === undefined && currentOrdinal !== undefined ? currentOrdinal + 1 : undefined;
  }

  /**
   * Metadata-only canonical import path. Records and feeds lap detection,
   * while avoiding live-only trackers, projection, publication, and issues.
   */
  async processLapIndexPacket(packet: LapIndexPacket, source?: PacketSourceReference, frameTimeMs?: number): Promise<void> {
    const detector = this._getOrCreateDetector(packet.gameId);
    this._beginProcessing(source, frameTimeMs);
    try {
      const epochBefore = this.recorder.epoch;
      const rawByteOffset = this._recordLapIndexSource(packet, source, detector, frameTimeMs);
      const adapter = getServerGame(packet.gameId);
      const telemetryPacket = packet as unknown as TelemetryPacket;
      normalizeTelemetryPacket(telemetryPacket, adapter.suspensionTravelRangeMm);
      const rawOrdinal = this._lapIndexOrdinal(source);
      if (rawByteOffset !== undefined && rawOrdinal !== undefined) {
        detector.observeSourceRecord?.(rawByteOffset, this.recorder.getCurrentByteOffset(), rawOrdinal);
      }
      await detector.feed(telemetryPacket, rawByteOffset, rawOrdinal);
      if (adapter.suspensionThresholds.calibrateFromIdle) await this._observeSuspensionIdle(detector.session?.sessionId, packet);
      this._recordSourceInNewEpoch(source, epochBefore, detector);
      this._drainOwnership();
      this._observeDashboardPacket(detector.session?.sessionId, telemetryPacket, frameTimeMs);
      if (this._processingCaptureRecorded) this._processingCaptureSource?.acknowledgeRecorded();
    } finally {
      this._processingNativeFrame = null;
      this._processingSource = null;
      this._processingTimestamp = undefined;
      this._processingCaptureSource = null;
      this._processingCapturePrefixes = undefined;
      this._processingCaptureRecorded = false;
    }
  }

  async flushSessionRecorder(): Promise<void> {
    await this._withIngressPaused(async () => {
      if (this._recordingSession?.directCapture) await this._finalizeCurrentSession(false);
      else await withSessionCaptureMaintenanceLock(() => this.recorder.stop());
    });
  }

  /**
   * Preserve parser context in imported captures without feeding its stale
   * telemetry values through the lap detector.
   */
  recordSessionContextFrame(sourceFrame: Buffer, completeLapStart = false, frameTimeMs?: number): void {
    this.recordSessionContextRecords([encodeFrameLength(sourceFrame.length, frameTimeMs), sourceFrame], completeLapStart);
  }
  recordSessionContextRecords(records: readonly Buffer[], completeLapStart = false): void {
    this._expectCompleteLapStart ||= completeLapStart;
    const contextRecord = Buffer.concat([encodeSegmentContextFrame(), ...records, encodeSegmentContextEndFrame()]);
    if (this.recorder.active) {
      this.recorder.writeRawCaptureBytes(contextRecord);
    } else {
      this._pendingSessionContextFrames.push(contextRecord);
    }
  }
  recordParserBootstrap(gameId: GameId, payload: Buffer, completeLapStart = false): void {
    this._expectCompleteLapStart ||= completeLapStart;
    const record = encodeParserBootstrapFrame(gameId, payload);
    if (this.recorder.active) {
      this.recorder.writeRawCaptureBytes(record);
      return;
    }
    this._pendingSessionContextFrames.push(record);
  }

  /**
   * Preserve parser context in imported captures without feeding its stale
   * telemetry values through the lap detector.
   */

  /**
   * Drop in-memory ownership of a session deleted through the API.
   * Next packet creates a fresh DB session and capture without restarting game source.
   */
  async recoverDeletedSessions(sessionIds: readonly number[]): Promise<boolean> {
    return this._withIngressPaused(async () => {
      const activeSessionId = this._lapDetector?.session?.sessionId;
      if (activeSessionId === undefined || !sessionIds.includes(activeSessionId)) return false;
      this.strategy?.discardSession(activeSessionId);
      const capture = this._recordingSession?.directCapture;
      const invalidated = new Error("Recording session was deleted");
      capture?.fail(invalidated);

      this._lapDetector = null;
      this._lapDetectorGameId = null;
      this._recordingSession = null;
      for (const sessionId of sessionIds) this._dashboardCaptureObservations.delete(sessionId);
      this._attributionSessionId = null;
      this._attributionTracker = new NativeAttributionTracker();
      this._lastAttributionLap = null;
      this._originalSourceIntegrityComplete = true;
      this._attributionEvidenceEpoch = -1;
      this._continuingSegment = false;
      this._pendingSessionContextFrames = [];
      this._sessionLaps = [];
      for (const pending of this._pendingDirectSources) if (pending) pending.reference.pendingDirect = false;
      this._pendingDirectSources.length = 0;
      this._pendingDirectHead = 0;
      this._pendingDirectBytes = 0;
      this._pendingDirectHistory = new RetainedParserHistory();
      try { await withSessionCaptureMaintenanceLock(() => this.recorder.stop()); }
      catch (error) { if (error !== invalidated) throw error; }
      this._broadcastSessionLaps();
      return true;
    });
  }

  /** Start next offline capture segment without rotating canonical session. */
  beginSessionSegment(): void {
    if (!this.recorder.active || !this._recordingSession) {
      throw new Error("Cannot begin import segment before a session has started");
    }
    this._dashboardCaptureObservations.get(this._recordingSession.sessionId)?.observation.finishSegment();
    this.recorder.writeSegmentBoundary();
    this._lapDetector = null;
    this._attributionTracker.sourceComplete = false;
    this._originalSourceIntegrityComplete = false;
    this._lapDetectorGameId = null;
    this._continuingSegment = true;
    this._expectCompleteLapStart = true;
  }

  /** Treat first parsed lap after an import boundary as a complete lap. */
  expectCompleteLapStart(): void {
    this._expectCompleteLapStart = true;
  }

  /** Flush buffered writes to disk without closing. */
  flushSessionRecorderBuffer(): void {
    this.recorder.flush();
    const sessionId = this._recordingSession?.sessionId;
    if (!this.prepareOnly && sessionId !== undefined) {
      void markDashboardCaptureCheckpoint(sessionId, false).catch((error) => {
        console.error(`[DashboardProcessor] Capture checkpoint failed for session ${sessionId}:`, error);
      });
    }
  }
  async drainSessionRecorderWrites(): Promise<void> {
    if (this.recorder instanceof DirectSessionRecorderAdapter) {
      await this.recorder.ready;
      await this.recorder.drainWrites();
    }
  }
}

let radioOutput: RadioOutput | null = null;
export function setRadioOutput(output: RadioOutput | null): void { radioOutput = output; }

// Module-level pipeline used by live runtime callers.
const _defaultWs: WsAdapter = {
  get wantsDevState() {
    return wsManager.wantsDevState;
  },
  get wantsDevTelemetry() {
    return wsManager.wantsDevTelemetry;
  },
  broadcast: (packet, sectors, pit, liveIssues) => wsManager.broadcast(packet, sectors, pit, liveIssues),
  stageDevTelemetry: (packet) => wsManager.stageDevTelemetry(packet),
  publishTelemetry: ({ packet, sectors, pit, liveIssues, projection }) => {
    wsManager.broadcast(packet, sectors, pit, liveIssues);
    if (projection) wsManager.publishTelemetry(projection);
    if (packet.lmuContext) wsManager.publishLmuContext(packet.lmuContext);
  },
  broadcastNotification(event) {
    if (isLiveEngineerVoiceLineMessageV3(event)) radioOutput?.line(event);
    else if (isProximityBeepMessageV1(event)) radioOutput?.beep(event.pan, event.volume);
    else wsManager.broadcastNotification(event);
  },
  broadcastDevState: (state) => wsManager.broadcastDevState(state),
  publishPreview: (projection) => wsManager.publishTelemetry(projection),
};
let _defaultDb: RealDbAdapter | undefined;
let _default: LiveTelemetryPipeline | undefined;
const _nativeBindingCandidateCache = new NativeBindingCandidateCache();
/** Driver binding candidates seen by this thread's pipeline. */
export const localNativeBindingCandidates = {
  list: () => _nativeBindingCandidateCache.listCandidates(),
  resolve: (candidateId: string, expectedBindingRevision: number) =>
    _nativeBindingCandidateCache.resolveCandidate(candidateId, expectedBindingRevision),
  consume(candidateId: string, sourceRevision: number): void {
    _nativeBindingCandidateCache.consumeCandidate(candidateId, sourceRevision);
    _defaultDb?.invalidateDriverBindingSnapshot();
    void _default?.refreshNativeDriverBindings().catch((error) =>
      console.warn("[NativeBindingCandidate] Committed binding refresh failed", error));
  },
  shareRevisionBuffer: (buffer: SharedArrayBuffer) => _nativeBindingCandidateCache.shareRevisionBuffer(buffer),
  announce: (sourceRevision: number) => _nativeBindingCandidateCache.announce(sourceRevision),
  invalidate: () => _nativeBindingCandidateCache.invalidate(),
  subscribeChanges: (listener: (sourceRevision: number) => void) => _nativeBindingCandidateCache.subscribeChanges(listener),
};
/** Main's view of driver binding candidates, wherever the live pipeline runs. */
export const nativeBindingCandidateHost = {
  sourceRevisionBuffer: _nativeBindingCandidateCache.sourceRevisionBuffer,
  async listCandidates() {
    const local = localNativeBindingCandidates.list();
    if (local.candidates.length > 0) return local;
    return await getRemoteLivePipeline()?.listNativeBindingCandidates() ?? local;
  },
  async resolveCandidate(candidateId: string, expectedBindingRevision: number) {
    return localNativeBindingCandidates.resolve(candidateId, expectedBindingRevision)
      ?? await getRemoteLivePipeline()?.resolveNativeBindingCandidate(candidateId, expectedBindingRevision) ?? null;
  },
  async consumeCandidate(candidateId: string, sourceRevision: number) {
    localNativeBindingCandidates.consume(candidateId, sourceRevision);
    await getRemoteLivePipeline()?.consumeNativeBindingCandidate(candidateId, sourceRevision);
  },
  subscribeChanges: localNativeBindingCandidates.subscribeChanges,
};

let finalizeSessionResult: (sessionId: number, gameId: GameId) => Promise<unknown> = reconcileSessionResult;
/** Result reconciliation replays whole captures; a live worker hands it to the main thread. */
export function setSessionResultFinalizer(finalizer: typeof finalizeSessionResult): void { finalizeSessionResult = finalizer; }
function defaultPipeline(): LiveTelemetryPipeline {
  _defaultDb ??= new RealDbAdapter({ sourceOrigin: { kind: "native_capture" } });
  return _default ??= new LiveTelemetryPipeline(_defaultDb, _defaultWs, {
    nativeBindingCandidates: _nativeBindingCandidateCache,
    engineerEnabled: (gameId: GameId) => isLiveEngineerEnabled(featureFlags(), gameId),
    engineerWanted: (gameId: GameId) => {
      const callouts = getRadioCallouts(gameId);
      return callouts.raceEngineer || (callouts.spotter && SPOTTER_GAMES.has(gameId)) || hasRaceEngineerProvider() || wsManager.wantsDevEvents;
    },
    experimentRuns: true,
    screenStandings: liveScreenStandings,
    onTimelineReset: () => radioOutput?.reset(),
    onSessionFinalized: async (sessionId, gameId) => {
      try {
        await finalizeSessionResult(sessionId, gameId);
      } catch (error) {
        console.error(`[Race Results] Failed to reconcile session ${sessionId}:`, error);
      }
    },
  });
}
registerActiveSessionQuery(() => isSessionActive());
subscribeParserSource((input) => { if (!dumpOnlyTelemetry) defaultPipeline().captureParserSource(input); });
subscribeParserDriverEvidenceInvalidation(({ gameId, timestampMs }) => { if (!dumpOnlyTelemetry) _default?.invalidateNativeDriverEvidence(gameId, timestampMs); });

// Wire session laps provider so WS manager can send laps on client connect
wsManager.setSessionLapsProvider(() => {
  const remote = getRemoteLivePipeline()?.state;
  return remote && (remote.session || !_default) ? remote.sessionLaps : _default?.sessionLaps ?? [];
});
/** Takes the delivery status of a line this thread's pipeline produced. */
export function handleLiveEngineerMessage(message: LiveEngineerDeliveryStatusV3): void {
  defaultPipeline().handleLiveEngineerMessage(message);
}
let dumpOnlyTelemetry = false;
export function setDumpOnlyTelemetryRouting(enabled: boolean): void { dumpOnlyTelemetry = enabled; }
export const processPacket = (packet: TelemetryPacket, source?: PacketSourceReference, frameTimeMs?: number) =>
  dumpOnlyTelemetry ? publishLivePacket(packet, frameTimeMs) : defaultPipeline().processPacket(packet, source, frameTimeMs);
export const drainSessionRecorderWrites = () => defaultPipeline().drainSessionRecorderWrites();
/** Run one stale-session check now; the maintenance interval does the same every 5 s. */
export const flushStaleSession = () => defaultPipeline().flushStaleSession();
/** Reader-level control changes invalidate UI capabilities without discarding captured historical stints. */
export const invalidateNativeBindingCandidates = (gameId: GameId, receivedAtMs: number): void =>
  _nativeBindingCandidateCache.invalidate(gameId, receivedAtMs);
const _dumpProjector = new LiveTelemetryProjector();
/** Publish a packet to live clients without capture, lap detection, or live trackers. */
export async function publishLivePacket(packet: TelemetryPacket, frameTimeMs?: number): Promise<void> {
  applyFrameTime(packet, frameTimeMs);
  const adapter = getServerGame(packet.gameId);
  normalizeTelemetryPacket(packet, adapter.suspensionTravelRangeMm);
  if (wsManager.wantsDevTelemetry) wsManager.stageDevTelemetry(structuredClone(packet));
  const projection = _dumpProjector.project({ packet, receivedAtMs: Date.now() });
  if (_default?.takePreviewed(frameTimeMs)) projection.frame = undefined;
  wsManager.broadcast(packet);
  wsManager.publishTelemetry(projection);
}

/** Show a queued frame early; `liveOnly` frames belong to no session. */
export function previewLivePacket(packet: TelemetryPacket, frameTimeMs: number, liveOnly: boolean): void {
  if (!liveOnly) {
    defaultPipeline().previewPacket(packet, frameTimeMs);
    return;
  }
  applyFrameTime(packet, frameTimeMs);
  normalizeTelemetryPacket(packet, getServerGame(packet.gameId).suspensionTravelRangeMm);
  defaultPipeline().markPreviewed(frameTimeMs);
  wsManager.publishTelemetry(_dumpProjector.project({ packet, receivedAtMs: Date.now() }));
}

export function failOverflowedRecording(error: Error): void {
  defaultPipeline().failOverflowedRecording(error);
}

export function livePipelineState(): RemoteLiveState {
  return defaultPipeline().remoteState;
}

/** The session recorded by this thread's own pipeline. */
export function liveEngineerSession(): LiveEngineerSession | null {
  return _default?.engineerSession ?? null;
}

function remoteSessionState(): RemoteLiveState | null {
  const state = getRemoteLivePipeline()?.state;
  return state?.session ? state : null;
}

/** Returns the current lap detector (may be null before the first packet is processed). */
export const lapDetector = {
  get session() {
    return remoteSessionState()?.session ?? _default?.lapDetector?.session ?? null;
  },
  get fuelHistory() {
    return remoteSessionState()?.fuelHistory ?? _default?.lapDetector?.fuelHistory ?? [];
  },
  get tireWearHistory() {
    return remoteSessionState()?.tireWearHistory ?? _default?.lapDetector?.tireWearHistory ?? [];
  },
  async snapshotIncompleteLap() {
    await _default?.snapshotIncompleteLap();
  },
  async finalizeCurrentSession(sourceClosed = false) {
    await _default?.finalizeCurrentSession(sourceClosed);
  },
};

/** Reset live ownership when user deletes active session. */
export async function recoverDeletedSessions(sessionIds: readonly number[]): Promise<boolean> {
  const remote = getRemoteLivePipeline();
  const recovered = await Promise.all([
    defaultPipeline().recoverDeletedSessions(sessionIds),
    remote?.recoverDeletedSessions(sessionIds) ?? false,
  ]);
  return recovered.includes(true);
}

export function clearStrategyHistory(sessionId: number, driverKey: string): Promise<number> {
  const remote = getRemoteLivePipeline();
  if (remote?.state.session?.sessionId === sessionId) return remote.clearStrategyHistory(sessionId, driverKey);
  return defaultPipeline().clearStrategyHistory(sessionId, driverKey);
}

export function liveIssuesEnabled(): boolean {
  return defaultPipeline().liveIssuesEnabled;
}

/** Toggle the Live Tuning Dashboard's per-packet transient issue detector. */
export function setLiveIssuesEnabled(enabled: boolean): void {
  defaultPipeline().setLiveIssuesEnabled(enabled);
  getRemoteLivePipeline()?.setLiveIssuesEnabled(enabled);
}

let _maintenanceInterval: NodeJS.Timeout | undefined;

/** Start only after runtime initialization; importing the pipeline must not start background work. */
export function startMaintenanceTasks(): void {
  if (_maintenanceInterval) return;
  _maintenanceInterval = setInterval(() => {
    if (dumpOnlyTelemetry || !_default) return;
    void _default.flushStaleSession().catch((error) => {
      console.error("[Live Telemetry] Stale session finalization failed:", error);
    });
  }, 5_000);
  _maintenanceInterval.unref?.();
}

/** Stop the module-level maintenance interval. */
export function stopMaintenanceTasks(): void {
  clearInterval(_maintenanceInterval);
  _maintenanceInterval = undefined;
}
registerProcessDisposer(stopMaintenanceTasks);

/** True while a session records or its capture files are still draining. */
export function isSessionActive(): boolean {
  return (_default?.isSessionActive ?? false) || (getRemoteLivePipeline()?.state.active ?? false);
}

/** Check under the capture-maintenance lock when admitting recorded evidence. */
export function isRecordingSession(sessionId: number): boolean {
  return (_default?.isRecordingSession(sessionId) ?? false) ||
    (getRemoteLivePipeline()?.state.recordingSessionIds.includes(sessionId) ?? false);
}

/** Flush and close the active session recorder. Call on graceful shutdown. */
export async function flushSessionRecorder(): Promise<void> {
  await _default?.finalizeCurrentSession();
}

/** Flush buffered writes to disk. Call periodically so lap offsets stay consistent with file size. */
export function flushSessionRecorderBuffer(): void {
  _default?.flushSessionRecorderBuffer();
}
