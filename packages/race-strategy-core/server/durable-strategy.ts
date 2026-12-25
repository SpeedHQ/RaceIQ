import type { DurableStrategyPort } from "@raceiq/backend-core/telemetry/race-strategy-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import { applyRaceFinish, EMPTY_RACE_FINISH } from "@raceiq/shared/racing/live/race-finish";
import type { FourWheels, HistoricalBaseline, LiveStrategy, MetricRate, PitEstimateRecord, SourceOrder, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { LapCompleteEvent, LapSavedEvent, SessionState } from "@raceiq/game-sdk/lap-detection/types";
import { client } from "@raceiq/db";
import { admitStrategyObservation, closeStrategyStint, persistStrategyLapMetrics, savePitEstimate, saveStrategyStint, StaleStrategyIdentityError } from "./strategy-queries";
import { getStrategyBaseline } from "./strategy-baseline-queries";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { aggregateLapMetrics, STRATEGY_ALGORITHM_VERSION } from "./lap-metrics";
import { buildLapConditions, sampleLapConditions, saveLapConditions } from "./lap-conditions-queries";
import { invalidatePaceEvidence } from "./pace-evidence";
import { clearSessionForecast, rememberSessionForecast } from "./weather-forecast";
import { StintMetricAccumulator } from "./stint-accumulator";
import { strategyContext, strategyBoundaryReason, strategyBoundarySplits, strategyContinuousWear, strategyPitState, StrategyBoundary, StrategyBoundaryTracker } from "./strategy-context";
import { getPacketTireCompound, getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { getTireThresholdOverrides } from "@raceiq/runtime-config/settings";
import { subscribeStrategyHistory } from "./history-events";
import { supportsRaceRefueling } from "../contracts/race-rules";
import { subscribeRacePlans } from "./race-plan-events";
import { getActivePlanFuelReserve, type ActivePlanFuelReserve } from "./active-plan-reserve";
import { lapDamage } from "./damage-cost";
import { processLiveLap, setActiveStrategySession, switchSessionPlanOnActiveChange } from "./race-plan-execution";
import type { PitServiceEvidence } from "./strategy-context";

interface StintState {
  accumulator: StintMetricAccumulator; baseline: HistoricalBaseline | null; live: LiveStrategy;
  generation: number; expectedHistoryRevision: number; refreshing: boolean;
  sourceEpoch: string; lastPacket: TelemetryPacket; lastObservedAt: number; cancelled: boolean;
  preEntryPacket?: TelemetryPacket;
  fuelUnit: StintSummary["fuelUnit"]; fuelReserve: ActivePlanFuelReserve | null;
}
interface PendingLap { state: StintState; resolve: (event: LapSavedEvent) => void; reject: (error: Error) => void }
interface WriteJob { state: StintState; run: () => Promise<void>; attempts: number }
interface Admission { sessionId: number; sourceEpoch: string; sourceKey: string; order?: SourceOrder; running: boolean; cancelled: boolean; waiters: Array<{ resolve: (order: SourceOrder) => void; reject: (error: Error) => void }> }
const sourceCoordinate = Symbol("strategy-source-coordinate");
let nextSourceCoordinate = 0;
class TerminalLapSaveError extends Error {}
class AbandonedLapError extends Error {}
const MAX_JOB_ATTEMPTS = 3;
const wheels = ["TireWearFL", "TireWearFR", "TireWearRL", "TireWearRR"] as const;

/** Ordered small evidence writes; no database work or raw-history decoding at frame rate. */
 
export class DurableStrategyTracker implements DurableStrategyPort {
  private active: StintState | null = null;
  private admissions = new Map<string, Admission>();
  private admissionQueue: Admission[] = [];
  private session: SessionState | null = null;
  private previous: TelemetryPacket | null = null;
  private driverKey = "local-player";
  private ordinal = 0;
  private identityPending = false;
  private epoch = 0;
  private captureEpoch = "";
  private readonly boundaryTracker = new StrategyBoundaryTracker();
  private crossedLaps = new Set<number>();
  private pending = new Map<string, PendingLap[]>();
  private processedLaps = new Set<number>();
  private pitVisits = new Map<number, PitServiceEvidence[]>();
  private jobs: WriteJob[] = [];
  private draining: Promise<void> | null = null;
  private drainRequested = false;
  private persistenceError = false;
  private lastLimiter: LivePitData["limitedBy"] = null;
  private tireReset = false;
  private readonly unsubscribe: () => void;
  private readonly unsubscribePlans: () => void;
  private readonly notify: (message: Record<string, unknown>) => void;
  constructor(notify: (message: Record<string, unknown>) => void) {
    this.notify = notify;
    this.unsubscribe = subscribeStrategyHistory((event) => {
      const state = this.active;
      if (!state || state.live.driverKey !== event.driverKey || this.session?.gameId !== event.gameId) return;
      if (event.historyRevision <= state.expectedHistoryRevision) return;
      state.expectedHistoryRevision = event.historyRevision;
      state.baseline = null;
      this.updateLive(state, true);
      void this.refreshBaseline(state);
    });
    this.unsubscribePlans = subscribeRacePlans((gameId) => {
      const state = this.active;
      if (state && this.session?.gameId === gameId) {
        void this.loadReserve(state);
        void this.capturePlan(state);
      }
    });
  }
  async start(session: SessionState, packet: TelemetryPacket, captureEpoch: string): Promise<void> {
    if (this.session?.sessionId === session.sessionId && this.active) return;
    await this.finish();
    for (const [key, admission] of this.admissions) {
      if (admission.order && admission.sessionId !== session.sessionId) this.admissions.delete(key);
    }
    this.processedLaps.clear();
    this.session = session; this.previous = null; this.ordinal = 0;
    this.captureEpoch = captureEpoch; this.epoch = 0; this.boundaryTracker.reset();
    this.crossedLaps.clear(); this.lastLimiter = null; this.pitVisits.clear();
    setActiveStrategySession(session.sessionId);
    try {
      const ownership = await client.execute({ sql: "SELECT ownership FROM sessions WHERE id=?", args: [session.sessionId] });
      this.driverKey = ownership.rows[0]?.ownership === "mine" ? "local-player" : `unidentified-source:${session.sessionId}`;
    } catch (error) {
      this.driverKey = `unidentified-source:${session.sessionId}`;
      this.persistenceError = true;
      console.error("[Strategy] Driver ownership unavailable:", error);
    }
    try {
      const stored = await client.execute({ sql: "SELECT COALESCE(MAX(ordinal),0) AS ordinal FROM strategy_stints WHERE session_id=? AND driver_key=?", args: [session.sessionId, this.driverKey] });
      this.ordinal = Number(stored.rows[0]?.ordinal ?? 0);
    } catch (error) {
      this.persistenceError = true;
      console.error("[Strategy] Stint ordinal unavailable:", error);
    }
    this.createStint(packet);
    if (this.active) await this.capturePlan(this.active);
    await this.drain();
  }
  private createStint(packet: TelemetryPacket): void {
    if (!this.session) return;
    // A session can start before the game names its car (AC Evo's static page arrives late); the session row is
    // backfilled later, so a stint keyed to a blank car would fail every identity check and be discarded.
    // A track that never resolves still records stints; they just never match historical baselines.
    this.identityPending = !packet.carId;
    if (this.identityPending) return;
    const context = strategyContext(packet);
    const ordinal = ++this.ordinal;
    const accumulator = new StintMetricAccumulator({ ...context, id: `stint-${this.session.sessionId}-${this.driverKey}-${ordinal}`, sessionId: this.session.sessionId, driverKey: this.driverKey, ordinal, startedAt: new Date().toISOString() });
    const summary = accumulator.snapshot();
    const state: StintState = { accumulator, baseline: null, generation: 0, expectedHistoryRevision: 0, refreshing: false, cancelled: false,
      fuelUnit: summary.fuelUnit, fuelReserve: null,
      sourceEpoch: `${this.captureEpoch}:${this.epoch}`, lastPacket: packet, lastObservedAt: Date.now(),
      live: { sessionId: summary.sessionId, driverKey: summary.driverKey, stintId: summary.id, revision: summary.revision, historyRevision: 0, fuel: summary.fuel, tires: summary.tires, baseline: null, persistence: this.persistenceError ? "error" : "ok" } };
    this.active = state;
    this.enqueue(state, async () => {
      await saveStrategyStint(accumulator.snapshot(), accumulator.totals());
      await this.loadReserve(state);
      await this.refreshBaseline(state);
      this.updated(state);
    });
  }
  beginFrame(packet: TelemetryPacket): void {
    if (!(packet as TelemetryPacket & { [sourceCoordinate]?: number })[sourceCoordinate]) {
      (packet as TelemetryPacket & { [sourceCoordinate]?: number })[sourceCoordinate] = ++nextSourceCoordinate;
    }
  }
  private admission(state: StintState, packet: TelemetryPacket, purpose = "observation"): () => Promise<SourceOrder> {
    this.beginFrame(packet);
    const coordinate = (packet as TelemetryPacket & { [sourceCoordinate]?: number })[sourceCoordinate]!;
    const sessionId = state.live.sessionId;
    const sourceEpoch = state.sourceEpoch;
    const sourceKey = `${coordinate}:${purpose}`;
    const key = `${sessionId}:${sourceEpoch}:${sourceKey}`;
    let admission = this.admissions.get(key);
    if (!admission) {
      admission = { sessionId, sourceEpoch, sourceKey, running: false, cancelled: false, waiters: [] };
      this.admissions.set(key, admission);
      this.admissionQueue.push(admission);
    }
    return () => {
      if (admission!.order) return Promise.resolve(admission!.order);
      const result = new Promise<SourceOrder>((resolve, reject) => admission!.waiters.push({ resolve, reject }));
      this.processAdmissions();
      return result;
    };
  }
  private processAdmissions(): void {
    const current = this.admissionQueue[0];
    if (!current || current.running) return;
    current.running = true;
    void admitStrategyObservation(current.sessionId, current.sourceEpoch, current.sourceKey).then((order) => {
      if (current.cancelled || this.admissionQueue[0] !== current) return;
      current.order = order;
      this.admissionQueue.shift();
      for (const waiter of current.waiters.splice(0)) waiter.resolve(order);
      this.processAdmissions();
    }, (failure: unknown) => {
      if (current.cancelled || this.admissionQueue[0] !== current) return;
      current.running = false;
      if (failure instanceof StaleStrategyIdentityError) {
        this.discardSession(current.sessionId);
        this.processAdmissions();
        return;
      }
      const error = failure instanceof Error ? failure : new Error(String(failure));
      for (const admission of this.admissionQueue) {
        for (const waiter of admission.waiters.splice(0)) waiter.reject(error);
      }
    });
  }
  observe(packet: TelemetryPacket): void {
    if (!this.active && this.identityPending && this.session?.gameId === packet.gameId) {
      this.createStint(packet);
      if (this.active) void this.capturePlan(this.active);
    }
    const state = this.active;
    if (!state || !this.session || packet.gameId !== this.session.gameId) return;
    rememberSessionForecast(this.session.sessionId, packet);
    const previous = this.previous;
    if (previous) this.applyBoundary(state, previous, packet);
    this.previous = packet;
    const current = this.active;
    if (current) {
      if (previous && strategyPitState(previous) === false && strategyPitState(packet) === true) {
        current.preEntryPacket = previous;
      }
      current.lastPacket = packet; current.lastObservedAt = Date.now();
    }
  }
  private applyBoundary(state: StintState, previous: TelemetryPacket, packet: TelemetryPacket): void {
    const boundary = this.boundaryTracker.observe(previous, packet);
    for (const visit of this.boundaryTracker.drainVisits()) {
      const key = visit.entryLap > 0 ? visit.entryLap : packet.LapNumber;
      const list = this.pitVisits.get(key) ?? [];
      list.push(visit);
      this.pitVisits.set(key, list);
    }
    if (!boundary) return;
    if (packet.LapNumber === previous.LapNumber) this.crossedLaps.add(packet.LapNumber);
    if (boundary & StrategyBoundary.Rewind) this.epoch++;
    this.tireReset ||= (boundary & StrategyBoundary.Tires) !== 0;
    if (!strategyBoundarySplits(boundary)) return;
    this.close(state, strategyBoundaryReason(boundary), "observed");
    this.createStint(packet);
  }
  prepareLap(event: LapCompleteEvent): void {
    const state = this.active;
    const session = this.session;
    const first = event.packets[0];
    const last = event.packets.at(-1);
    if (!state || !session || !first || !last) return;
    const adapter = getServerGame(session.gameId);
    const metrics = aggregateLapMetrics(event.packets, { valid: event.isValid, partial: event.isPartial, lapTimeSeconds: event.lapTime,
      fuelUnit: adapter.telemetry.fuel.packetUnit === "fraction" ? "tankFraction" : "L",
      allowContinuousWear: strategyContinuousWear(adapter), serviceBoundary: this.crossedLaps.delete(first.LapNumber) });
    const conditionSample = sampleLapConditions(event.packets);
    let resolve!: (event: LapSavedEvent) => void;
    let reject!: (error: Error) => void;
    const saved = new Promise<LapSavedEvent>((accept, fail) => { resolve = accept; reject = fail; });
    void saved.catch(() => {});
    const key = `${session.sessionId}:${event.lapNumber}`;
    const waiting = this.pending.get(key) ?? [];
    waiting.push({ state, resolve, reject });
    this.pending.set(key, waiting);
    const observedAt = new Date().toISOString();
    // Admission starts now, before waiting for the saved lap or deriving an estimate.
    const order = this.admission(state, last, "lap-completed");
    void order().catch(() => {});
    let snapshot: StintSummary | null = null;
    this.enqueue(state, async () => {
      const savedEvent = await saved;
      if (this.processedLaps.has(savedEvent.lapId)) return;
      const sourceOrder = await order();
      const staged = state.accumulator.fork();
      snapshot = staged.add(savedEvent.lapNumber, metrics);
      const stagedState: StintState = { ...state, accumulator: staged };
      this.updateLive(stagedState);
      const estimate = metrics.fuelUsed != null || metrics.tireWear.some((value) => value != null)
        ? this.estimate(stagedState, last, sourceOrder, "lap-completed", observedAt, savedEvent.lapId, staged) : undefined;
      await persistStrategyLapMetrics({ sessionId: session.sessionId, driverKey: state.live.driverKey, lapId: savedEvent.lapId,
        stintId: state.live.stintId, algorithmVersion: STRATEGY_ALGORITHM_VERSION, contribution: metrics }, snapshot, staged.totals(), estimate);
      await saveLapConditions(buildLapConditions({
        lapId: savedEvent.lapId,
        sessionId: session.sessionId,
        lapSeconds: savedEvent.lapTime,
        valid: savedEvent.isValid,
        classification: savedEvent.classification,
        recordedAt: observedAt,
        identity: { gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: Number.isFinite(session.carPI) ? session.carPI : null },
        sample: conditionSample,
        damaged: lapDamage(event.packets, session.gameId).anyDamage,
      }));
      invalidatePaceEvidence({ gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: Number.isFinite(session.carPI) ? session.carPI : null });
      const visits: PitServiceEvidence[] = [];
      for (const [key, list] of [...this.pitVisits.entries()]) {
        if (key <= savedEvent.lapNumber) {
          visits.push(...list);
          this.pitVisits.delete(key);
        }
      }
      processLiveLap({
        sessionId: session.sessionId,
        lapId: savedEvent.lapId,
        lapNumber: savedEvent.lapNumber,
        lapTime: savedEvent.lapTime,
        valid: savedEvent.isValid,
        classification: savedEvent.classification,
        gameId: session.gameId,
        carId: session.carId,
        trackId: session.trackId,
        pi: Number.isFinite(session.carPI) ? session.carPI : conditionSample?.pi ?? null,
        packets: event.packets,
        fuelStart: conditionSample?.fuelStart ?? null,
        fuelEnd: conditionSample?.fuelEnd ?? null,
        compounds: conditionSample?.compounds ?? [null, null, null, null],
        wetness: conditionSample?.wetness ?? "unknown",
        wearEnd: conditionSample?.wearEnd ?? [null, null, null, null],
        visits,
        recordedAt: observedAt,
      }).then(() => this.loadReserve(state)).catch((error) => {
        console.error("[Strategy] Live race plan execution unavailable:", error);
      });
      state.accumulator = staged;
      this.updateLive(state);
      this.processedLaps.add(savedEvent.lapId);
      this.updated(state);
    });
  }
  savedLap(event: LapSavedEvent): void {
    const key = `${event.sessionId}:${event.lapNumber}`;
    const queue = this.pending.get(key);
    const pending = queue?.shift();
    if (!pending) return;
    if (!queue?.length) this.pending.delete(key);
    pending.resolve(event);
  }
  lapWriteFailed(sessionId: number, lapNumber: number, error: Error): void {
    const key = `${sessionId}:${lapNumber}`;
    const queue = this.pending.get(key);
    const pending = queue?.shift();
    if (!pending) {
      if (this.active?.live.sessionId === sessionId) {
        this.persistenceError = true;
        this.updateLive(this.active);
      }
      return;
    }
    if (!queue?.length) this.pending.delete(key);
    pending.reject(new TerminalLapSaveError(error.message));
    this.persistenceError = true;
    pending.state.live.persistence = "error";
    void this.drain();
  }
  private updateLive(state: StintState, pendingHistory = false): void {
    const summary = state.accumulator.snapshot();
    const current = state.accumulator.rollingRates();
    const policy = getServerGame(summary.gameId).runtime.pit;
    const choose = (rate: MetricRate, prior: MetricRate | undefined, threshold: number, enabled: boolean): MetricRate => {
      if (rate.eligibleLaps >= threshold) return { ...rate, provisional: false };
      if (enabled && prior?.value != null) return prior;
      return { ...rate, provisional: rate.value != null, unavailableReason: rate.value == null ? pendingHistory || state.refreshing ? "history-refresh-pending" : enabled ? rate.unavailableReason : "history-disabled" : null };
    };
    state.live = { sessionId: summary.sessionId, driverKey: summary.driverKey, stintId: summary.id, revision: summary.revision,
      historyRevision: state.baseline?.historyRevision ?? state.expectedHistoryRevision,
      fuel: choose(current.fuel, state.baseline?.fuel, 2, policy.seedFuelFromHistory),
      tires: [choose(current.tires[0], state.baseline?.tires[0], 3, policy.seedTireWearFromHistory), choose(current.tires[1], state.baseline?.tires[1], 3, policy.seedTireWearFromHistory), choose(current.tires[2], state.baseline?.tires[2], 3, policy.seedTireWearFromHistory), choose(current.tires[3], state.baseline?.tires[3], 3, policy.seedTireWearFromHistory)],
      baseline: state.baseline, persistence: this.persistenceError ? "error" : "ok" };
  }
  private async loadReserve(state: StintState): Promise<void> {
    try { state.fuelReserve = await getActivePlanFuelReserve(state.accumulator.snapshot()); }
    catch (error) { state.fuelReserve = null; console.error("[Strategy] Active plan reserve unavailable:", error); }
  }
  private async capturePlan(state: StintState): Promise<void> {
    const summary = state.accumulator.snapshot();
    try {
      await switchSessionPlanOnActiveChange({ sessionId: summary.sessionId, driverKey: summary.driverKey,
        gameId: summary.gameId, carId: summary.carId, trackId: summary.trackId, pi: summary.pi });
    } catch (error) {
      console.error("[Strategy] Session race plan unavailable:", error);
    }
  }
  private async refreshBaseline(state: StintState): Promise<void> {
    const generation = ++state.generation;
    state.refreshing = true;
    this.updateLive(state, true);
    try {
      const baseline = await getStrategyBaseline(state.accumulator.snapshot());
      if (generation !== state.generation || state !== this.active || baseline.historyRevision < state.expectedHistoryRevision) return;
      state.baseline = baseline; state.expectedHistoryRevision = baseline.historyRevision;
    } catch (error) { this.persistenceError = true; console.error("[Strategy] Historical evidence unavailable:", error); }
    finally { if (generation === state.generation) { state.refreshing = false; this.updateLive(state); } }
  }
  private enqueue(state: StintState, run: () => Promise<void>): void {
    this.jobs.push({ state, run, attempts: 0 });
    void this.drain();
  }
  private drain(): Promise<void> {
    if (this.draining) { this.drainRequested = true; return this.draining; }
    this.draining = this.runJobs().finally(() => {
      this.draining = null;
      if (this.drainRequested) {
        this.drainRequested = false;
        void this.drain();
      }
    });
    return this.draining;
  }
  private async runJobs(): Promise<void> {
    while (this.jobs.length) {
      const job = this.jobs[0];
      if (job.state.cancelled) { this.jobs.shift(); continue; }
      if (!await this.runJob(job)) break;
    }
  }
  /** False when a retryable write failure must stop the queue. */
  private async runJob(job: (typeof this.jobs)[number]): Promise<boolean> {
    try {
      await job.run(); this.jobs.shift(); this.persistenceError = false;
      if (this.active) this.updateLive(this.active);
      return true;
    } catch (error) {
      return this.jobFailed(job, error);
    }
  }
  private jobFailed(job: (typeof this.jobs)[number], error: unknown): boolean {
    if (error instanceof StaleStrategyIdentityError) { this.discardSession(job.state.live.sessionId); return true; }
    if (error instanceof AbandonedLapError) { this.jobs.shift(); return true; }
    this.persistenceError = true;
    const terminal = error instanceof TerminalLapSaveError;
    if (terminal) this.jobs.shift();
    if (this.active) this.updateLive(this.active);
    if (terminal) return true;
    job.attempts++;
    console.error("[Strategy] Durable write failed:", error);
    if (job.attempts < MAX_JOB_ATTEMPTS) return false;
    console.error("[Strategy] Durable write dropped after repeated failures");
    this.jobs.shift();
    return true;
  }
  private abandonPendingLaps(): void {
    for (const queue of this.pending.values()) {
      for (const pending of queue) pending.reject(new AbandonedLapError("Strategy session ended before the lap was saved"));
    }
    this.pending.clear();
  }
  private updated(state: StintState): void {
    this.notify({ type: "strategy-updated", sessionId: state.live.sessionId, driverKey: state.live.driverKey, stintId: state.live.stintId, revision: state.live.revision });
  }
  private estimate(state: StintState, packet: TelemetryPacket, sourceOrder: SourceOrder, trigger: PitEstimateRecord["trigger"], observedAt: string, lapId: number | null, accumulator = state.accumulator): PitEstimateRecord {
    const pit = this.project(packet, emptyPitProjection(packet.gameId), state);
    const summary = accumulator.snapshot();
    return { id: `estimate-${summary.sessionId}-${summary.driverKey}-${sourceOrder.epochOrdinal}-${sourceOrder.sequence}`,
      sessionId: summary.sessionId, driverKey: summary.driverKey, stintId: summary.id, observedAt, sourceOrder,
      gameId: summary.gameId, trackId: summary.trackId, carId: summary.carId, pi: summary.pi, compounds: summary.compounds,
      sourceCoordinate: { epoch: state.sourceEpoch, domain: "session", milliseconds: packet.TimestampMS }, trigger,
      pitInLaps: pit.pitInLaps, limitedBy: pit.limitedBy,
      estimatedPitTime: { sessionElapsedSeconds: estimatedPitSessionTime(packet, pit, summary) },
      tyreChangeSuggestion: tyreChangeSuggestion(state.live, pit),
      fuelChangeSuggestion: fuelChangeSuggestion(summary.gameId, state.live, pit),
      fuel: structuredClone(state.live.fuel), tires: structuredClone(state.live.tires),
      sourceSnapshot: estimateSourceSnapshot(packet, summary.fuelUnit, lapId),
      compatibility: summary.compatibility, baseline: state.baseline ? structuredClone(state.baseline) : null, algorithmVersion: STRATEGY_ALGORITHM_VERSION };
  }
  private close(state: StintState, reason: string, confidence: StintSummary["boundary"]["confidence"]): void {
    const packet = state.preEntryPacket ?? state.lastPacket;
    const observedAt = new Date(state.lastObservedAt).toISOString();
    const order = this.admission(state, state.lastPacket, "stint-ended");
    void order().catch(() => {});
    let summary: StintSummary | null = null;
    this.enqueue(state, async () => {
      summary ??= state.accumulator.close(reason, confidence, observedAt);
      await closeStrategyStint(summary);
      this.updateLive(state);
      await savePitEstimate(this.estimate(state, packet, await order(), "stint-ended", observedAt, null));
      this.updated(state);
    });
  }
  async finish(): Promise<void> {
    this.identityPending = false;
    if (this.session) {
      clearSessionForecast(this.session.sessionId);
      setActiveStrategySession(null);
    }
    this.pitVisits.clear();
    if (this.active) { this.close(this.active, "session-ended", "observed"); this.active = null; }
    this.abandonPendingLaps();
    await this.drain();
    this.previous = null;
    this.boundaryTracker.reset();
  }
  /** Await admitted writes without inventing a stint-end event. */
  async flush(): Promise<void> { await this.drain(); }
  /** Reserve the last received source point before a clear can advance its watermark. */
  async admitClearBoundary(sessionId: number, driverKey: string): Promise<void> {
    const state = this.active;
    if (!state || state.live.sessionId !== sessionId || state.live.driverKey !== driverKey) return;
    await Promise.all(["observation", "lap-completed", "stint-ended"].map((purpose) => this.admission(state, state.lastPacket, purpose)()));
  }
  bindCaptureEpoch(epoch: string): void {
    this.captureEpoch = epoch;
    if (this.active) this.active.sourceEpoch = `${epoch}:${this.epoch}`;
  }
  discardSession(sessionId: number): void {
    clearSessionForecast(sessionId);
    if (this.session?.sessionId === sessionId) { this.identityPending = false; setActiveStrategySession(null); }
    this.pitVisits.clear();
    this.rejectAdmissions(sessionId);
    for (const job of this.jobs) if (job.state.live.sessionId === sessionId) job.state.cancelled = true;
    for (const [key, queue] of this.pending) this.rejectPending(key, queue, sessionId);
    if (this.active?.live.sessionId === sessionId) { this.active.cancelled = true; this.active = null; this.session = null; this.previous = null; this.boundaryTracker.reset(); }
    this.processAdmissions();
  }
  private rejectAdmissions(sessionId: number): void {
    const error = new StaleStrategyIdentityError("Strategy source was invalidated");
    for (const [key, admission] of this.admissions) {
      if (admission.sessionId !== sessionId) continue;
      admission.cancelled = true;
      this.admissions.delete(key);
      for (const waiter of admission.waiters.splice(0)) waiter.reject(error);
    }
    this.admissionQueue = this.admissionQueue.filter((admission) => admission.sessionId !== sessionId);
  }
  private rejectPending(key: string, queue: PendingLap[], sessionId: number): void {
    const retained: PendingLap[] = [];
    for (const pending of queue) {
      if (pending.state.live.sessionId === sessionId) pending.reject(new StaleStrategyIdentityError("Strategy source was invalidated"));
      else retained.push(pending);
    }
    if (retained.length) this.pending.set(key, retained); else this.pending.delete(key);
  }
  consumeTireReset(): boolean { const reset = this.tireReset; this.tireReset = false; return reset; }
  private project(packet: TelemetryPacket, pit: LivePitData, state: StintState): LivePitData {
    const live = state.live;
    // Saved estimates start without PitTracker's frame projection.
    if (!pit.tireThresholds) applyConfiguredTireThresholds(packet, pit);
    const fuelRate = live.fuel.value;
    pit.fuelPerLap = fuelRate ?? 0;
    pit.fuelLapsRemaining = fuelLapsRemaining(packet, fuelRate, state.fuelReserve?.fuelUnit === state.fuelUnit ? state.fuelReserve.fuelReserve : 0);
    const distanceCurves = getServerGame(packet.gameId).runtime.pit.useDistanceBasedWearCurves;
    const estimates = [0, 1, 2, 3].map((wheel) => wheelEstimate(packet, pit, live, wheel, distanceCurves));
    const cliff = estimates.map((estimate) => estimate.cliff) as FourWheels<number | null>;
    const dead = estimates.map((estimate) => estimate.dead) as FourWheels<number | null>;
    const rates = estimates.map((estimate) => estimate.rate) as FourWheels<number>;
    pit.tireLapsToBad = minAvailable(cliff);
    pit.tireLapsToCritical = minAvailable(dead);
    pit.tireLapsRemaining = pit.tireLapsToBad;
    pit.tireEstimates = { toCliff: cliff, toDead: dead, wearPerLap: rates };
    pit.tireWearPerLap = Math.max(...rates);
    const refuels = supportsRaceRefueling(packet.gameId);
    pit.limitedBy = limitingResource(pit.fuelLapsRemaining, pit.tireLapsToBad, refuels);
    pit.pitInLaps = pit.limitedBy === "fuel" ? pit.fuelLapsRemaining : pit.limitedBy === "tires" ? pit.tireLapsToBad : null;
    pit.strategy = live;
    pit.estimateSource = liveEstimateSource(live);
    return pit;
  }
  apply(packet: TelemetryPacket, pit: LivePitData): LivePitData {
    const state = this.active;
    if (!state) return pit;
    this.project(packet, pit, state);
    const limiter = pit.limitedBy;
    applyRaceFinish(pit, packet);
    if (limiter !== this.lastLimiter) {
      const switching = limiter !== null && this.lastLimiter !== null;
      if (switching && pit.fuelLapsRemaining != null && pit.tireLapsToBad != null && Math.abs(pit.fuelLapsRemaining - pit.tireLapsToBad) < 0.25) return pit;
      this.lastLimiter = limiter;
      const observedAt = new Date().toISOString();
      const order = this.admission(state, packet);
      void order().catch(() => {});
      this.enqueue(state, async () => {
        if (await savePitEstimate(this.estimate(state, packet, await order(), "limiter-changed", observedAt, null))) this.updated(state);
      });
    }
    return pit;
  }
  dispose(): void { this.unsubscribe(); this.unsubscribePlans(); }
}

interface WheelEstimate { cliff: number | null; dead: number | null; rate: number }

function applyConfiguredTireThresholds(packet: TelemetryPacket, pit: LivePitData): void {
  const overrides = getTireThresholdOverrides();
  const thresholds = [0, 1, 2, 3].map((wheel) => getTireThresholds(overrides, packet.gameId, getPacketTireCompound(packet, wheel)));
  pit.tireThresholds = thresholds as NonNullable<LivePitData["tireThresholds"]>;
  pit.cliffPct = Math.max(...thresholds.map((value) => value.cliffPct));
  pit.deadPct = Math.max(...thresholds.map((value) => value.deadPct));
}

function fuelLapsRemaining(packet: TelemetryPacket, fuelRate: number | null, reserve: number): number | null {
  if (fuelRate == null || fuelRate <= 0) return null;
  return Number.isFinite(packet.Fuel) && packet.Fuel >= 0 ? Math.max(0, packet.Fuel - reserve) / fuelRate : null;
}

function lapsToThreshold(remaining: number, rate: number): number | null {
  if (remaining === 0) return 0;
  return rate > 0 ? remaining / rate : null;
}

function wheelEstimate(packet: TelemetryPacket, pit: LivePitData, live: LiveStrategy, wheel: number, distanceCurves: boolean): WheelEstimate {
  const rate = live.tires[wheel].value;
  const wear = packet[wheels[wheel]];
  if (rate == null || !Number.isFinite(wear) || wear < 0 || wear > 1) return { cliff: null, dead: null, rate: 0 };
  const thresholds = pit.tireThresholds?.[wheel];
  if (!thresholds) return { cliff: null, dead: null, rate };
  const cliff = lapsToThreshold(Math.max(0, 1 - thresholds.cliffPct / 100 - wear), rate);
  const dead = lapsToThreshold(Math.max(0, 1 - thresholds.deadPct / 100 - wear), rate);
  const measured = live.tires[wheel].source === "current-stint" && !live.tires[wheel].provisional;
  if (!distanceCurves || !measured) return { cliff, dead, rate };
  return { cliff: pit.tireEstimates?.toCliff[wheel] ?? cliff, dead: pit.tireEstimates?.toDead[wheel] ?? dead, rate };
}

function minAvailable(values: readonly (number | null)[]): number | null {
  const available = values.filter((value): value is number => value != null);
  return available.length ? Math.min(...available) : null;
}

function limitingResource(fuelLaps: number | null, tireLaps: number | null, refuels: boolean): LivePitData["limitedBy"] {
  if (fuelLaps == null || !refuels) return tireLaps == null ? null : "tires";
  return tireLaps == null || fuelLaps <= tireLaps ? "fuel" : "tires";
}

function liveEstimateSource(live: LiveStrategy): LivePitData["estimateSource"] {
  if (live.fuel.source === "history" && live.tires.every((rate) => rate.source !== "current-stint")) return "history";
  return live.fuel.source === "current-stint" && live.tires.every((rate) => rate.source !== "history") ? "session" : null;
}

function emptyPitProjection(gameId: TelemetryPacket["gameId"]): LivePitData {
  return {
    fuelPerLap: 0, fuelLapsRemaining: null, currentLapFuelUsed: 0, tireLapsToBad: null, tireLapsToCritical: null,
    tireEstimates: { toCliff: [null, null, null, null], toDead: [null, null, null, null], wearPerLap: [0, 0, 0, 0] },
    tireWearPerLap: 0, pitInLaps: null, limitedBy: null, trackLength: 0, estimateSource: null,
    cliffPct: getServerGame(gameId).tireHealthThresholds.yellow * 100, deadPct: 20, tireLapsRemaining: null,
    ...EMPTY_RACE_FINISH,
  };
}

function estimatedPitSessionTime(packet: TelemetryPacket, pit: LivePitData, summary: StintSummary): number | null {
  const elapsed = Number.isFinite(packet.CurrentRaceTime) && packet.CurrentRaceTime > 0 ? packet.CurrentRaceTime : null;
  if (elapsed == null || pit.pitInLaps == null || summary.averageLapSeconds == null) return null;
  return elapsed + pit.pitInLaps * summary.averageLapSeconds;
}

function tyreChangeSuggestion(live: LiveStrategy, pit: LivePitData): PitEstimateRecord["tyreChangeSuggestion"] {
  if (live.tires.every((rate) => rate.value == null)) return "unavailable";
  return pit.limitedBy === "tires" ? "consider-change" : "not-indicated";
}

function fuelChangeSuggestion(gameId: TelemetryPacket["gameId"], live: LiveStrategy, pit: LivePitData): PitEstimateRecord["fuelChangeSuggestion"] {
  if (!supportsRaceRefueling(gameId)) return "not-indicated";
  if (live.fuel.value == null) return "unavailable";
  return pit.limitedBy === "fuel" ? "consider-refuel" : "not-indicated";
}

function snapshotWear(value: number): number | null {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

function estimateSourceSnapshot(packet: TelemetryPacket, fuelUnit: StintSummary["fuelUnit"], lapId: number | null): PitEstimateRecord["sourceSnapshot"] {
  const fuelValid = Number.isFinite(packet.Fuel) && packet.Fuel >= 0 && (fuelUnit === "L" || packet.Fuel <= 1);
  return { fuelRemaining: fuelValid ? packet.Fuel : null, fuelUnit, wear: wheels.map((channel) => snapshotWear(packet[channel])) as FourWheels<number | null>, lapId };
}
