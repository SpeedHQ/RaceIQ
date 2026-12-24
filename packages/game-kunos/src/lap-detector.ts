import { classifyLapCategory } from "@raceiq/analysis-core/racing/laps/classification";
import { acEvoSessionTypeFromName } from "@raceiq/capture-formats/ac-evo/structs";
import { isPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import { KunosDetectorEngine, type KunosLapCapture } from "@raceiq/telemetry-core/processor/kunos-engine";
import type { DetectorOwnershipState, DetectorOwnershipTransition } from "@raceiq/telemetry-core/processor/ordinal-engine";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { CapturedDriverAttribution, DbAdapter, SessionIdentity } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { assessLapRecording, isPartialLapReason } from "@raceiq/telemetry-core/processor/lap-policy";
import { persistLapMetrics } from "@raceiq/game-sdk/lap-analysis/lap-fuel-tyre";
import { reconcileAutoExclusionsForLap } from "@raceiq/game-sdk/experiments/auto-exclude";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { resolveTrackSectors } from "@raceiq/game-sdk/tracks/sectors";
import type { TraceLogger } from "@raceiq/game-sdk/runtime/trace-logger";
import type {
  ILapDetector,
  LapDetectorCallbacks,
  LapDetectorOptions,
  LapSavedNotification,
  SessionState,
} from "@raceiq/game-sdk/lap-detection/types";
import { resolveAccRecordedLapValidity } from "@raceiq/telemetry-core/processor/kunos-policy";
import { classifyPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { captureLapDriverAttribution } from "@raceiq/game-sdk/lap-detection/native-attribution";

/** Shared Kunos (ACC / AC Evo) lap detector state machine. */
export class KunosLapDetector implements ILapDetector {
  readonly detectorId: string;
  private readonly engine: KunosDetectorEngine;
  private readonly loggerLabel: string;
  private readonly policy: LapDetectorOptions["policy"];
  protected readonly db: DbAdapter;
  private readonly onLapSaved?: LapDetectorCallbacks["onLapSaved"];
  private readonly onSessionStart?: LapDetectorCallbacks["onSessionStart"];
  private readonly onLapComplete_?: LapDetectorCallbacks["onLapComplete"];
  private provisionalAcEvoSessionType: string | null | undefined;
  private currentSession: SessionState | null = null;
  private lastAcEvoSourceIdentity: TelemetryPacket["acEvoIdentity"] | null = null;
  private attributionLapStartObserved = false;
  private lastAcEvoNamedSessionType: string | null = null;
  /** Source identity last tried by backfill; registration is idempotent, so an unchanged identity cannot resolve differently. */
  private lastBackfillIdentityKey: string | null = null;

  private readonly logger: TraceLogger | undefined;
  private lapPersistence: Promise<void> = Promise.resolve();

  private traceLap(game: string, event: string, fields: Record<string, unknown>): void {
    this.logger?.trace({ component: "capture", event, game, ...fields }, "Kunos lap capture trace");
  }

  protected constructor(opts: LapDetectorOptions, detectorId: string, loggerLabel: string) {
    this.db = opts.db;
    this.policy = opts.policy;
    this.logger = opts.logger;
    this.onLapSaved = opts.callbacks?.onLapSaved;
    this.onSessionStart = opts.callbacks?.onSessionStart;
    this.onLapComplete_ = opts.callbacks?.onLapComplete;
    this.detectorId = detectorId;
    this.loggerLabel = loggerLabel;
    this.engine = new KunosDetectorEngine({
      createSession: async packet => {
        this.attributionLapStartObserved = false;
        const identity = await this.resolveSessionIdentity(packet);
        const carId = identity?.carId ?? packet.carId;
        const trackId = identity?.trackId ?? packet.trackId;
        const sessionType = packet.acc?.acEvo?.sessionType ?? packet.acc?.sessionType;
        const sessionId = await this.db.insertSession(carId, trackId, packet.gameId, sessionType);
        const sessionName = packet.acc?.acEvo?.sessionName;
        this.provisionalAcEvoSessionType = packet.gameId === "ac-evo" && (!sessionName || !acEvoSessionTypeFromName(sessionName))
          ? sessionType ?? null
          : undefined;
        this.currentSession = { sessionId, carId, trackId, carPI: packet.CarPerformanceIndex, gameId: packet.gameId, sessionUID: packet.sessionUID, bestLapTime: 0 };
      },
      onSessionStarted: async () => { await this.onSessionStart?.(this.currentSession!); },
      backfillSessionIdentifiers: packet => this.backfillSessionIdentifiers(packet),
      isPitOnly: packets => classifyPitCycleLap(packets) === "pit lap",
      isOpenRoute: packet => this.isOpenRoute(packet),
      openRouteFinished: packet => this.isOpenRouteFinished(packet),
      isRoadNetwork: packet => this.isRoadNetwork(packet),
      emitLap: capture => this.emitLap(capture),
    });
  }
  get session(): SessionState | null { return this.currentSession; }
  getOwnershipState(): DetectorOwnershipState { return this.engine.getOwnershipState(); }
  subscribeOwnership(listener: (transition: DetectorOwnershipTransition) => void): () => void {
    return this.engine.subscribeOwnership(listener);
  }
  setCurrentLapByteOffset(offset: number, rawOrdinal?: number): void { this.engine.setCurrentLapByteOffset(offset, rawOrdinal); }
  observeSourceRecord(offset: number, endOffset: number, ordinal: number): void {
    this.engine.observeSourceRecord(offset, endOffset, ordinal);
  }
  drainOwnershipTransitions(): DetectorOwnershipTransition[] {
    return this.engine.drainOwnershipTransitions();
  }
  shouldCheckpointBeforeWrite(packet: TelemetryPacket): boolean {
    return this.engine.shouldCheckpoint(packet);
  }
  async feed(packet: TelemetryPacket, rawByteOffset?: number, rawOrdinal?: number): Promise<void> {
    if (packet.gameId === "acc" && packet.trackId && this.currentSession?.trackId &&
        packet.trackId !== this.currentSession.trackId) {
      await this.finalizeCurrentSession();
    }
    const identity = packet.gameId === "ac-evo" ? packet.acEvoIdentity : undefined;
    if (identity) {
      const previous = this.lastAcEvoSourceIdentity;
      if (previous && this.currentSession &&
        ((previous.carName && identity.carName && previous.carName !== identity.carName) ||
         (previous.trackName && identity.trackName &&
          (previous.trackName !== identity.trackName || previous.trackConfiguration !== identity.trackConfiguration)))) {
        await this.finalizeCurrentSession();
      }
      this.lastAcEvoSourceIdentity = identity;
    }
    if (packet.gameId === "ac-evo") {
      const namedType = acEvoSessionTypeFromName(packet.acc?.acEvo?.sessionName ?? "");
      if (namedType) {
        if (this.currentSession && this.lastAcEvoNamedSessionType && namedType !== this.lastAcEvoNamedSessionType) {
          await this.finalizeCurrentSession();
        }
        this.lastAcEvoNamedSessionType = namedType;
      }
    }
    await this.engine.feed(packet, rawByteOffset, rawOrdinal);
  }
  async flushIncompleteLap(): Promise<void> {
    await this.engine.flushIncompleteLap();
    await this.lapPersistence;
  }
  async settlePendingLap(): Promise<void> {
    await this.engine.settlePendingLap();
    await this.lapPersistence;
  }
  async flushStaleLap(): Promise<void> {
    if (await this.engine.flushStaleLap()) {
      await this.lapPersistence;
      const sid = this.currentSession?.sessionId;
      console.log(`${this.loggerLabel} Finalized session ${sid}`);
      this.currentSession = null;
    }
  }
  async finalizeCurrentSession(): Promise<void> {
    if (!this.currentSession) return;
    const sid = this.currentSession.sessionId;
    await this.engine.finalize();
    await this.lapPersistence;
    console.log(`${this.loggerLabel} Finalized session ${sid}`);
    this.currentSession = null;
  }
  private async emitLap(capture: KunosLapCapture): Promise<void> {
    const { packets, lapNumber: lapNum, lapTime } = capture;
    const session = this.currentSession!;
    const traceGameId = session.gameId, traceSessionId = session.sessionId;
    const traceStartedAt = performance.now();
    this.traceLap(traceGameId, "lap-boundary-start", { sessionId: traceSessionId, lapNumber: lapNum, lapTimeMs: Math.round(lapTime * 1_000), frames: packets.length });
    const openRoute = packets[0] !== undefined && this.isOpenRoute(packets[0]);
    let isValid: boolean;
    let invalidReason: string | null = null;
    let classification: LapClassification | null = null;
    const pitReason = openRoute ? null : classifyPitCycleLap(packets);
    classification = classifyLapCategory(packets, pitReason, capture.trigger);
    if (capture.invalidReason) { isValid = false; invalidReason = capture.invalidReason; }
    else if (capture.silent) { isValid = false; invalidReason = "incomplete"; }
    else {
      const recordedValidity = session.gameId === "acc" ? resolveAccRecordedLapValidity(packets, capture.trigger !== undefined) : null;
      const quality = assessLapRecording(packets, lapTime, { closed: !openRoute && !pitReason });
      classification = classifyLapCategory(packets, pitReason, capture.trigger, quality.valid);
      isValid = recordedValidity !== false && quality.valid;
      invalidReason = recordedValidity === false ? "game reported invalid" : quality.valid ? null : quality.reason;
      if (isValid) {
        const reason = this.classifyCarReset(packets) ?? this.classifyTrackLimits(packets);
        if (reason) { isValid = false; invalidReason = reason; }
      }
    }
    this.traceLap(traceGameId, "lap-boundary-stage", { sessionId: traceSessionId, lapNumber: lapNum, stage: "quality", durationMs: performance.now() - traceStartedAt, valid: isValid, reason: invalidReason });
    const sectors = await computeLapSectors(session.trackId, packets, lapTime, { sectors: resolveTrackSectors(session.gameId, session.trackId), policy: this.policy });
    if (isValid && isPaceLap(classification) && (session.bestLapTime === 0 || lapTime < session.bestLapTime)) session.bestLapTime = lapTime;
    const wholeStartObserved = this.attributionLapStartObserved || packets[0]?.CurrentLap === 0;
    const attribution = captureLapDriverAttribution(packets, capture.trigger, wholeStartObserved && !capture.silent);
    if (capture.trigger) this.attributionLapStartObserved = true;
    if (!capture.silent) this.onLapComplete_?.({ lapNumber: lapNum, packets, lapDistStart: packets[0]?.DistanceTraveled ?? 0, lapTime, isValid, isPartial: isPartialLapReason(invalidReason), classification, sectors });
    const event = { sessionId: session.sessionId, lapNumber: lapNum, lapTime, isValid, classification, sectors, estimatedBestLapTime: session.bestLapTime };
    // Live frames wait for feed(), and a lap write can queue behind any other database writer.
    this.lapPersistence = this.persistLap(capture, traceGameId, event, invalidReason, attribution, this.lapPersistence)
      .catch((error) => console.error(`${this.loggerLabel} Failed to finish saving lap ${lapNum}:`, error));
    this.traceLap(traceGameId, "lap-boundary-end", { sessionId: traceSessionId, lapNumber: lapNum, totalMs: performance.now() - traceStartedAt });
  }
  /** Inserts at once so writes keep their order; follow-ups run after the previous lap's. */
  private async persistLap(
    capture: KunosLapCapture,
    gameId: TelemetryPacket["gameId"],
    event: Omit<LapSavedNotification, "lapId" | "type">,
    invalidReason: string | null,
    attribution: CapturedDriverAttribution | null,
    previous: Promise<void>,
  ): Promise<void> {
    const { packets, byteOffset, frameCount } = capture;
    const { sessionId, lapNumber, lapTime, isValid, classification, sectors } = event;
    let stageAt = performance.now();
    const traceStage = (stage: string, lapId: number) => {
      this.traceLap(gameId, "lap-boundary-stage", { sessionId, lapNumber, lapId, stage, durationMs: performance.now() - stageAt });
      stageAt = performance.now();
    };
    let lapId: number;
    try {
      lapId = await this.db.insertLap(sessionId, lapNumber, lapTime, isValid, byteOffset, frameCount, null, null, invalidReason, sectors, classification, undefined, undefined, attribution ?? undefined);
    } catch (error) {
      console.error(`${this.loggerLabel} Failed to save lap ${lapNumber}:`, error);
      return previous;
    }
    traceStage("insert", lapId);
    await previous;
    try {
      await persistLapMetrics(this.db, lapId, packets);
    } catch (error) {
      console.error(`${this.loggerLabel} Failed to persist lap metrics for ${lapId}:`, error);
    }
    if (!capture.silent && !capture.invalidReason) await this.onCompletedLapPersisted(lapId, packets);
    traceStage("metrics", lapId);
    try {
      await reconcileAutoExclusionsForLap(this.db, lapId);
    } catch (error) {
      console.error(`${this.loggerLabel} Failed to reconcile lap exclusions for ${lapId}:`, error);
    }
    traceStage("auto-exclusion", lapId);
    if (!capture.silent) this.onLapSaved?.({ type: "lap-saved", ...event, lapId });
    traceStage("callbacks", lapId);
  }
  protected async resolveSessionIdentity(_packet: TelemetryPacket): Promise<SessionIdentity | undefined> { return undefined; }
  protected async backfillSessionIdentifiers(packet: TelemetryPacket): Promise<void> {
    const session = this.currentSession;
    if (!session) return;
    const provisionalType = this.provisionalAcEvoSessionType;
    const sessionName = packet.acc?.acEvo?.sessionName;
    if (provisionalType !== undefined && sessionName) {
      const namedType = acEvoSessionTypeFromName(sessionName);
      if (namedType) {
        if (namedType !== provisionalType) {
          await this.db.correctProvisionalAcEvoSessionType?.(session.sessionId, provisionalType, namedType);
        }
        this.provisionalAcEvoSessionType = undefined;
      }
    }
    if (session.carId && session.trackId) return;
    const source = packet.acEvoIdentity;
    if (source) {
      const key = `${source.carName}\u0000${source.trackName}\u0000${source.trackConfiguration}\u0000${packet.carModelName ?? ""}`;
      if (key === this.lastBackfillIdentityKey) return;
      this.lastBackfillIdentityKey = key;
    }
    const identity = await this.resolveSessionIdentity(packet);
    if (!identity) return;
    await this.db.updateSessionCarTrack(session.sessionId, identity.carId, identity.trackId);
    Object.assign(session, identity);
  }
  protected isOpenRoute(_packet: TelemetryPacket): boolean { return false; }
  /** The game finished an open-route run on this packet without changing a lap counter. */
  protected isOpenRouteFinished(_packet: TelemetryPacket): boolean { return false; }
  /** Open-route laps here follow many routes through one road network, so they never form a track outline. */
  protected isRoadNetwork(_packet: TelemetryPacket): boolean { return false; }
  /** Game-specific records attached to a saved completed lap, valid or not; aborted and incomplete laps are excluded. */
  protected async onCompletedLapPersisted(_lapId: number, _packets: readonly TelemetryPacket[]): Promise<void> {}
  /** A teleport of the car inside the lap, which no driven lap time can stand for. */
  protected classifyCarReset(_packets: readonly TelemetryPacket[]): "car reset" | null { return null; }
  protected classifyTrackLimits(_packets: TelemetryPacket[]): "track limits" | null { return null; }
}
