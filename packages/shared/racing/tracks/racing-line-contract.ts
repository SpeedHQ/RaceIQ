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
  /** Cornering limit the speed profile used at the apex speed, m/s². */
  apexLateral: z.number(),
  /** Braking limit the speed profile used at the entry speed, m/s². */
  entryBraking: z.number(),
  /** `low` when the basis laps do not back the target: no repeated pass, or the driver was already faster there than the model. */
  confidence: z.enum(["high", "low"]).optional(),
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
  /** Lateral slip angle (degrees) past which cornering samples count as at the limit; absent when the game reports no slip angle in radians. */
  lateralSlipKnee: z.number().optional(),
  topSpeed: z.number(),
});

/** Effective limit at one envelope speed: what the speed profile actually used there, m/s². */
export const GeneratorLimitSchema = z.object({
  speed: z.number(),
  lateral: z.number(),
  braking: z.number(),
  drive: z.number(),
});

/** Every input the generator applied beyond the track geometry. */
export const RacingLineGeneratorSchema = z.object({
  limits: z.array(GeneratorLimitSchema),
  /** Clearance kept from each track edge, m. */
  margin: z.number(),
  /** Distance between solver stations, m. */
  spacing: z.number(),
  frames: z.object({ used: z.number().int().nonnegative(), offTrack: z.number().int().nonnegative() }),
});

/** Which laps the limits were fitted from: the assigned tune, one recorded game setup, or every setup run in the car. */
export const RacingLineBasisScopeSchema = z.enum(["tune", "setup", "car"]);

export const RacingLineBasisSchema = z.object({
  scope: RacingLineBasisScopeSchema.optional(),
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
    generator: RacingLineGeneratorSchema,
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
export type RacingLineBasisScope = z.infer<typeof RacingLineBasisScopeSchema>;
export type GeneratedLine = z.infer<typeof GeneratedLineSchema>;
export type CornerTarget = z.infer<typeof CornerTargetSchema>;
export type GripEnvelope = z.infer<typeof GripEnvelopeSchema>;
export type GripEnvelopeBin = z.infer<typeof GripEnvelopeBinSchema>;
export type GeneratorLimit = z.infer<typeof GeneratorLimitSchema>;
export type RacingLineGenerator = z.infer<typeof RacingLineGeneratorSchema>;
export type PersonalRacingLine = z.infer<typeof PersonalRacingLineSchema>;
export type LapCornerComparison = z.infer<typeof LapCornerComparisonSchema>;
export type LapExcursion = z.infer<typeof LapExcursionSchema>;
export type LapRacingLineComparison = z.infer<typeof LapRacingLineComparisonSchema>;
