import { z } from "zod";

export type WetnessBucket = "dry" | "damp" | "wet" | "very-wet" | "unknown";
export const WetnessBucketSchema = z.enum(["dry", "damp", "wet", "very-wet", "unknown"]);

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
