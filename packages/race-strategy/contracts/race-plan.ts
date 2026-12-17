import { z } from "zod";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { CompatibilityContextSchema, MetricRateSchema, StintSummarySchema } from "./strategy-schemas";
import type { StintSummary, StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import { OffPlanReasonSchema, PlanProjectionSchema, WetnessBucketSchema, type OffPlanReason, type PlanProjection, type WetnessBucket } from "./race-strategy-primitives";

const finite = z.number();
const fourCompounds = z.tuple([z.string().nullable(), z.string().nullable(), z.string().nullable(), z.string().nullable()]);
const nonemptyTrimmed = (max: number) => z.string().trim().min(1).max(max);

export const RacePlanWeatherSchema = z.enum(["any", "dry", "wet"]);
export type RacePlanWeather = z.infer<typeof RacePlanWeatherSchema>;
export const RacePlanWeatherCategorySchema = z.enum(["dry", "wet", "unknown"]);
export type RacePlanWeatherCategory = z.infer<typeof RacePlanWeatherCategorySchema>;

export const RacePlanBaselineSchema = z.object({
  gameId: GameIdSchema, carId: nonemptyTrimmed(200), trackId: nonemptyTrimmed(200), pi: finite.nullable(),
  fuelUnit: z.enum(["L", "tankFraction"]), compounds: fourCompounds, compatibility: CompatibilityContextSchema,
  fuel: MetricRateSchema, tires: z.tuple([MetricRateSchema, MetricRateSchema, MetricRateSchema, MetricRateSchema]),
  virtualEnergy: MetricRateSchema.optional(), averageLapSeconds: finite.nullable(), paceLaps: z.number().int().nonnegative(),
  weather: RacePlanWeatherCategorySchema, sources: z.array(StintSummarySchema).min(1).max(100),
}).strict();
export type RacePlanBaseline = z.infer<typeof RacePlanBaselineSchema>;
export const RacePlanGenerationMissingSchema = z.enum(["laps", "fuel", "tires", "energy", "pace", "weather", "compound", "pi"]);
export type RacePlanGenerationMissing = z.infer<typeof RacePlanGenerationMissingSchema>;
const lapCount = z.number().int().nonnegative();
export const RacePlanGenerationReadinessSchema = z.object({
  sessionsConsidered: lapCount, stintsConsidered: lapCount, completedLaps: lapCount, fuelLaps: lapCount, tireLaps: lapCount, paceLaps: lapCount,
  liveStintIncluded: z.boolean(),
  exclusions: z.array(z.object({ reason: z.string(), count: lapCount }).strict()),
  missing: z.array(RacePlanGenerationMissingSchema),
}).strict();
export type RacePlanGenerationReadiness = z.infer<typeof RacePlanGenerationReadinessSchema>;
export const RacePlanGenerationEvidenceResponseSchema = z.object({ baseline: RacePlanBaselineSchema.nullable(), readiness: RacePlanGenerationReadinessSchema }).strict();

export type RacePlanLength = { mode: "laps" } | { mode: "time"; durationSeconds: number; averageLapSeconds: number };

export function estimateRaceLaps(durationSeconds: number, averageLapSeconds: number): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 604800 ||
      !Number.isFinite(averageLapSeconds) || averageLapSeconds <= 0 || averageLapSeconds > 86400) return null;
  const laps = Math.ceil(durationSeconds / averageLapSeconds);
  return laps >= 1 && laps <= 10000 ? laps : null;
}

export const RacePlanGenerationSchema = z.object({
  fuelCapacity: finite.positive(),
  fuelReserve: finite.nonnegative(),
  energyReserveFraction: finite.min(0).lt(1),
  /** Extra headroom applied to planning rates; absent means none. */
  safetyMarginFraction: finite.min(0).max(0.5).optional(),
}).strict().superRefine((settings, context) => {
  if (settings.fuelReserve >= settings.fuelCapacity) {
    context.addIssue({ code: "custom", message: "Reserve must be below capacity", path: ["fuelReserve"] });
  }
});
export type RacePlanGeneration = z.infer<typeof RacePlanGenerationSchema>;
export const RacePlanRecalculationInputSchema = z.object({ generation: RacePlanGenerationSchema }).strict();

const RacePlanLengthSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("laps") }).strict(),
  z.object({
    mode: z.literal("time"),
    durationSeconds: finite.positive().max(604800),
    averageLapSeconds: finite.positive().max(86400),
  }).strict(),
]);

