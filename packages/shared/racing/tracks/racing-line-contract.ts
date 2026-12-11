import { z } from "zod";

/** Wire schemas for docs/plans/personal-racing-line-contract.md. SI units throughout. */

/** Every game whose telemetry carries world positions; iRacing reports lap distance only. */
export const RACING_LINE_GAMES = ["acc", "ac-evo", "fm-2023", "f1-2025", "ams2", "lmu"] as const;

export const RacingLineQuerySchema = z.object({
  trackId: z.string().min(1),
  carId: z.string().min(1),
});

export const LapRacingLineParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const RacingLinePhaseSchema = z.enum(["brake", "corner", "throttle", "full"]);

export const GeneratedLineSchema = z.object({
  points: z.array(z.tuple([z.number(), z.number()])),
  distance: z.array(z.number()),
  speed: z.array(z.number()),
  phase: z.array(RacingLinePhaseSchema),
  length: z.number(),
});

export const CornerTargetSchema = z.object({
  index: z.number().int().positive(),
  segmentKey: z.string().nullable(),
  brakeAt: z.number(),
  apexAt: z.number(),
  fullThrottleAt: z.number(),
  entrySpeed: z.number(),
  apexSpeed: z.number(),
});

export const EnvelopeSourceSchema = z.enum(["saturated", "demonstrated"]);

export const GripEnvelopeBinSchema = z.object({
  speed: z.number(),
  samples: z.number().int().nonnegative(),
  lateral: z.number().optional(),
  lateralSource: EnvelopeSourceSchema.optional(),
  braking: z.number().optional(),
  brakingSource: EnvelopeSourceSchema.optional(),
  drive: z.number().optional(),
  combined: z.number().optional(),
});

export const GripEnvelopeSchema = z.object({
  binWidth: z.number(),
  bins: z.array(GripEnvelopeBinSchema),
  topSpeed: z.number(),
});

export const RacingLineBasisSchema = z.object({
  lapIds: z.array(z.number().int().positive()),
  lapSetHash: z.string(),
  algorithmVersion: z.number().int(),
  computedAt: z.string(),
});

export const InsufficientDataReasonSchema = z.enum(["too-few-laps", "no-saturated-lateral", "no-saturated-braking", "no-drive"]);
export const RacingLineUnavailableReasonSchema = z.enum(["unsupported-game", "no-track-boundaries", "coordinate-mismatch"]);

const ComputingSchema = z.object({ status: z.literal("computing"), retryAfterMs: z.number().int().positive() });
const InsufficientDataSchema = z.object({ status: z.literal("insufficient-data"), reason: InsufficientDataReasonSchema, envelope: GripEnvelopeSchema.optional() });
const UnavailableSchema = z.object({ status: z.literal("unavailable"), reason: RacingLineUnavailableReasonSchema });

export const PersonalRacingLineSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    line: GeneratedLineSchema,
    corners: z.array(CornerTargetSchema),
    envelope: GripEnvelopeSchema,
    predictedLapTime: z.number(),
    basis: RacingLineBasisSchema,
  }),
  ComputingSchema,
  InsufficientDataSchema,
  UnavailableSchema,
]);

export const WheelsOutSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);

export const LapCornerComparisonSchema = z.object({
  index: z.number().int().positive(),
  brakeAt: z.number().nullable(),
  apexSpeed: z.number().nullable(),
  fullThrottleAt: z.number().nullable(),
  brakeDelta: z.number().nullable(),
  apexSpeedDelta: z.number().nullable(),
  fullThrottleDelta: z.number().nullable(),
  timeDelta: z.number().nullable(),
  wheelsOut: WheelsOutSchema,
});

export const LapExcursionSchema = z.object({
  startDistance: z.number(),
  endDistance: z.number(),
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().nonnegative(),
  maxWheelsOut: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
});

export const LapRacingLineComparisonSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    basisLapSetHash: z.string(),
    offset: z.object({ median: z.number(), p95: z.number() }),
    distance: z.array(z.number()),
    corners: z.array(LapCornerComparisonSchema),
    excursions: z.array(LapExcursionSchema),
  }),
  ComputingSchema,
  InsufficientDataSchema,
  UnavailableSchema,
]);

export type RacingLinePhase = z.infer<typeof RacingLinePhaseSchema>;
export type GeneratedLine = z.infer<typeof GeneratedLineSchema>;
export type CornerTarget = z.infer<typeof CornerTargetSchema>;
export type GripEnvelope = z.infer<typeof GripEnvelopeSchema>;
export type GripEnvelopeBin = z.infer<typeof GripEnvelopeBinSchema>;
export type PersonalRacingLine = z.infer<typeof PersonalRacingLineSchema>;
export type LapCornerComparison = z.infer<typeof LapCornerComparisonSchema>;
export type LapExcursion = z.infer<typeof LapExcursionSchema>;
export type LapRacingLineComparison = z.infer<typeof LapRacingLineComparisonSchema>;
