import type { StrategyRebuildPort } from "@raceiq/backend-core/telemetry/race-strategy-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { LapCompleteEvent, LapSavedEvent } from "@raceiq/game-sdk/lap-detection/types";
import type { CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { strategyBoundaryReason, strategyBoundarySplits, strategyContext, strategyContinuousWear, StrategyBoundaryTracker } from "./strategy-context";
import { StintMetricAccumulator } from "./stint-accumulator";
import { aggregateLapMetrics, type LapMetricContribution } from "./lap-metrics";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { Row, Transaction } from "@libsql/client";
import type { GameId } from "@raceiq/shared/games/ids";
import { randomUUID } from "node:crypto";
import { activateStrategyRebuild } from "./strategy-queries";
import { STRATEGY_ALGORITHM_VERSION } from "./lap-metrics";

/** A lap in the recording is not among the saved laps, so the new stints cannot be tied to them. */
export class StrategyLapMismatchError extends Error {
  constructor(lapNumber: number) {
    super(`Strategy rebuild could not associate recorded lap ${lapNumber}; preserving stored laps`);
    this.name = "StrategyLapMismatchError";
  }
}

interface RebuiltLap { accumulator: StintMetricAccumulator; lapNumber: number; contribution: LapMetricContribution; window: CapturedLap | null }
/** Stages only compact derived evidence. Never admits epochs or appends immutable estimates. */
export class StrategyRebuild implements StrategyRebuildPort {
  readonly accumulators: StintMetricAccumulator[] = [];
  readonly contributions: RebuiltLap[] = [];
  private pending = new Map<number, RebuiltLap[]>();
  private active: StintMetricAccumulator | null = null;
  private previous: TelemetryPacket | null = null;
  private readonly boundaryTracker = new StrategyBoundaryTracker();
  private crossedLaps = new Set<number>();
  private observedAt: string;
  private sourceIdentity: Pick<TelemetryPacket, "gameId" | "carId" | "trackId"> | null = null;
  private identityEnded = false;
  private readonly sessionId: number;
  private readonly driverKey: string;
  private readonly fallbackTime: string;
  constructor(sessionId: number, driverKey: string, fallbackTime: string) {
    this.sessionId = sessionId;
    this.driverKey = driverKey;
    this.fallbackTime = fallbackTime;
    this.observedAt = fallbackTime;
  }
  ensure(packet: TelemetryPacket): void {
    if (this.identityEnded) return;
    if (this.sourceIdentity && !sameSourceIdentity(this.sourceIdentity, packet)) {
      // A recording can retain the next session's boundary packet as context.
      // That packet ends this source identity; it cannot create reusable evidence here.
      this.active?.close("session-ended", "observed", this.observedAt);
      this.active = null;
      this.previous = null;
      this.identityEnded = true;
      return;
    }
    this.sourceIdentity ??= { gameId: packet.gameId, carId: packet.carId, trackId: packet.trackId };
    if (!this.active) this.startStint(packet);
  }
  private startStint(packet: TelemetryPacket): void {
    const startedAt = frameTimeIso(packet) ?? this.fallbackTime;
    const ordinal = this.accumulators.length + 1;
    this.active = new StintMetricAccumulator({ ...strategyContext(packet), id: `stint-${this.sessionId}-${this.driverKey}-${ordinal}`, sessionId: this.sessionId, driverKey: this.driverKey, ordinal, startedAt });
    this.accumulators.push(this.active);
  }
  observe(packet: TelemetryPacket): void {
    this.ensure(packet);
    if (this.identityEnded) return;
    const boundary = this.previous ? this.boundaryTracker.observe(this.previous, packet) : 0;
    if (this.active && strategyBoundarySplits(boundary)) this.splitStint(this.active, boundary, packet);
    else if (boundary && packet.LapNumber === this.previous?.LapNumber) this.crossedLaps.add(packet.LapNumber);
    this.previous = packet;
    this.observedAt = frameTimeIso(packet) ?? this.observedAt;
  }
  private splitStint(active: StintMetricAccumulator, boundary: number, packet: TelemetryPacket): void {
    if (packet.LapNumber === this.previous?.LapNumber) this.crossedLaps.add(packet.LapNumber);
    active.close(strategyBoundaryReason(boundary), "observed", this.observedAt);
    this.active = null;
    this.ensure(packet);
  }
  prepare(event: LapCompleteEvent): void {
    if (!this.active || !event.packets.length) return;
    const first = event.packets[0];
    const adapter = getServerGame(first.gameId);
    const contribution = aggregateLapMetrics(event.packets, { valid: event.isValid, partial: event.isPartial, lapTimeSeconds: event.lapTime,
      fuelUnit: adapter.telemetry.fuel.packetUnit === "fraction" ? "tankFraction" : "L", allowContinuousWear: strategyContinuousWear(adapter),
      serviceBoundary: this.crossedLaps.delete(first.LapNumber) });
    this.active.add(event.lapNumber, contribution);
    const entry: RebuiltLap = { accumulator: this.active, lapNumber: event.lapNumber, contribution, window: null };
    this.contributions.push(entry);
    const waiting = this.pending.get(event.lapNumber) ?? [];
    waiting.push(entry); this.pending.set(event.lapNumber, waiting);
  }
  saved(event: LapSavedEvent, window: CapturedLap | undefined): void {
    const queue = this.pending.get(event.lapNumber);
    const entry = queue?.shift();
    if (entry && window) entry.window = window;
    if (queue?.length === 0) this.pending.delete(event.lapNumber);
  }
  breakSegment(): void {
    this.active?.close("source-gap", "unknown", this.observedAt, true);
    this.active = null; this.previous = null; this.crossedLaps.clear(); this.boundaryTracker.reset();
  }
  finish(): void {
    this.active?.close("recording-ended", "unknown", this.observedAt, true);
    this.active = null;
  }
  summaries(): StintSummary[] { return this.accumulators.map((accumulator) => accumulator.snapshot()); }
  async activate(transaction: Transaction, expected: { gameId: GameId; carId: string; trackId: string; ownership: string }, laps: readonly Row[]) {
    const byWindow = new Map(laps.map((lap) => [`${lap.raw_byte_offset}:${lap.raw_frame_count}:${lap.lap_number}`, Number(lap.id)]));
    const contributions = this.contributions.map((entry) => {
      const window = entry.window;
      const lapId = window ? byWindow.get(`${window.rawByteOffset}:${window.rawFrameCount}:${window.lapNumber}`) : undefined;
      if (lapId == null) throw new StrategyLapMismatchError(entry.lapNumber);
      const summary = entry.accumulator.snapshot();
      return { sessionId: this.sessionId, driverKey: summary.driverKey, lapId, stintId: summary.id, algorithmVersion: STRATEGY_ALGORITHM_VERSION, contribution: entry.contribution };
    });
    return activateStrategyRebuild(this.sessionId, expected, randomUUID(),
      this.accumulators.map((accumulator) => ({ summary: accumulator.snapshot(), totals: accumulator.totals() })), contributions, transaction);
  }
}

function sameSourceIdentity(identity: Pick<TelemetryPacket, "gameId" | "carId" | "trackId">, packet: TelemetryPacket): boolean {
  return packet.gameId === identity.gameId && packet.carId === identity.carId && packet.trackId === identity.trackId;
}

function frameTimeIso(packet: TelemetryPacket): string | null {
  const frameTime = packet.extendedRaceIQ?.frameTimeMs;
  return frameTime != null && Number.isFinite(frameTime) ? new Date(frameTime).toISOString() : null;
}
