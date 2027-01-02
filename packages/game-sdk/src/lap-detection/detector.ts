import { classifyLapCategory } from "@raceiq/analysis-core/racing/laps/classification";
/**
 * Shared ordinal-based lap detection state machine.
 *
 * Forza Motorsport and F1 2025 use this detector directly; iRacing wraps it
 * with protocol-specific timing reconciliation. Session and lap boundaries
 * are inferred from normalized packet fields:
 *   - Session boundary: game/session identity or telemetry continuity changes
 *   - Lap boundary:     LapNumber field increments
 *   - Rewind:           TimestampMS decreases (marks lap invalid)
 *
 * Each completed lap's full packet buffer is persisted to SQLite.
 * Fuel and tire wear deltas are tracked per-lap for strategy overlays.
 */
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ILapDetector, LapDetectorOptions, LapOwnershipSource, LapOwnershipTransition, DetectorOwnershipState } from "./types";
import { DEFAULT_LAP_DETECTOR_POLICY, assessLapRecording, isPartialLapReason, mergePitCycleReason, type LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import type { PitCycleReason } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { persistLapMetrics } from "../lap-analysis/lap-fuel-tyre";
import { reconcileAutoExclusionsForLap } from "../experiments/auto-exclude";
import { computeLapSectors as computeLapSectorsHelper, computeNativeSectorTimeline } from "@raceiq/telemetry-core/processor/sectors";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { resolveTrackSectors } from "../tracks/sectors";
import type { TraceLogger } from "../runtime/trace-logger";
import {
  OrdinalDetectorEngine,
  type OrdinalEngineState,
  type OrdinalTireWearData,
} from "@raceiq/telemetry-core/processor/ordinal-engine";
import { captureLapDriverAttribution } from "./native-attribution";
import type { InsertLapParams } from "../telemetry/pipeline-ports";

function sourceEventIdOf(packet: TelemetryPacket): string | null {
  const id = packet.f1?.weekendLinkIdentifier ?? packet.iracing?.subSessionId;
  return id ? String(id) : null;
}

export interface SessionState {
  sessionId: number;
  carId: string;
  trackId: string;
  carPI: number;
  gameId: GameId;
  sessionUID?: string; // F1 session UID for reliable session boundary detection
  sourceEventId?: string | null;
  bestLapTime: number; // best valid lap time in current session (0 = none yet)
}

export interface LapFuelData {
  lap: number;
  fuelStart: number;
  fuelEnd: number;
  fuelUsed: number;
}

export type LapTireWearData = OrdinalTireWearData;

export interface LapSavedEvent {
  sessionId: number;
  lapId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  invalidReason: string | null;
  classification: LapClassification | null;
  sectors: number[] | null;
  estimatedBestLapTime: number; // best lap time in session (0 if none yet)
}
export interface LapSavedNotification extends LapSavedEvent {
  type: "lap-saved";
}

/** Bump this whenever lap detection logic changes — triggers UI prompt to reprocess old sessions. */
export const LAP_DETECTOR_ID = "lapdetector_v7";

export interface LapCompleteEvent {
  /** Authoritative detector lap identity; native packet counters can differ. */
  lapNumber: number;
  packets: TelemetryPacket[];
  lapDistStart: number;
  lapTime: number;
  isValid: boolean;
  invalidReason: string | null;
  /** The recording covers only part of the lap. */
  isPartial?: boolean;
  classification: LapClassification | null;
  sectors: number[] | null;
}

export class LapDetector implements ILapDetector, LapOwnershipSource {
  private readonly logger: TraceLogger | undefined;
  readonly detectorId = LAP_DETECTOR_ID;
  private readonly db: LapDetectorOptions["db"];
  private readonly bypassPacketRateFilter: boolean;
  private readonly lapPolicy: LapDetectorPolicy;
  private readonly engine: OrdinalDetectorEngine;
  private currentSession: SessionState | null = null;
  onSessionStart?: (session: SessionState) => void | Promise<void>;
  onLapComplete_?: (event: LapCompleteEvent) => void;
  onLapSaved?: (event: LapSavedEvent) => void;
  private _loggedFeedOnce = false;
  private pendingIncompleteLapId: number | null = null;
  private pendingIncompleteLapWrite: Promise<void> | null = null;
  private attributionLapStartObserved = false;
  private lapPersistence: Promise<void> = Promise.resolve();

  private persistDetectedLap(...args: InsertLapParams): Promise<number> {
    const retainedLapId = this.pendingIncompleteLapId;
    if (retainedLapId === null) return this.db.insertLap(...args);
    this.pendingIncompleteLapId = null;
    return this.db.completeProvisionalLap(retainedLapId, ...args);
  }

  private get state(): OrdinalEngineState { return this.engine.state; }
  private get currentLapNumber() { return this.state.lapNumber; }
  private set currentLapNumber(v: number) { this.state.lapNumber = v; }
  private get lapBuffer() { return this.state.lapBuffer; }
  private set lapBuffer(v: TelemetryPacket[]) { this.state.lapBuffer = v; }
  private get lapIsValid() { return this.state.lapIsValid; }
  private set lapIsValid(v: boolean) { this.state.lapIsValid = v; }
  private get invalidReason() { return this.state.invalidReason; }
  private set invalidReason(v: string | null) { this.state.invalidReason = v; }
  private get lastLastLap() { return this.state.lastLastLap; }
  private set lastLastLap(v: number) { this.state.lastLastLap = v; }
  private get completedLapCount() { return this.state.completedLapCount; }
  private set completedLapCount(v: number) { this.state.completedLapCount = v; }
  private get lastTimestampMS() { return this.state.lastTimestampMS; }
  private set lastTimestampMS(v: number) { this.state.lastTimestampMS = v; }
  private get lastPacketTime() { return this.state.lastPacketTime; }
  private set lastPacketTime(v: number) { this.state.lastPacketTime = v; }
  private get recentPacketCount() { return this.state.recentPacketCount; }
  private set recentPacketCount(v: number) { this.state.recentPacketCount = v; }
  private get lastRateCheck() { return this.state.lastRateCheck; }
  private set lastRateCheck(v: number) { this.state.lastRateCheck = v; }
  private get packetRate() { return this.state.packetRate; }
  private set packetRate(v: number) { this.state.packetRate = v; }
  private get _distanceAtLapStart() { return this.state.distanceAtLapStart; }
  private set _distanceAtLapStart(v: number) { this.state.distanceAtLapStart = v; }
  private get fuelAtLapStart() { return this.state.fuelAtLapStart; }
  private set fuelAtLapStart(v: number) { this.state.fuelAtLapStart = v; }
  private get _fuelHistory() { return this.state.fuelHistory as LapFuelData[]; }
  private get tireWearAtLapStart() { return this.state.tireWearAtLapStart; }
  private set tireWearAtLapStart(v: {fl:number;fr:number;rl:number;rr:number}) { this.state.tireWearAtLapStart = v; }
  private get _tireWearHistory() { return this.state.tireWearHistory; }
  private get _lapByteOffset() { return this.state.lapByteOffset; }
  private set _lapByteOffset(v: number | null) { this.state.lapByteOffset = v; }
  private get _lapFrameCount() { return this.state.lapFrameCount; }
  private set _lapFrameCount(v: number) { this.state.lapFrameCount = v; }
  private get currentPitCycleReason() { return this.state.currentPitCycleReason as PitCycleReason | null; }
  private get nextPitCycleReason() { return this.state.nextPitCycleReason as PitCycleReason | null; }
  private get raceOffObserved() { return this.state.raceOffObserved; }

  private traceCapture(game: string, event: string, fields: Record<string, unknown>): void {
    this.logger?.trace({ component: "capture", event, game, ...fields }, "Lap capture trace");
  }

  constructor(opts: LapDetectorOptions) {
    this.db = opts.db;
    this.logger = opts.logger;
    this.bypassPacketRateFilter = opts.bypassPacketRateFilter ?? false;
    this.lapPolicy = opts.policy ?? DEFAULT_LAP_DETECTOR_POLICY;
    this.onSessionStart = opts.callbacks?.onSessionStart;
    this.onLapComplete_ = opts.callbacks?.onLapComplete;
    this.onLapSaved = opts.callbacks?.onLapSaved;
    this.engine = new OrdinalDetectorEngine({
      now: () => Date.now(),
      log: (message) => console.log(message),
      createSession: async (packet) => {
        const created = await this.startNewSession(packet);
        if (!created) return null;
        return {
          carId: created.carId,
          trackId: created.trackId,
          gameId: created.gameId,
          sessionUID: created.sessionUID,
        };
      },
      onSessionStarted: async () => { if (this.currentSession) await this.onSessionStart?.(this.currentSession); },
      onProvisionalLapResume: async () => {
        if (this.pendingIncompleteLapWrite) await this.pendingIncompleteLapWrite;
        if (this.pendingIncompleteLapId !== null) return "retain";
      },
      finalizeLap: (packet) => this.onLapComplete(packet),
      finalizeIncompleteLap: (_state, lapTime) => this.finalizeLapIfNeeded(lapTime),
      finalizeStaleLap: async (lapTime, isComplete, silenceMs, state) => {
        const session = this.currentSession;
        if (!session) return;
        const tuneAssignment = await this.db.getTuneAssignment(session.gameId, session.carId, session.trackId);
        const lapNum = state.lapNumber;
        const packetCount = state.lapBuffer.length;
        const lapPackets = state.lapBuffer;
        const attribution = captureLapDriverAttribution(lapPackets, undefined, isComplete && (this.attributionLapStartObserved || lapPackets[0]?.CurrentLap === 0));
        const classification = classifyLapCategory(lapPackets, this.pitReasonForIncompleteLap(lapPackets), undefined, isComplete && state.lapIsValid);
        await this.persistDetectedLap(
          session.sessionId,
          lapNum,
          lapTime,
          isComplete && state.lapIsValid,
          state.lapByteOffset,
          state.lapFrameCount,
          null,
          tuneAssignment?.tuneId ?? null,
          isComplete ? state.invalidReason : "incomplete",
          null,
          classification,
          undefined,
          undefined,
          undefined,
          attribution ?? undefined,
        ).then(async (lapId) => {
          await this.persistLapFollowups(lapId, lapPackets);
          console.log(
            `[Lap] Flushed stale lap ${lapNum} | Time: ${formatLapTime(lapTime)} | ${isComplete ? "Complete" : "Incomplete"} | Packets: ${packetCount} | DB ID: ${lapId} (${(silenceMs / 1000).toFixed(0)}s silence)`
          );
        }).catch((err) => {
          console.error("[Lap] Failed to flush stale lap:", err);
        });
      },
      finalizeSession: async () => {
        await this.lapPersistence;
        this.currentSession = null;
      },
    }, { bypassPacketRateFilter: this.bypassPacketRateFilter, policy: this.lapPolicy });
  }
  clampCurrentLapOwnership(endOrdinal: number): void { this.engine.clampCurrentLapOwnership(endOrdinal); }

  get session(): SessionState | null { return this.currentSession; }
  get fuelHistory(): LapFuelData[] { return this._fuelHistory; }
  get tireWearHistory(): LapTireWearData[] { return this._tireWearHistory; }
  shouldCheckpointBeforeWrite(packet: TelemetryPacket): boolean { return this.engine.shouldCheckpoint(packet); }
  getOwnershipState(): DetectorOwnershipState { return this.engine.getOwnershipState(); }
  subscribeOwnership(listener: (transition: LapOwnershipTransition) => void): () => void { return this.engine.subscribeOwnership(listener); }
  observeSourceRecord(offset: number, endOffset: number, ordinal: number): void { this.engine.observeSourceRecord(offset, endOffset, ordinal); }
  setCurrentLapByteOffset(offset: number, rawOrdinal?: number): void { this.engine.setCurrentLapByteOffset(offset, rawOrdinal); }
  drainOwnershipTransitions(): LapOwnershipTransition[] { return this.engine.drainOwnershipTransitions(); }
  async snapshotIncompleteLap(): Promise<void> {
    if (this.engine.hasCompletedCurrentLap()) return;
    this.engine.markProvisionalSnapshot();
    if (this.pendingIncompleteLapId !== null) return;
    if (this.pendingIncompleteLapWrite) return this.pendingIncompleteLapWrite;
    if (!this.currentSession || this.currentLapNumber < 0 || !this.lapBuffer.length) return;
    const session = this.currentSession, lapNumber = this.currentLapNumber;
    const lapTime = this.engine.incompleteLapTime(this.lapBuffer);
    if (lapTime === null) return;
    const attribution = captureLapDriverAttribution(this.lapBuffer, undefined, false);
    this.pendingIncompleteLapWrite = (async () => {
      const tune = await this.db.getTuneAssignment(session.gameId, session.carId, session.trackId);
      const classification = classifyLapCategory(this.lapBuffer, this.pitReasonForIncompleteLap(this.lapBuffer), undefined, false);
      this.pendingIncompleteLapId = await this.db.insertLap(session.sessionId, lapNumber, lapTime, false, this._lapByteOffset, this._lapFrameCount, null, tune?.tuneId ?? null, this.currentPitCycleReason ?? "incomplete", null, classification, undefined, undefined, undefined, attribution ?? undefined);
      console.log(`[Lap] Saved provisional incomplete lap ${lapNumber}`);
    })();
    try { await this.pendingIncompleteLapWrite; } finally { this.pendingIncompleteLapWrite = null; }
  }
  async finalizeCurrentSession(): Promise<void> {
    if (!this.currentSession) return this.lapPersistence;
    const sessionId = this.currentSession.sessionId;
    await this.pendingIncompleteLapWrite;
    await this.flushIncompleteLap();
    console.log(`[Lap Detector] Finalizing session ${sessionId} due to game disconnect`);
    await this.engine.finalizeCurrentSession();
  }
  async flushIncompleteLap(): Promise<void> {
    await this.pendingIncompleteLapWrite;
    await this.engine.flushIncompleteLap();
    this.pendingIncompleteLapId = null;
    await this.lapPersistence;
  }
  async feed(packet: TelemetryPacket, rawByteOffset?: number, rawOrdinal?: number): Promise<void> {
    if (!this._loggedFeedOnce) {
      console.log("[Lap Detector] Started receiving packets from pipeline");
      this._loggedFeedOnce = true;
    }
    await this.engine.feed(packet, rawByteOffset, rawOrdinal);
    await this.fillSourceEventId(packet);
  }

  // Some games report the event ID only after the session row already exists.
  private async fillSourceEventId(packet: TelemetryPacket): Promise<void> {
    const session = this.currentSession;
    if (!session || session.sourceEventId || session.gameId !== packet.gameId || session.sessionUID !== packet.sessionUID) return;
    const sourceEventId = sourceEventIdOf(packet);
    if (!sourceEventId) return;
    session.sourceEventId = sourceEventId;
    try {
      await this.db.fillSessionSourceEventId?.(session.sessionId, sourceEventId);
    } catch (err) {
      console.error(`[LapDetector] Failed to store event ID:`, (err as Error).message);
    }
  }



  private async startNewSession(packet: TelemetryPacket): Promise<SessionState | null> {
    await this.lapPersistence;
    this.attributionLapStartObserved = false;
    const gameId = packet.gameId;
    const iracingType = packet.iracing?.sessionType === "unknown" ? undefined : packet.iracing?.sessionType;
    const sessionType = packet.raceroom?.sessionType ?? packet.f1?.sessionType ?? packet.lmu?.sessionType ?? packet.ams2?.sessionType ?? iracingType;
    const sourceEventId = sourceEventIdOf(packet);
    const carId = packet.carId;
    const trackId = packet.trackId;
    let sessionId: number;
    try {
      sessionId = await this.db.insertSession(carId, trackId, gameId, sessionType, undefined, undefined, sourceEventId);
    } catch (err) {
      console.error(`[LapDetector] Failed to insert session:`, (err as Error).message);
      return null;
    }
    this.currentSession = {
      sessionId,
      carId,
      trackId,
      carPI: packet.CarPerformanceIndex,
      gameId,
      sessionUID: packet.sessionUID,
      sourceEventId,
      bestLapTime: 0,
    };
    console.log(
      `[Session] New session #${sessionId} | Car: ${carId} | Class: ${packet.CarClass} | PI: ${packet.CarPerformanceIndex}${sessionType ? ` | Type: ${sessionType}` : ""}`
    );
    return this.currentSession;
  }

  private assessCompletedLap(lapTime: number, newLapFirstPacket: TelemetryPacket) {
    // Native pit evidence tags completed lap windows independently of quality.
    const pitReason = mergePitCycleReason(
      this.currentPitCycleReason,
      this.lapPolicy.classifyPitCycle(this.lapBuffer, this.completedLapCount),
    );
    const timingSource = this.lapPolicy.timingSource?.(this.lapBuffer, newLapFirstPacket) ?? null;
    const policyReason = this.lapPolicy.invalidReason?.(this.lapBuffer, this.completedLapCount, newLapFirstPacket) ?? null;
    const detectedCategory = timingSource === "derived-boundary" ? "pace" : classifyLapCategory(this.lapBuffer, pitReason, undefined, true);
    const quality = assessLapRecording(this.lapBuffer, lapTime, { closed: !pitReason && detectedCategory !== "grid_start" });
    const invalidReason =
      this.invalidReason ??
      policyReason ??
      (!quality.valid ? quality.reason : null);
    const classification = policyReason === "incomplete" || (timingSource !== "derived-boundary" && detectedCategory === "pace" && !quality.valid) ? null : detectedCategory;
    const valid = this.lapIsValid && policyReason === null && quality.valid;
    const isPartial = isPartialLapReason(policyReason) || isPartialLapReason(quality.reason);
    return { timingSource, invalidReason, classification, valid, isPartial };
  }

  private async onLapComplete(newLapFirstPacket: TelemetryPacket): Promise<boolean> {

    if (!this.currentSession || this.lapBuffer.length === 0) return false;
    const attributionStartObserved = this.attributionLapStartObserved || this.lapBuffer[0]?.CurrentLap === 0;
    this.attributionLapStartObserved = true;
    const traceStartedAt = performance.now();




    const lapTime = this.lapPolicy.resolveLapTime(
      this.lapBuffer,
      newLapFirstPacket,
    );
    this.traceCapture(this.currentSession.gameId, "lap-boundary-start", {
      sessionId: this.currentSession.sessionId,
      lapNumber: this.currentLapNumber,
      lapTimeMs: Math.round(lapTime * 1000),
      frames: this.lapBuffer.length,
    });
    let traceStageAt = performance.now();


    // Running-start trim: strip pre-start-line packets
    this.engine.trimRunningStartPackets();

    // Skip saving if lap time is too short (first lap, warmup, ghost fragments)
    if (lapTime < 10) {
      console.log(
        `[Lap] Skipping lap ${this.currentLapNumber} with time ${lapTime.toFixed(3)}s (< 10s)`
      );
      this.traceCapture(this.currentSession.gameId, "lap-boundary-end", {
        sessionId: this.currentSession.sessionId,
        lapNumber: this.currentLapNumber,
        status: "skipped",
        totalMs: performance.now() - traceStartedAt,
      });

      return false;
    }

    {
      const tuneAssignment = await this.db.getTuneAssignment(
        this.currentSession.gameId,
        this.currentSession.carId,
        this.currentSession.trackId
      );
      const tuneId = tuneAssignment?.tuneId ?? null;
      this.traceCapture(this.currentSession.gameId, "lap-boundary-stage", {
        sessionId: this.currentSession.sessionId,
        lapNumber: this.currentLapNumber,
        stage: "tune-assignment",
        durationMs: performance.now() - traceStageAt,
      });
      traceStageAt = performance.now();
      const lapNum = this.currentLapNumber;
      const packetCount = this.lapBuffer.length;

      const { timingSource, invalidReason, classification, valid, isPartial } = this.assessCompletedLap(lapTime, newLapFirstPacket);
      this.traceCapture(this.currentSession.gameId, "lap-boundary-stage", {
        sessionId: this.currentSession.sessionId,
        lapNumber: this.currentLapNumber,
        stage: "quality",
        durationMs: performance.now() - traceStageAt,
        valid,
        reason: invalidReason,
      });
      traceStageAt = performance.now();

      const sectors = timingSource === "derived-boundary" ? null : await this.computeLapSectors(this.lapBuffer, lapTime, newLapFirstPacket);
      const nativeSectors = timingSource === "derived-boundary" ? null : this.computeNativeLapSectors(this.lapBuffer, lapTime);
      this.traceCapture(this.currentSession.gameId, "lap-boundary-stage", {
        sessionId: this.currentSession.sessionId,
        lapNumber: this.currentLapNumber,
        stage: "sectors",
        durationMs: performance.now() - traceStageAt,
      });
      traceStageAt = performance.now();

      // Update session best lap time
      if (valid && isPaceLap(classification) && (this.currentSession!.bestLapTime === 0 || lapTime < this.currentSession!.bestLapTime)) {
        this.currentSession!.bestLapTime = lapTime;
      }

      this.onLapComplete_?.({
        lapNumber: lapNum,
        packets: this.lapBuffer,
        lapDistStart: this.lapBuffer[0].DistanceTraveled,
        lapTime,
        isValid: valid,
        invalidReason,
        isPartial,
        classification,
        sectors,
      });
      this.traceCapture(this.currentSession.gameId, "lap-boundary-stage", {
        sessionId: this.currentSession.sessionId,
        lapNumber: this.currentLapNumber,
        stage: "completion-callback",
        durationMs: performance.now() - traceStageAt,
        ran: valid,
      });
      traceStageAt = performance.now();

      const savedSessionId = this.currentSession.sessionId;
      const savedBestLapTime = this.currentSession.bestLapTime;
      const lapPackets = this.lapBuffer;
      const insertStartedAt = performance.now();
      const attribution = captureLapDriverAttribution(lapPackets, newLapFirstPacket, attributionStartObserved || lapPackets[0]?.CurrentLap === 0);
      const previousPersistence = this.lapPersistence;
      this.lapPersistence = this.persistDetectedLap(
        savedSessionId,
        lapNum,
        lapTime,
        valid,
        this._lapByteOffset,
        this._lapFrameCount,
        null,
        tuneId,
        invalidReason,
        sectors,
        classification,
        undefined,
        nativeSectors,
        timingSource,
        attribution ?? undefined,
      ).then(async (lapId) => {
        this.traceCapture(lapPackets[0]?.gameId ?? "unknown", "lap-insert", {
          lapId,
          lapNumber: lapNum,
          durationMs: performance.now() - insertStartedAt,
        });
        await previousPersistence;
        // Precompute fuel/tyre metrics now (frames in memory) so /lap-metrics
        // never decodes on first open.
        await this.persistLapFollowups(lapId, lapPackets);
        console.log(
          `[Lap] Saved lap ${lapNum} | Time: ${formatLapTime(lapTime)} | Valid: ${valid}${invalidReason ? ` (${invalidReason})` : ""} | Packets: ${packetCount} | DB ID: ${lapId}`
        );
        this.onLapSaved?.({
          sessionId: savedSessionId,
          lapId,
          lapNumber: lapNum,
          lapTime,
          isValid: valid,
          invalidReason,
          classification,
          sectors,
          estimatedBestLapTime: savedBestLapTime,
        });
      }).catch((err) => {
        console.error(`[Lap] Failed to save lap ${lapNum}:`, err);
        return previousPersistence;
      });

    }

    this.traceCapture(this.currentSession.gameId, "lap-boundary-end", {
      sessionId: this.currentSession.sessionId,
      lapNumber: this.currentLapNumber,
      status: "saved",
      totalMs: performance.now() - traceStartedAt,
    });

    return true;
  }

  private pitReasonForIncompleteLap(packets: readonly TelemetryPacket[]): PitCycleReason | null {
    const classify = this.lapPolicy.classifyIncompletePitCycle;
    return classify ? mergePitCycleReason(this.currentPitCycleReason, classify(packets)) : this.currentPitCycleReason;
  }

  /** Persist an incomplete lap selected by the ordinal engine's finalization policy. */
  private async finalizeLapIfNeeded(lapTime: number): Promise<void> {
    if (!this.currentSession || !this.lapBuffer.length || this.currentLapNumber < 0) return;
    const tuneAssignment = await this.db.getTuneAssignment(
      this.currentSession.gameId,
      this.currentSession.carId,
      this.currentSession.trackId
    );
    const lapPackets = this.lapBuffer;
    const classification = classifyLapCategory(lapPackets, this.pitReasonForIncompleteLap(lapPackets), undefined, false);
    await this.persistDetectedLap(
      this.currentSession.sessionId,
      this.currentLapNumber,
      lapTime,
      false,
      this._lapByteOffset,
      this._lapFrameCount,
      null,
      tuneAssignment?.tuneId ?? null,
      this.currentPitCycleReason ?? "incomplete",
      null,
      classification,
      undefined,
      undefined,
      undefined,
      captureLapDriverAttribution(lapPackets, undefined, false) ?? undefined,
    ).then(async (lapId) => {
      await this.persistLapFollowups(lapId, lapPackets);
      console.log(`[Lap] Saved incomplete lap (session ended)`);
    }).catch((err) => {
      console.error("[Lap] Failed to save incomplete lap:", err);
    });
  }

  /**
   * Flush a stale in-progress lap when packets stop arriving (e.g. race ended).
   * FM silence and race-off packets also occur during pit service, so only its
   * provisional snapshot or process exit owns finalization.
   */
  async flushStaleLap(): Promise<void> {
    const session = this.currentSession;
    await this.engine.flushStaleLap();
    if (session && !this.currentSession) await this.lapPersistence;
  }


  /** Compute s1/s2/s3 sector times from a lap's telemetry buffer. */
  private async computeLapSectors(
    packets: TelemetryPacket[],
    lapTime: number,
    nextLapPacket?: TelemetryPacket
  ): Promise<number[] | null> {
    if (!this.currentSession) return null;
    const { trackId, gameId } = this.currentSession;
    return computeLapSectorsHelper(trackId, gameId, packets, lapTime, { sectors: resolveTrackSectors(gameId, trackId), policy: this.lapPolicy, nextLapPacket });
  }

  /** Game-defined splits for games whose lap sectors are RaceIQ geometry instead. */
  private computeNativeLapSectors(packets: TelemetryPacket[], lapTime: number): number[] | null {
    const game = this.currentSession ? tryGetGame(this.currentSession.gameId) : undefined;
    if (!game?.getNativeSectorLayout || game.nativeSectors) return null;
    return computeNativeSectorTimeline(packets, lapTime, game.getNativeSectorLayout)?.times ?? null;
  }

  private async persistLapFollowups(
    lapId: number,
    lapPackets: TelemetryPacket[],
  ): Promise<void> {
    const traceGameId = lapPackets[0]?.gameId ?? "unknown";
    const traceStartedAt = performance.now();
    let traceStageAt = traceStartedAt;
    this.traceCapture(traceGameId, "lap-followups-start", {
      lapId,
      frames: lapPackets.length,
    });
    const setup = lapPackets.find((packet) => packet.f1?.setup)?.f1?.setup;
    if (setup) {
      try {
        await this.db.updateLapCarSetup(lapId, setup);
      } catch (error) {
        console.error("[Lap] updateLapCarSetup failed:", error);
      }
    }
    this.traceCapture(traceGameId, "lap-followups-stage", {
      lapId,
      stage: "setup",
      durationMs: performance.now() - traceStageAt,
    });
    traceStageAt = performance.now();
    try {
      await persistLapMetrics(this.db, lapId, lapPackets);
    } catch (error) {
      console.error("[Lap] persistLapMetrics failed:", error);
    }
    this.traceCapture(traceGameId, "lap-followups-stage", {
      lapId,
      stage: "metrics",
      durationMs: performance.now() - traceStageAt,
    });
    traceStageAt = performance.now();
    try {
      await reconcileAutoExclusionsForLap(this.db, lapId);
    } catch (error) {
      console.error("[Lap] reconcileAutoExclusionsForLap failed:", error);
    }
    this.traceCapture(traceGameId, "lap-followups-stage", {
      lapId,
      stage: "auto-exclusion",
      durationMs: performance.now() - traceStageAt,
    });
    this.traceCapture(traceGameId, "lap-followups-end", {
      lapId,
      totalMs: performance.now() - traceStartedAt,
    });
  }



  getDebugState(): Record<string, unknown> {
    return {
      currentSession: this.currentSession,
      currentLapNumber: this.currentLapNumber,
      lapBufferLength: this.lapBuffer?.length ?? 0,
      lapIsValid: this.lapIsValid,
      invalidReason: this.invalidReason,
      lastLastLap: this.lastLastLap,
      lastTimestampMS: this.lastTimestampMS,
      lastPacketTime: this.lastPacketTime,
      recentPacketCount: this.recentPacketCount,
      lastRateCheck: this.lastRateCheck,
      packetRate: this.packetRate,
      distanceAtLapStart: this._distanceAtLapStart,
      fuelAtLapStart: this.fuelAtLapStart,
      fuelHistoryLength: this._fuelHistory?.length ?? 0,
      tireWearAtLapStart: this.tireWearAtLapStart,
      currentPitCycleReason: this.currentPitCycleReason,
      nextPitCycleReason: this.nextPitCycleReason,
      raceOffObserved: this.raceOffObserved,
      tireWearHistoryLength: this._tireWearHistory?.length ?? 0,
    };
  }
}


function formatLapTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toFixed(3).padStart(6, "0")}`;
}

