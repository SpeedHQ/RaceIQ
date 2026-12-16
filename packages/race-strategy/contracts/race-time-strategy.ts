import { z } from "zod";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { FourWheels, StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan, RacePlanStintInput } from "./race-plan";

export type WetnessBucket = "dry" | "damp" | "wet" | "very-wet" | "unknown";
export const WetnessBucketSchema = z.enum(["dry", "damp", "wet", "very-wet", "unknown"]);

export interface ForecastSample {
  minutesFromNow: number;
  wetness: WetnessBucket;
}
export const ForecastSampleSchema: z.ZodType<ForecastSample> = z.object({
  minutesFromNow: z.number(),
  wetness: WetnessBucketSchema,
}).strict();

export interface LapConditions {
  lapId: number;
  sessionId: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
  lapSeconds: number;
  valid: boolean;
  classification: LapClassification | null;
  compounds: FourWheels<string | null>;
  wetness: WetnessBucket;
  fuelStart: number | null;
  fuelEnd: number | null;
  fuelUnit: StrategyFuelUnit;
  wearStart: FourWheels<number | null>;
  wearEnd: FourWheels<number | null>;
  recordedAt: string;
}

export interface PaceCell {
  compound: string | null;
  wetness: WetnessBucket;
  baseLapSeconds: number;
  wearSlope: number | null;
  fuelSlope: number | null;
  laps: number;
  validLaps: number;
  standardError: number;
  confidence: "measured" | "low";
}

export interface PitTimeModel {
  inLapLossSeconds: number;
  outLapLossSeconds: number;
  laneLossSeconds: number;
  serviceBaseSeconds: number;
  fuelSecondsPerUnit: number;
  tyreChangeSeconds: number;
  energySecondsPerFraction: number;
  serviceComposition: "sum" | "max";
  standardError: number;
  stops: number;
  source: "measured" | "settings";
}

export interface PaceEvidence {
  cells: PaceCell[];
  pitTime: PitTimeModel;
  asOf: string;
  backfill: { pending: number; done: boolean };
}

export type OffPlanReason = "early-stop" | "late-stop" | "skipped-stop" | "extra-stop" | "tyres" | "infeasible";
export const OffPlanReasonSchema = z.enum(["early-stop", "late-stop", "skipped-stop", "extra-stop", "tyres", "infeasible"]);

export interface PlanProjection {
  raceSeconds: number | null;
  laps: number;
  stops: number;
  pitSeconds: number;
  marginSeconds: number;
  confidence: "measured" | "low";
  basis: "race-time" | "fewest-stops";
}
export const PlanProjectionSchema: z.ZodType<PlanProjection> = z.object({
  raceSeconds: z.number().nullable(),
  laps: z.number().int().nonnegative(),
  stops: z.number().int().nonnegative(),
  pitSeconds: z.number(),
  marginSeconds: z.number(),
  confidence: z.enum(["measured", "low"]),
  basis: z.enum(["race-time", "fewest-stops"]),
}).strict();

export interface RankedPlan {
  stints: RacePlanStintInput[];
  conditionsSource: ("forecast" | "driver" | "default")[];
  projection: PlanProjection;
  deltaSeconds: number;
  label: string;
  tags: ("recommended" | "fastest" | "fewest-stops")[];
  stopWindows: { earliest: number; ideal: number; latest: number }[];
  repairAtStop: boolean[];
}

export interface TyreVerdict {
  change: "match" | "off-plan" | "not-checked";
  compound: "match" | "off-plan" | "not-checked";
}

export interface PitStopMeasurement {
  referenceLapSeconds: number;
  inLapSeconds: number;
  outLapSeconds: number;
  inLapLossSeconds: number;
  outLapLossSeconds: number;
  stationarySeconds: number;
  stationaryIn: "in-lap" | "out-lap";
  totalLossSeconds: number;
  referenceSource: "stint-median" | "pace-model";
}

export interface PitStopRecord {
  ordinal: number;
  lap: number;
  planStintIndex: number;
  service: {
    fuelAdded: number | null;
    tyresChanged: FourWheels<boolean | null>;
    energyAdded: number | null;
  };
  fittedCompounds: FourWheels<string | null>;
  tyreVerdict: FourWheels<TyreVerdict>;
  plannedLap: number | null;
  measured: PitStopMeasurement | null;
}

export interface PitLaneEntry {
  lap: number;
  kind: "pit-stop" | "drive-through" | "stop-go";
  stationarySeconds: number;
  lossSeconds: number | null;
  stopOrdinal: number | null;
}

export interface RacePlanExecution {
  sessionId: number;
  planId: string;
  originalPlanId: string;
  replacement: { planId: string; lap: number; reason: OffPlanReason } | null;
  planUpdatedAt: string;
  executionRevision: number;
  currentPlanStintIndex: number;
  stops: PitStopRecord[];
  active: "planned" | "re-anchored" | "recalculated";
  activeFeasible: boolean;
  stopLimitExceeded: boolean;
  pitLaneEntries: PitLaneEntry[];
  damage: DamageState | null;
  remainingStopLaps: number[];
  recalculated: RankedPlan | null;
  boxSuggestion: { lap: number; gainSeconds: number } | null;
}

export interface DamageState {
  damaged: boolean;
  sinceLap: number | null;
  channels: Record<string, number>;
  status: "none" | "measuring" | "measured";
  costSecondsPerLap: number | null;
  costStandardError: number | null;
  lapsMeasured: number;
  costToFlagSeconds: number | null;
  repairSeconds: number | null;
  repairSource: "sim" | "measured" | "settings" | null;
  advice: "carry" | "repair-at-next-stop" | "box-to-repair" | null;
}

export interface RaceStrategySnapshot {
  sessionId: number;
  generatedAt: string;
  lap: number;
  revision: number;
  current: {
    fuel: number | null;
    wear: FourWheels<number | null>;
    fittedCompounds: FourWheels<string | null>;
    tyreAgeLaps: FourWheels<number | null>;
    wetness: WetnessBucket;
  };
  plan: RacePlan | null;
  execution: RacePlanExecution | null;
  options: RankedPlan[];
  limits: { minPitStops: number; maxPitStops: number | null; stopsMade: number };
  pitStops: PitStopRecord[];
  pitLaneEntries: PitLaneEntry[];
  damage: DamageState | null;
  paceEvidence: PaceEvidence;
  events: StrategyEvent[];
}

export type StrategyEventType =
  | "pit-stop"
  | "drive-through"
  | "stop-go"
  | "off-plan"
  | "replacement-plan-created"
  | "replacement-plan-updated"
  | "no-feasible-plan"
  | "faster-plan-offered"
  | "faster-plan-withdrawn"
  | "box-suggestion"
  | "plan-adopted"
  | "plan-switched"
  | "stop-limit-exceeded"
  | "damage-detected"
  | "damage-measured"
  | "repair-advice"
  | "damage-repaired"
  | "conditions-changed"
  | "forecast-changed";

export interface StrategyEvent {
  id: number;
  sessionId: number;
  lap: number;
  at: string;
  eventKey: StrategyEventType;
  severity: "critical" | "warning" | "info";
  payload: Record<string, string | number | boolean | null>;
}