export const RacePlanStintInputSchema = z.object({
  endLap: z.number().int().min(1).max(10_000),
  startFuel: finite.nonnegative().nullable(),
  compounds: fourCompounds,
  sourceSessionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  sourceStintId: z.string().min(1).max(200).nullable(),
  sourceStints: z.array(z.object({ sessionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), stintId: z.string().min(1).max(200) }).strict()).min(1).max(100).optional(),
  /** False keeps the previous stint's tires at this stop; absent means fresh tires. Ignored on the first stint. */
  changeTires: z.boolean().optional(),
  expectedConditions: WetnessBucketSchema.optional(),
}).strict().superRefine((stint, context) => {
  if ((stint.sourceSessionId === null) !== (stint.sourceStintId === null)) {
    context.addIssue({ code: "custom", message: "Source session and stint must both be set or null", path: ["sourceStintId"] });
  }
  if (stint.sourceStints && (stint.sourceSessionId !== null || stint.sourceStintId !== null)) {
    context.addIssue({ code: "custom", message: "Multi-session and legacy sources are mutually exclusive", path: ["sourceStints"] });
  }
  if (stint.sourceStints && new Set(stint.sourceStints.map((source) => `${source.sessionId}:${source.stintId}`)).size !== stint.sourceStints.length) {
    context.addIssue({ code: "custom", message: "Source references must be unique", path: ["sourceStints"] });
  }
});

export type RacePlanStintInput = {
  endLap: number;
  startFuel: number | null;
  compounds: [string | null, string | null, string | null, string | null];
  sourceSessionId: number | null;
  sourceStintId: string | null;
  sourceStints?: { sessionId: number; stintId: string }[];
  changeTires?: boolean;
  expectedConditions?: WetnessBucket;
};

const racePlanFields = {
  name: nonemptyTrimmed(120),
  gameId: GameIdSchema,
  carId: nonemptyTrimmed(200),
  trackId: nonemptyTrimmed(200),
  pi: finite.nullable(),
  totalLaps: z.number().int().min(1).max(10_000),
  raceLength: RacePlanLengthSchema.default({ mode: "laps" }),
  weather: RacePlanWeatherSchema.default("any"),
  fuelUnit: z.enum(["L", "tankFraction"]),
  notes: z.string().max(4_000),
  generation: RacePlanGenerationSchema.nullable().default(null),
  minPitStops: z.number().int().min(0).max(10_000).optional(),
  maxPitStops: z.number().int().min(0).max(10_000).nullable().optional(),
  startingCompound: z.string().trim().min(1).max(64).optional(),
  stints: z.array(RacePlanStintInputSchema).min(1).max(100),
};

/** An in-progress planner draft: unnamed and with unordered stints allowed, identity still required. */
function checkPitStopLimits(plan: { minPitStops?: number; maxPitStops?: number | null }, context: z.RefinementCtx) {
  if (plan.minPitStops != null && plan.maxPitStops != null && plan.minPitStops > plan.maxPitStops) {
    context.addIssue({ code: "custom", message: "Minimum pit stops cannot exceed maximum pit stops", path: ["minPitStops"] });
  }
}

export const RacePlanDraftSchema = z.object({ ...racePlanFields, name: z.string().max(120) }).strict().superRefine(checkPitStopLimits);

export const RacePlanInputSchema = z.object(racePlanFields).strict().superRefine((plan, context) => {
  checkPitStopLimits(plan, context);
  if (plan.raceLength.mode === "time" &&
      estimateRaceLaps(plan.raceLength.durationSeconds, plan.raceLength.averageLapSeconds) !== plan.totalLaps) {
    context.addIssue({ code: "custom", message: "Timed race laps must match duration and average lap time", path: ["totalLaps"] });
  }
  if (plan.fuelUnit === "tankFraction") {
    if (plan.generation && plan.generation.fuelCapacity > 1) {
      context.addIssue({ code: "custom", message: "Tank fraction capacity must be at most 1", path: ["generation", "fuelCapacity"] });
    }
    plan.stints.forEach((stint, index) => {
      if (stint.startFuel !== null && stint.startFuel > 1) {
        context.addIssue({ code: "custom", message: "Tank fraction must be at most 1", path: ["stints", index, "startFuel"] });
      }
    });
  }
  let previous = 0;
  plan.stints.forEach((stint, index) => {
    if (stint.endLap <= previous) context.addIssue({ code: "custom", message: "Stint end laps must increase strictly", path: ["stints", index, "endLap"] });
    previous = stint.endLap;
  });
  if (plan.stints.at(-1)?.endLap !== plan.totalLaps) {
    context.addIssue({ code: "custom", message: "Final stint must end at total laps", path: ["stints", plan.stints.length - 1, "endLap"] });
  }
});

