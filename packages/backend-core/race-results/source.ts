import type { RaceResultClaimEvidence, RaceResultEvidence, RaceResultSourceStatus } from "@raceiq/shared/racing/results/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { F1ExtendedData, F1GridEntry } from "@raceiq/shared/telemetry/f1-2025";
import type { ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { derivePitLedger, type PitServiceSignals } from "./pit-ledger";
import type { PitEvent, RaceSourceObservation, ResultClassification } from "./types";
import { createRaceResultProvenance } from "./provenance";
import { resolveRaceResultAuthorityFromSourceStatus } from "./authority";

const SOURCE_EXTRACTOR = { id: "race-result-source", version: "6" } as const;

function classifyF1Result(status: number | undefined): ResultClassification | null {
  switch (status) {
    case 3: return "finished";
    case 4: return "dnf";
    case 5: return "disqualified";
    case 6: return "not-classified";
    case 7: return "retired";
    default: return null;
  }
}

function positive(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function pitStatus(gameId: GameId, packet: TelemetryPacket): boolean | null {
  if (gameId === "acc" || gameId === "ac-evo") return (packet.acc?.pitStatus ?? "out") !== "out";
  if (gameId === "f1-2025") return packet.f1?.pitLaneTimerActive === 1;
  if (gameId === "iracing") return packet.iracing?.onPitRoad === true;
  if (gameId === "lmu") return packet.lmu?.inPits === true;
  return null;
}

function pitSource(gameId: GameId, packet: TelemetryPacket): Record<string, unknown> {
  if (gameId === "acc" || gameId === "ac-evo") return { channel: "acc.pitStatus", value: packet.acc?.pitStatus ?? "out" };
  if (gameId === "f1-2025") return { channel: "f1.pitLaneTimerActive", value: 1 };
  if (gameId === "iracing") return { channel: "iracing.onPitRoad", value: true };
  return { channel: "lmu.inPits", value: true };
}

function knownSessionType(value: string | null | undefined): string | null {
  return value && value !== "unknown" ? value : null;
}

function continuousSessionType(gameId: GameId, packet: TelemetryPacket): string | null {
  const reported = gameId === "acc" ? packet.acc?.sessionType : gameId === "lmu" ? packet.lmu?.sessionType : null;
  return knownSessionType(reported) ?? knownSessionType(packet.acc?.acEvo?.sessionType);
}

function fastestGridLap(grid: readonly F1GridEntry[]): number | null {
  let fastest: number | null = null;
  for (const entry of grid) {
    const candidate = positive(entry.bestLapTime);
    if (candidate != null && (fastest == null || candidate < fastest)) fastest = candidate;
  }
  return fastest;
}

type EventFrame = Pick<TelemetryPacket, "LapNumber" | "CurrentRaceTime">;

function penaltyEvent(packet: EventFrame, sequence: number, source: PitEvent["source"]): PitEvent {
  return {
    eventType: "penalty", sequence,
    lapNumber: positive(packet.LapNumber), elapsedSeconds: positive(packet.CurrentRaceTime),
    durationSeconds: null, service: "unknown", tyreChange: null,
    fuelAdded: null, fuelBefore: null, fuelAfter: null, linkage: "linked", source,
  };
}

/** ACC reports a running total in `penaltyTime`; `penaltyAdded` is what this event added to it. */
function accPenaltyEvent(packet: TelemetryPacket, acc: NonNullable<TelemetryPacket["acc"]>, penaltyTime: number, shownTime: number, sequence: number): PitEvent {
  return penaltyEvent(packet, sequence, {
    channel: "acc.penalty", penalty: acc.penalty, penaltyType: acc.penaltyType ?? "unknown",
    penaltyTime, penaltyAdded: Number((penaltyTime - shownTime).toFixed(3)),
  });
}

/** Longer than the 5 seconds between two reads of the screen, so a value from one misread is not stored. */
const SCREEN_PENALTY_HOLD_MS = 7_000;

interface ScreenPenaltyStep {
  frame: EventFrame;
  atMs: number;
  sequence: number;
  penalty: ScreenPenalty | null;
}

function penaltyAmount(penalty: ScreenPenalty): number {
  if (penalty.kind === "time") return penalty.seconds;
  return penalty.kind === "distance" ? penalty.value : 0;
}

/** The screen shows a running total, so the event holds only what was added to it. */
function screenPenaltyEvent(packet: EventFrame, penalty: ScreenPenalty, active: ScreenPenalty | null, sequence: number): PitEvent {
  const shown = active?.kind === penalty.kind ? penaltyAmount(active) : 0;
  const added = Number((penaltyAmount(penalty) - shown).toFixed(3));
  const event = penaltyEvent(packet, sequence, {
    channel: "screen.penalty", penalty, penaltyType: penalty.kind,
    penaltyTime: penalty.kind === "time" ? added : 0,
    ...(penalty.kind === "distance" && { penaltyDistance: added, penaltyDistanceUnit: penalty.unit }),
  });
  return { ...event, lapNumber: packet.LapNumber };
}

/** Above zero for a rise or another kind, below zero for a fall. */
function penaltyChange(from: ScreenPenalty | null, to: ScreenPenalty | null): number {
  if (to === null) return from === null ? 0 : -1;
  return from?.kind === to.kind ? Math.sign(penaltyAmount(to) - penaltyAmount(from)) : 1;
}

/** Of steps that all rise above `active`, or all fall below it, only the smallest change was shown the whole time. */
function settleScreenPenalty(steps: readonly ScreenPenaltyStep[], active: ScreenPenalty | null): { event: PitEvent | null; penalty: ScreenPenalty | null; rest: ScreenPenaltyStep[] } {
  const first = steps[0]!;
  const isRise = penaltyChange(active, first.penalty) > 0;
  let smallest = 0;
  for (let index = 1; index < steps.length; index++) {
    const change = penaltyChange(steps[smallest]!.penalty, steps[index]!.penalty);
    if (isRise ? change <= 0 : change >= 0) smallest = index;
  }
  const { penalty } = steps[smallest]!;
  return {
    event: isRise && penalty ? screenPenaltyEvent(first.frame, penalty, active, first.sequence) : null,
    penalty, rest: steps.slice(smallest + 1),
  };
}

export class RaceSourceAccumulator {
  private packetCount = 0;
  private pitSignals: PitServiceSignals[] | undefined;
  private inPit: boolean | null = null;
  private sessionType: string | null = null;
  private livePosition: number | null = null;
  private finalPosition: number | null = null;
  private liveGridPosition: number | null = null;
  private finalGridPosition: number | null = null;
  private finalClassification: ResultClassification | null = null;
  private liveClassification: ResultClassification | null = null;
  private finalClassifications = new Set<ResultClassification>();
  private liveClassifications = new Set<ResultClassification>();
  private sessionTypes = new Map<string, string>();
  private classificationClaims: Array<{ classification: ResultClassification; source: "final-classification" | "lap-data"; observedAt: number; sequence: number }> = [];
  private resultReason: number | null = null;
  private isFastestLap: boolean | null = null;
  private tyreStrategy: unknown = null;
  private fuelPerLap: number | null = null;
  private lapPositions = new Map<number, number>();
  private penalties: PitEvent[] = [];
  private activePenalty = 0;
  private activePenaltyTime = 0;
  private activeScreenPenalty: ScreenPenalty | null = null;
  /** Values shown since the penalty left `activeScreenPenalty`, all above it or all below it. */
  private screenPenaltySteps: ScreenPenaltyStep[] = [];

  private readonly gameId: GameId;

  constructor(gameId: GameId) {
    this.gameId = gameId;
  }

  add(packet: TelemetryPacket): void {
    const index = this.packetCount++;
    this.addPitStatus(packet, index);
    if (this.gameId === "acc") this.addAccPenalty(packet, index);
    this.addScreenPenalty(packet, index);

    const position = positive(packet.RacePosition);
    if (position != null) this.livePosition = position;
    if (packet.LapNumber != null && packet.LapNumber > 0 && packet.RacePosition != null && packet.RacePosition > 0) {
      this.lapPositions.set(packet.LapNumber, packet.RacePosition);
    }
    const compound = packet.f1?.tyreCompound ?? packet.acc?.tireCompound ?? packet.screenTireCompound;
    if (this.tyreStrategy == null && compound != null && compound !== "") this.tyreStrategy = compound;
    this.fuelPerLap ??= positive(packet.acc?.fuelPerLap);

    if (this.gameId === "f1-2025") this.addF1(packet, position, index);
    else this.sessionType = continuousSessionType(this.gameId, packet) ?? this.sessionType;
  }

  private addPitStatus(packet: TelemetryPacket, index: number): void {
    const inPit = pitStatus(this.gameId, packet);
    if (inPit === null) return;
    this.pitSignals ??= [];
    if (inPit && this.inPit === false) {
      this.pitSignals.push({
        sequence: index + 1,
        lapNumber: packet.LapNumber, elapsedSeconds: packet.CurrentRaceTime,
        linkage: "linked", source: pitSource(this.gameId, packet),
      });
    }
    this.inPit = inPit;
  }

  private addAccPenalty(packet: TelemetryPacket, index: number): void {
    if (packet.acc?.penalty == null) return;
    const { penalty, penaltyTime } = packet.acc;
    const time = positive(penaltyTime) ?? 0;
    const isNewOrLonger = penalty !== this.activePenalty || time > this.activePenaltyTime;
    const shownTime = penalty === this.activePenalty ? this.activePenaltyTime : 0;
    if (penalty > 0 && isNewOrLonger) this.penalties.push(accPenaltyEvent(packet, packet.acc, time, shownTime, index + 1));
    this.activePenaltyTime = penalty === this.activePenalty ? Math.max(this.activePenaltyTime, time) : time;
    this.activePenalty = penalty;
    if (penalty === 0) this.activePenaltyTime = 0;
  }

  /** An undefined penalty is unreadable, so the last one still counts. */
  private addScreenPenalty(packet: TelemetryPacket, index: number): void {
    const { screenPenalty, LapNumber, CurrentRaceTime, TimestampMS } = packet;
    if (screenPenalty === undefined) return;
    const change = penaltyChange(this.activeScreenPenalty, screenPenalty);
    const steps = this.screenPenaltySteps;
    if (change === 0) {
      steps.length = 0;
      return;
    }
    if (steps.length > 0 && !this.continuesScreenPenalty(steps[0]!.penalty, screenPenalty, change)) steps.length = 0;
    const last = steps.at(-1);
    if (!last || penaltyChange(last.penalty, screenPenalty) !== 0) {
      steps.push({ frame: { LapNumber, CurrentRaceTime }, atMs: TimestampMS, sequence: index + 1, penalty: screenPenalty });
    }
    // Forza's clock starts again at 0 after 49.7 days.
    if (TimestampMS < steps[0]!.atMs) for (const step of steps) step.atMs = TimestampMS;
    if (TimestampMS - steps[0]!.atMs < SCREEN_PENALTY_HOLD_MS) return;
    const settled = settleScreenPenalty(steps, this.activeScreenPenalty);
    if (settled.event) this.penalties.push(settled.event);
    this.activeScreenPenalty = settled.penalty;
    this.screenPenaltySteps = settled.rest;
  }

  private continuesScreenPenalty(first: ScreenPenalty | null, shown: ScreenPenalty | null, change: number): boolean {
    if (penaltyChange(this.activeScreenPenalty, first) !== change) return false;
    return change < 0 || first?.kind === shown?.kind;
  }

  /** A penalty from just before the end cannot be confirmed any more. Losing a real one is worse than keeping a rare misread. */
  private unsettledScreenPenalties(): PitEvent[] {
    const events: PitEvent[] = [];
    let active = this.activeScreenPenalty;
    let steps = this.screenPenaltySteps;
    while (steps.length > 0) {
      const settled = settleScreenPenalty(steps, active);
      if (settled.event) events.push(settled.event);
      active = settled.penalty;
      steps = settled.rest;
    }
    return events;
  }

  private addF1(packet: TelemetryPacket, position: number | null, index: number): void {
    const f1 = packet.f1;
    if (!f1) return;
    const sessionType = knownSessionType(f1.sessionType);
    if (sessionType != null) {
      this.sessionType = sessionType;
      this.sessionTypes.set(sessionType.trim().toLowerCase(), sessionType);
    }
    const gridPosition = positive(f1.gridPosition);
    this.addF1Classification(packet, f1, position, gridPosition, index);
    this.liveGridPosition = gridPosition ?? this.liveGridPosition;

    const bestLap = positive(packet.BestLap);
    if (bestLap == null || !f1.grid) return;
    const gridBest = fastestGridLap(f1.grid);
    if (gridBest != null) this.isFastestLap = bestLap <= gridBest;
  }

  private addF1Classification(packet: TelemetryPacket, f1: F1ExtendedData, position: number | null, gridPosition: number | null, index: number): void {
    const classification = classifyF1Result(f1.resultStatus);
    if (!classification) return;
    const observedAt = packet.TimestampMS ?? packet.CurrentRaceTime * 1000;
    const source = f1.resultSource === "final-classification" ? "final-classification" : "lap-data";
    this.classificationClaims.push({
      classification, source,
      observedAt: Number.isFinite(observedAt) ? observedAt : index, sequence: index,
    });
    if (source === "lap-data") {
      this.liveClassifications.add(classification);
      this.liveClassification = classification;
      return;
    }
    this.finalClassifications.add(classification);
    this.finalClassification = classification;
    this.finalPosition = position;
    this.finalGridPosition = gridPosition;
    this.resultReason = f1.resultReason ?? null;
  }

  finish(): RaceSourceObservation {
    const f1 = this.gameId === "f1-2025";
    const classification = f1 ? this.finalClassification ?? this.liveClassification : null;
    const classificationSource = this.finalClassification ? "final-classification" : this.liveClassification ? "lap-data" : null;
    const finishingPosition = this.finalPosition ?? this.livePosition;
    const qualifyingPosition = this.finalGridPosition ?? this.liveGridPosition;
    const tyreStrategy = this.tyreStrategy;
    const fuelStrategy = this.fuelPerLap == null ? null : { fuelPerLap: this.fuelPerLap };
    const pitSignals = this.pitSignals;
    const penalties = [...this.penalties, ...this.unsettledScreenPenalties()];
    const fieldStatus: RaceResultEvidence["fieldStatus"] = {
      sessionType: status(this.sessionType != null, "direct"),
      classification: status(classification != null, classificationSource === "final-classification" ? "direct" : "simplified"),
      finishingPosition: status(finishingPosition != null, this.finalPosition != null ? "direct" : "simplified"),
      qualifyingPosition: status(qualifyingPosition != null, this.finalGridPosition != null ? "direct" : "simplified"),
      isPodium: "unavailable",
      isFastestLap: status(this.isFastestLap != null, "derived"),
      pitEvents: status(pitSignals != null, "derived"),
      tyreStrategy: status(tyreStrategy != null, "simplified"),
      fuelStrategy: status(fuelStrategy != null, "simplified"),
    };
    const lapPositions = [...this.lapPositions.entries()].sort(([a], [b]) => a - b);
    const changes = [];
    let previousPosition: number | null = null;
    for (const [lapNumber, position] of lapPositions) {
      if (previousPosition != null && position !== previousPosition) {
        changes.push({
          eventType: "position-change" as const, sequence: 100000 + lapNumber,
          lapNumber, elapsedSeconds: null, durationSeconds: null, service: "unknown" as const,
          tyreChange: null, fuelAdded: null, fuelBefore: null, fuelAfter: null,
          positionBefore: previousPosition, positionAfter: position,
          linkage: "linked" as const, source: { telemetry: "RacePosition", boundary: "lap-end" },
        });
      }
      previousPosition = position;
    }
    const positionChanges = changes.length ? changes : undefined;
    const conflicts: string[] = [];
    const classifications = this.finalClassifications.size ? this.finalClassifications : this.liveClassifications;
    if (f1 && classifications.size > 1) conflicts.push(`classification:${[...classifications].join("|")}`);
    if (f1 && this.sessionTypes.size > 1) conflicts.push(`session-type:${[...this.sessionTypes.values()].join("|")}`);
    const provenance = createRaceResultProvenance(this.gameId, {
      extractor: SOURCE_EXTRACTOR,
      fields: {
        sessionType: fieldStatus.sessionType === "direct" ? (f1 ? "f1.sessionType" : this.gameId === "lmu" ? "lmu.sessionType" : this.gameId === "acc" ? "acc.sessionType" : "acc.acEvo.sessionType") : null,
        classification: classification == null ? null : `f1.resultStatus:${classificationSource ?? "unknown"}`,
        finishingPosition: finishingPosition == null ? null : `TelemetryPacket.RacePosition:${this.finalPosition != null ? "final-classification" : f1 ? "lap-data" : "continuous"}`,
        qualifyingPosition: qualifyingPosition == null ? null : `f1.gridPosition:${this.finalGridPosition != null ? "final-classification" : "lap-data"}`,
        isFastestLap: this.isFastestLap == null ? null : "player-vs-f1.grid.bestLapTime",
        pitEvents: pitSignals ? `${this.gameId}-pit-transition` : null,
        positionChanges: positionChanges ? "TelemetryPacket.RacePosition at lap boundaries" : null,
        penalties: penalties.length ? `${this.gameId === "acc" ? "acc" : "screen"}.penalty transitions` : null,
        tyreStrategy: tyreStrategy == null ? null : "initial-compound-only",
        fuelStrategy: fuelStrategy == null ? null : "initial-acc.fuelPerLap-only",
        resultReason: this.resultReason == null ? null : "f1.finalClassification.resultReason",
      },
    });
    const claims: RaceResultClaimEvidence<ResultClassification>[] = this.classificationClaims.map((claim) => ({
      id: `classification:${claim.source}:${claim.sequence}`,
      claimId: "race-result.classification",
      entityId: `${this.gameId}:player`,
      validFrom: 0, validTo: Number.MAX_SAFE_INTEGER, value: claim.classification,
      authority: resolveRaceResultAuthorityFromSourceStatus(claim.source === "final-classification" ? "direct" : "simplified"),
      kind: "deterministic", confidence: claim.source === "final-classification" ? 1 : 0.7,
      observedAt: claim.observedAt, valid: true, applicable: true, validated: true, provenance,
    }));
    return {
      gameId: this.gameId, sessionType: this.sessionType, classification,
      finishingPosition, qualifyingPosition, isFastestLap: this.isFastestLap,
      fastestLapSource: f1 ? "f1-grid" : null, claims,
      pitEvents: pitSignals ? derivePitLedger(pitSignals).map((event, index) => ({ ...event, sequence: pitSignals[index].sequence ?? event.sequence })) : undefined,
      penalties, positionChanges, tyreStrategy, fuelStrategy, provenance,
      evidence: { fieldStatus, conflicts }, reasons: [],
    };
  }
}
function status(available: boolean, availableStatus: RaceResultSourceStatus): RaceResultSourceStatus {
  return available ? availableStatus : "unavailable";
}

export function extractRaceSource(gameId: GameId, packets: TelemetryPacket[]): RaceSourceObservation {
  const accumulator = new RaceSourceAccumulator(gameId);
  for (const packet of packets) accumulator.add(packet);
  return accumulator.finish();
}
