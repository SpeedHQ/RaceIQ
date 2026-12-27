import { z } from "zod";
import { RacePlanGenerationMissingSchema, type RacePlanGenerationMissing } from "./race-plan";

/** Measured fuel and tyre laps at which an automatic plan stops regenerating each lap. */
export const AUTO_PLAN_LOCK_LAPS = 3;

export const AutoRacePlanStateSchema = z.enum(["disabled", "unavailable", "waiting", "provisional", "locked", "kept", "replaced", "failed"]);
export type AutoRacePlanState = z.infer<typeof AutoRacePlanStateSchema>;

export const AutoRacePlanReasonSchema = z.enum([
  "game",
  "not-race",
  "race-length",
  "capacity",
  "evidence",
  "invalid-pit-stop-limits",
  "limit-cannot-be-met",
  "no-feasible-plan",
]);
export type AutoRacePlanReason = z.infer<typeof AutoRacePlanReasonSchema>;

export interface AutoRacePlanStatus {
  state: AutoRacePlanState;
  reason: AutoRacePlanReason | null;
  missing: RacePlanGenerationMissing[];
  measuredLaps: { fuel: number; tires: number };
  lockAtMeasuredLaps: number;
  planId: string | null;
  generatedLap: number | null;
}

export const AutoRacePlanStatusSchema: z.ZodType<AutoRacePlanStatus> = z.object({
  state: AutoRacePlanStateSchema,
  reason: AutoRacePlanReasonSchema.nullable(),
  missing: z.array(RacePlanGenerationMissingSchema),
  measuredLaps: z.object({ fuel: z.number().int().nonnegative(), tires: z.number().int().nonnegative() }).strict(),
  lockAtMeasuredLaps: z.number().int().positive(),
  planId: z.string().min(1).nullable(),
  generatedLap: z.number().int().nonnegative().nullable(),
}).strict();

export const KeepRacePlanRequestSchema = z.object({ activate: z.boolean() }).strict();
export type KeepRacePlanRequest = z.infer<typeof KeepRacePlanRequestSchema>;

/** Fuel reserve and safety margin shared by the quick race plan dialog and automatic plan generation. */
export const QUICK_PLAN_DEFAULTS = {
  fuelReserve: 0,
  energyReservePercent: 0,
  safetyMarginPercent: 3,
} as const;
