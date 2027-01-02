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

interface LapAssessment {
  isValid: boolean;
  invalidReason: string | null;
  classification: LapClassification | null;
}

type AcEvoSourceIdentity = NonNullable<TelemetryPacket["acEvoIdentity"]>;

function acEvoNamedSessionType(packet: TelemetryPacket) {
  const named = acEvoSessionTypeFromName(packet.acc?.acEvo?.sessionName ?? "");
  return named && reportedSessionType(packet) === "race" ? "race" : named;
}

function reportedSessionType(packet: TelemetryPacket) {
  return packet.acc?.acEvo?.sessionType ?? packet.acc?.sessionType;
}

/** A name missing from either side proves nothing. */
function isDifferentAcEvoSource(previous: AcEvoSourceIdentity, identity: AcEvoSourceIdentity): boolean {
  if (previous.carName && identity.carName && previous.carName !== identity.carName) return true;
  if (!previous.trackName || !identity.trackName) return false;
  return previous.trackName !== identity.trackName || previous.trackConfiguration !== identity.trackConfiguration;
}

function isReportedInvalid(capture: KunosLapCapture, gameId: TelemetryPacket["gameId"]): boolean {
  return gameId === "acc" && resolveAccRecordedLapValidity(capture.packets, capture.trigger !== undefined) === false;
}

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
      createSession: packet => this.createSession(packet),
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
  get openLapNumber(): number | null { return this.engine.openLapNumber; }
  // fallow-ignore-next-line unused-class-member -- required by the LapOwnershipSource interface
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
    if (this.isOnAnotherAccTrack(packet)) await this.finalizeCurrentSession();
    const isAcEvo = packet.gameId === "ac-evo";
    const identity = isAcEvo ? packet.acEvoIdentity : undefined;
    if (identity) {
      if (this.changesAcEvoSource(identity)) await this.finalizeCurrentSession();
      this.lastAcEvoSourceIdentity = identity;
    }
    const namedType = isAcEvo ? acEvoNamedSessionType(packet) : undefined;
    if (namedType) {
      if (this.changesAcEvoSessionType(namedType)) await this.finalizeCurrentSession();
      this.lastAcEvoNamedSessionType = namedType;
    }
    await this.engine.feed(packet, rawByteOffset, rawOrdinal);
  }
  private isOnAnotherAccTrack(packet: TelemetryPacket): boolean {
    const sessionTrackId = this.currentSession?.trackId;
    return packet.gameId === "acc" && !!packet.trackId && !!sessionTrackId && packet.trackId !== sessionTrackId;
  }
  private changesAcEvoSource(identity: AcEvoSourceIdentity): boolean {
    const previous = this.lastAcEvoSourceIdentity;
    return !!previous && this.currentSession !== null && isDifferentAcEvoSource(previous, identity);
  }
  private changesAcEvoSessionType(namedType: string): boolean {
    return this.currentSession !== null && !!this.lastAcEvoNamedSessionType && namedType !== this.lastAcEvoNamedSessionType;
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
  private async createSession(packet: TelemetryPacket): Promise<void> {
    this.attributionLapStartObserved = false;
    const identity = await this.resolveSessionIdentity(packet);
    const carId = identity?.carId ?? packet.carId;
    const trackId = identity?.trackId ?? packet.trackId;
    const sessionType = reportedSessionType(packet);
    const sessionId = await this.db.insertSession(carId, trackId, packet.gameId, sessionType);
    this.provisionalAcEvoSessionType = packet.gameId === "ac-evo" && !acEvoNamedSessionType(packet)
      ? sessionType ?? null
      : undefined;
    this.currentSession = { sessionId, carId, trackId, carPI: packet.CarPerformanceIndex, gameId: packet.gameId, sessionUID: packet.sessionUID, bestLapTime: 0 };
  }
  private assessLap(capture: KunosLapCapture, gameId: TelemetryPacket["gameId"], openRoute: boolean): LapAssessment {
    const { packets, lapTime, trigger } = capture;
    const pitReason = openRoute ? null : classifyPitCycleLap(packets);
    const abortReason = capture.invalidReason || (capture.silent ? "incomplete" : null);
    if (abortReason) {
      return { isValid: false, invalidReason: abortReason, classification: classifyLapCategory(packets, pitReason, trigger) };
    }
    const quality = assessLapRecording(packets, lapTime, { closed: !openRoute && !pitReason });
    const classification = classifyLapCategory(packets, pitReason, trigger, quality.valid);
    if (isReportedInvalid(capture, gameId)) return { isValid: false, invalidReason: "game reported invalid", classification };
    if (!quality.valid) return { isValid: false, invalidReason: quality.reason, classification };
    const invalidReason = this.classifyCarReset(packets) ?? this.classifyTrackLimits(packets);
    return { isValid: invalidReason === null, invalidReason, classification };
  }
  private isOpenRouteLap([firstPacket]: readonly TelemetryPacket[]): boolean {
    return firstPacket !== undefined && this.isOpenRoute(firstPacket);
  }
  private async emitLap(capture: KunosLapCapture): Promise<void> {
    const { packets, lapNumber: lapNum, lapTime } = capture;
    const session = this.currentSession!;
    const traceGameId = session.gameId, traceSessionId = session.sessionId;
    const traceStartedAt = performance.now();
    this.traceLap(traceGameId, "lap-boundary-start", { sessionId: traceSessionId, lapNumber: lapNum, lapTimeMs: Math.round(lapTime * 1_000), frames: packets.length });
    const { isValid, invalidReason, classification } = this.assessLap(capture, traceGameId, this.isOpenRouteLap(packets));
    this.traceLap(traceGameId, "lap-boundary-stage", { sessionId: traceSessionId, lapNumber: lapNum, stage: "quality", durationMs: performance.now() - traceStartedAt, valid: isValid, reason: invalidReason });
    const sectors = await computeLapSectors(session.trackId, session.gameId, packets, lapTime, { sectors: resolveTrackSectors(session.gameId, session.trackId), policy: this.policy });
    const beatsSessionBest = session.bestLapTime === 0 || lapTime < session.bestLapTime;
    if (isValid && isPaceLap(classification) && beatsSessionBest) session.bestLapTime = lapTime;
    const wholeStartObserved = this.attributionLapStartObserved || packets[0]?.CurrentLap === 0;
    // `packets` skips the frames already past the line, so a frame there that names its driver closes the lap instead of the trigger.
    const attribution = capture.nextLapStart?.driverActor
      ? captureLapDriverAttribution(capture.trigger ? packets.slice(0, -1) : packets, capture.nextLapStart, wholeStartObserved && !capture.silent)
      : captureLapDriverAttribution(packets, capture.trigger, wholeStartObserved && !capture.silent);
    if (capture.trigger) this.attributionLapStartObserved = true;
    if (!capture.silent) this.onLapComplete_?.({ lapNumber: lapNum, packets, lapDistStart: packets[0]?.DistanceTraveled ?? 0, lapTime, isValid, invalidReason, isPartial: isPartialLapReason(invalidReason), classification, sectors });
    const event = { sessionId: session.sessionId, lapNumber: lapNum, lapTime, isValid, invalidReason, classification, sectors, estimatedBestLapTime: session.bestLapTime };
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
      lapId = await this.db.insertLap(sessionId, lapNumber, lapTime, isValid, byteOffset, frameCount, null, null, invalidReason, sectors, classification, undefined, undefined, undefined, attribution ?? undefined);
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
    if (provisionalType !== undefined) {
      const namedType = acEvoNamedSessionType(packet);
      if (namedType && namedType !== provisionalType) {
        await this.db.correctProvisionalAcEvoSessionType?.(session.sessionId, provisionalType, namedType);
      }
      if (namedType) this.provisionalAcEvoSessionType = undefined;
    }
    if (!session.carId || !session.trackId) await this.backfillCarTrack(session, packet);
  }
  private async backfillCarTrack(session: SessionState, packet: TelemetryPacket): Promise<void> {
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
