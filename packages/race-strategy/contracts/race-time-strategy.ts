import { z } from "zod";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { FourWheels, StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import { RacePlanSchema, RacePlanStintInputSchema, type RacePlan, type RacePlanStintInput } from "./race-plan";
import { AutoRacePlanStatusSchema, type AutoRacePlanStatus } from "./auto-race-plan";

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
  penaltySeconds?: number | null;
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
  /** Finish lap implied by the live session clock; null for lap-based plans or without a live time estimate. */
  liveFinishLap: number | null;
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
  /** Null when the snapshot has no live session to evaluate. */
  autoPlan: AutoRacePlanStatus | null;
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
  | "forecast-changed"
  | "auto-plan-ready"
  | "strategy-pending";

export interface StrategyEvent {
  id: number;
  sessionId: number;
  lap: number;
  at: string;
  eventKey: StrategyEventType;
  severity: "critical" | "warning" | "info";
  payload: Record<string, string | number | boolean | null>;
}

export interface StrategyEventPayload {
  severity: StrategyEvent["severity"];
  payload: StrategyEvent["payload"];
}

export function toStrategyEvent(event: {
  id: string;
  type: string;
  sessionId: number | null;
  lap: number | null;
  createdAt: string;
  payload: unknown;
}): StrategyEvent {
  const body = event.payload as StrategyEventPayload;
  return {
    id: Number(event.id),
    sessionId: event.sessionId ?? 0,
    lap: event.lap ?? 0,
    at: event.createdAt,
    eventKey: event.type as StrategyEventType,
    severity: body.severity,
    payload: body.payload,
  };
}

const four = <T extends z.ZodTypeAny>(schema: T) => z.tuple([schema, schema, schema, schema]);

export const PaceCellSchema: z.ZodType<PaceCell> = z.object({
  compound: z.string().nullable(),
  wetness: WetnessBucketSchema,
  baseLapSeconds: z.number().finite(),
  wearSlope: z.number().finite().nullable(),
  fuelSlope: z.number().finite().nullable(),
  laps: z.number().int().nonnegative(),
  validLaps: z.number().int().nonnegative(),
  standardError: z.number().finite().nonnegative(),
  confidence: z.enum(["measured", "low"]),
}).strict();

export const PitTimeModelSchema: z.ZodType<PitTimeModel> = z.object({
  inLapLossSeconds: z.number().finite(),
  outLapLossSeconds: z.number().finite(),
  laneLossSeconds: z.number().finite(),
  serviceBaseSeconds: z.number().finite(),
  fuelSecondsPerUnit: z.number().finite(),
  tyreChangeSeconds: z.number().finite(),
  energySecondsPerFraction: z.number().finite(),
  serviceComposition: z.enum(["sum", "max"]),
  standardError: z.number().finite(),
  stops: z.number().int().nonnegative(),
  source: z.enum(["measured", "settings"]),
}).strict();

export const PaceEvidenceSchema: z.ZodType<PaceEvidence> = z.object({
  cells: z.array(PaceCellSchema).max(400),
  pitTime: PitTimeModelSchema,
  asOf: z.string(),
  backfill: z.object({ pending: z.number().int().nonnegative(), done: z.boolean() }).strict(),
}).strict();

export const RankedPlanSchema = z.object({
  stints: z.array(RacePlanStintInputSchema).min(1).max(100),
  conditionsSource: z.array(z.enum(["forecast", "driver", "default"])),
  projection: PlanProjectionSchema,
  deltaSeconds: z.number().finite(),
  label: z.string(),
  tags: z.array(z.enum(["recommended", "fastest", "fewest-stops"])),
  stopWindows: z.array(z.object({ earliest: z.number().int(), ideal: z.number().int(), latest: z.number().int() }).strict()),
  repairAtStop: z.array(z.boolean()),
}).strict().superRefine((plan, context) => {
  if (plan.conditionsSource.length !== plan.stints.length) {
    context.addIssue({ code: "custom", message: "conditionsSource must match stints", path: ["conditionsSource"] });
  }
}) satisfies z.ZodType<RankedPlan>;

export const TyreVerdictSchema: z.ZodType<TyreVerdict> = z.object({
  change: z.enum(["match", "off-plan", "not-checked"]),
  compound: z.enum(["match", "off-plan", "not-checked"]),
}).strict();

export const PitStopMeasurementSchema: z.ZodType<PitStopMeasurement> = z.object({
  referenceLapSeconds: z.number().finite(),
  inLapSeconds: z.number().finite(),
  outLapSeconds: z.number().finite(),
  inLapLossSeconds: z.number().finite(),
  outLapLossSeconds: z.number().finite(),
  stationarySeconds: z.number().finite(),
  stationaryIn: z.enum(["in-lap", "out-lap"]),
  totalLossSeconds: z.number().finite(),
  referenceSource: z.enum(["stint-median", "pace-model"]),
}).strict();

export const PitStopRecordSchema: z.ZodType<PitStopRecord> = z.object({
  ordinal: z.number().int(),
  lap: z.number().int(),
  planStintIndex: z.number().int(),
  service: z.object({
    fuelAdded: z.number().finite().nullable(),
    tyresChanged: four(z.boolean().nullable()),
    energyAdded: z.number().finite().nullable(),
  }).strict(),
  fittedCompounds: four(z.string().nullable()),
  tyreVerdict: four(TyreVerdictSchema),
  plannedLap: z.number().int().nullable(),
  measured: PitStopMeasurementSchema.nullable(),
}).strict();

export const PitLaneEntrySchema: z.ZodType<PitLaneEntry> = z.object({
  lap: z.number().int(),
  kind: z.enum(["pit-stop", "drive-through", "stop-go"]),
  stationarySeconds: z.number().finite(),
  lossSeconds: z.number().finite().nullable(),
  stopOrdinal: z.number().int().nullable(),
  penaltySeconds: z.number().finite().nullable().optional(),
}).strict();

export const DamageStateSchema: z.ZodType<DamageState> = z.object({
  damaged: z.boolean(),
  sinceLap: z.number().int().nullable(),
  channels: z.record(z.string(), z.number()),
  status: z.enum(["none", "measuring", "measured"]),
  costSecondsPerLap: z.number().finite().nullable(),
  costStandardError: z.number().finite().nullable(),
  lapsMeasured: z.number().int(),
  costToFlagSeconds: z.number().finite().nullable(),
  repairSeconds: z.number().finite().nullable(),
  repairSource: z.enum(["sim", "measured", "settings"]).nullable(),
  advice: z.enum(["carry", "repair-at-next-stop", "box-to-repair"]).nullable(),
}).strict();

type StopLapsSource = Pick<RacePlanExecution, "remainingStopLaps" | "liveFinishLap">;

export function upcomingStopLaps(execution: StopLapsSource): number[];
export function upcomingStopLaps(execution: StopLapsSource | null | undefined): number[] | undefined;
export function upcomingStopLaps(execution: StopLapsSource | null | undefined): number[] | undefined {
  if (!execution) return undefined;
  const finish = execution.liveFinishLap;
  return finish == null ? execution.remainingStopLaps : execution.remainingStopLaps.filter((lap) => lap < finish);
}

export const RacePlanExecutionSchema: z.ZodType<RacePlanExecution> = z.object({
  sessionId: z.number().int(),
  planId: z.string().min(1),
  originalPlanId: z.string().min(1),
  replacement: z.object({
    planId: z.string().min(1),
    lap: z.number().int(),
    reason: OffPlanReasonSchema,
  }).strict().nullable(),
  planUpdatedAt: z.string(),
  executionRevision: z.number().int(),
  currentPlanStintIndex: z.number().int(),
  stops: z.array(PitStopRecordSchema),
  active: z.enum(["planned", "re-anchored", "recalculated"]),
  activeFeasible: z.boolean(),
  stopLimitExceeded: z.boolean(),
  pitLaneEntries: z.array(PitLaneEntrySchema),
  damage: DamageStateSchema.nullable(),
  remainingStopLaps: z.array(z.number().int()),
  liveFinishLap: z.number().int().nullable(),
  recalculated: RankedPlanSchema.nullable(),
  boxSuggestion: z.object({ lap: z.number().int(), gainSeconds: z.number().finite() }).strict().nullable(),
}).strict();

export const StrategyEventTypeSchema: z.ZodType<StrategyEventType> = z.enum([
  "pit-stop", "drive-through", "stop-go", "off-plan", "replacement-plan-created", "replacement-plan-updated",
  "no-feasible-plan", "faster-plan-offered", "faster-plan-withdrawn", "box-suggestion", "plan-adopted",
  "plan-switched", "stop-limit-exceeded", "damage-detected", "damage-measured", "repair-advice",
  "damage-repaired", "conditions-changed", "forecast-changed", "auto-plan-ready", "strategy-pending",
]);

export const StrategyEventSchema: z.ZodType<StrategyEvent> = z.object({
  id: z.number().int(),
  sessionId: z.number().int(),
  lap: z.number().int(),
  at: z.string(),
  eventKey: StrategyEventTypeSchema,
  severity: z.enum(["critical", "warning", "info"]),
  payload: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
}).strict();

export const RaceStrategySnapshotSchema: z.ZodType<RaceStrategySnapshot> = z.object({
  sessionId: z.number().int(),
  generatedAt: z.string(),
  lap: z.number().int(),
  revision: z.number().int(),
  current: z.object({
    fuel: z.number().finite().nullable(),
    wear: four(z.number().finite().nullable()),
    fittedCompounds: four(z.string().nullable()),
    tyreAgeLaps: four(z.number().finite().nullable()),
    wetness: WetnessBucketSchema,
  }).strict(),
  plan: RacePlanSchema.nullable(),
  execution: RacePlanExecutionSchema.nullable(),
  options: z.array(RankedPlanSchema),
  limits: z.object({ minPitStops: z.number().int(), maxPitStops: z.number().int().nullable(), stopsMade: z.number().int() }).strict(),
  pitStops: z.array(PitStopRecordSchema),
  pitLaneEntries: z.array(PitLaneEntrySchema),
  damage: DamageStateSchema.nullable(),
  paceEvidence: PaceEvidenceSchema,
  autoPlan: AutoRacePlanStatusSchema.nullable(),
}).strict();

export interface RaceStrategySnapshotMessage {
  type: "race-strategy-snapshot";
  snapshot: RaceStrategySnapshot;
}

export const RaceStrategySnapshotMessageSchema: z.ZodType<RaceStrategySnapshotMessage> = z.object({
  type: z.literal("race-strategy-snapshot"),
  snapshot: RaceStrategySnapshotSchema,
}).strict();