export type RacePlanInput = {
  name: string;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
  totalLaps: number;
  raceLength?: RacePlanLength;
  weather?: RacePlanWeather;
  fuelUnit: StrategyFuelUnit;
  notes: string;
  generation?: RacePlanGeneration | null;
  minPitStops?: number;
  maxPitStops?: number | null;
  startingCompound?: string;
  stints: RacePlanStintInput[];
};

export const RacePlanStintSchema = RacePlanStintInputSchema.safeExtend({
  evidence: StintSummarySchema.nullable(),
  baseline: RacePlanBaselineSchema.nullable().optional(),
}).strict();
export type RacePlanStint = RacePlanStintInput & { evidence: StintSummary | null; baseline?: RacePlanBaseline | null };

const utcIsoDate = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/).refine((value) => Number.isFinite(Date.parse(value)));
export const RacePlanDerivedFromSchema = z.object({
  planId: z.string().min(1),
  sessionId: z.number().int().positive(),
  lap: z.number().int().nonnegative(),
  reason: OffPlanReasonSchema,
}).strict();
export type RacePlanDerivedFrom = z.infer<typeof RacePlanDerivedFromSchema>;
export const RacePlanOriginSchema = z.enum(["driver", "auto"]);
export type RacePlanOrigin = z.infer<typeof RacePlanOriginSchema>;
export const RacePlanSchema = RacePlanInputSchema.safeExtend({
  id: z.string().min(1),
  createdAt: utcIsoDate,
  updatedAt: utcIsoDate,
  stints: z.array(RacePlanStintSchema).min(1).max(100),
  projection: PlanProjectionSchema.nullable().optional(),
  derivedFrom: RacePlanDerivedFromSchema.nullable().optional(),
  origin: RacePlanOriginSchema.optional(),
}).strict();
export type RacePlan = Omit<RacePlanInput, "stints"> & {
  id: string;
  createdAt: string;
  updatedAt: string;
  stints: RacePlanStint[];
  projection?: PlanProjection | null;
  derivedFrom?: { planId: string; sessionId: number; lap: number; reason: OffPlanReason } | null;
  /** Absent means "driver". Only the server creates "auto" plans. */
  origin?: RacePlanOrigin;
};

export const RacePlanComboSchema = z.object({
  gameId: GameIdSchema,
  carId: nonemptyTrimmed(200),
  trackId: nonemptyTrimmed(200),
}).strict();
export type RacePlanCombo = z.infer<typeof RacePlanComboSchema>;
export const SetActiveRacePlanInputSchema = RacePlanComboSchema.extend({
  planId: nonemptyTrimmed(200).nullable(),
}).strict();
export type SetActiveRacePlanInput = z.infer<typeof SetActiveRacePlanInputSchema>;
export const ActiveRacePlansResponseSchema = z.object({ plans: z.array(RacePlanSchema) }).strict();
export const RacePlansResponseSchema = z.object({ plans: z.array(RacePlanSchema) }).strict();
export const ActiveRacePlanResponseSchema = z.object({ plan: RacePlanSchema.nullable() }).strict();
export interface SessionRaceStrategy { plan: RacePlan; driverKey: string }
export const SessionRaceStrategySchema: z.ZodType<SessionRaceStrategy> = z.object({ plan: RacePlanSchema, driverKey: z.string().min(1) }).strict();
export const SessionRaceStrategyResponseSchema: z.ZodType<{ strategy: SessionRaceStrategy | null }> = z.object({ strategy: SessionRaceStrategySchema.nullable() }).strict();
export const RacePlanRecalculationResponseSchema = z.object({
  draft: RacePlanInputSchema,
  sources: z.array(StintSummarySchema),
}).strict();

export const RacePlanSummarySchema = z.object({
  id: z.string().min(1),
  name: nonemptyTrimmed(120),
  gameId: GameIdSchema,
  carId: nonemptyTrimmed(200),
  trackId: nonemptyTrimmed(200),
  pi: finite.nullable(),
  totalLaps: z.number().int().min(1).max(10_000),
  stintCount: z.number().int().min(1).max(100),
  weather: RacePlanWeatherSchema,
  createdAt: utcIsoDate,
  updatedAt: utcIsoDate,
  derivedFrom: RacePlanDerivedFromSchema.nullable().optional(),
}).strict();
export type RacePlanSummary = z.infer<typeof RacePlanSummarySchema>;
export const RacePlanSummariesResponseSchema = z.object({ plans: z.array(RacePlanSummarySchema) }).strict();

/** Broadcast after any saved-plan or active-plan mutation commits. */
export interface RacePlansUpdatedMessage { type: "race-plans-updated"; gameId: GameId }
