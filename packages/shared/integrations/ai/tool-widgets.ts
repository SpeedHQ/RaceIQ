import { z } from "zod";

/**
 * Displayable results of the chat tools that have a card in the reply. Each
 * schema covers only the success a card can show; every other result keeps the
 * plain tool row. Lap deltas are seconds, subject lap minus reference lap:
 * negative means the subject lap was faster.
 */
const lapRefSchema = z.object({ lapId: z.number(), lapNumber: z.number(), lapTime: z.number() });

const compareLapsWidgetSchema = z.object({
  ok: z.literal(true),
  lapA: lapRefSchema,
  lapB: lapRefSchema,
  timeDeltaSec: z.number(),
  /** A corner without samples in either lap comes back as 0/0/0. */
  corners: z.array(z.object({ label: z.string(), deltaSeconds: z.number(), timeA: z.number(), timeB: z.number() })).min(1),
});

const compareAnalysisWidgetSchema = z.object({
  available: z.literal(true),
  lapAId: z.number(),
  lapBId: z.number(),
  analysis: z.object({ segments: z.array(z.object({ name: z.string(), deltaSeconds: z.number().optional() })).min(1) }),
});

const segmentGapsWidgetSchema = z.object({
  available: z.literal(true),
  targetLap: z.number(),
  referenceLap: z.number(),
  practiceComparison: z.boolean(),
  segments: z.array(z.object({ name: z.string(), targetMinusReferenceSeconds: z.number().nullable() })).min(1),
});

const setupChangeSchema = z.object({
  component: z.string(),
  from: z.number(),
  to: z.number(),
  /** Both null when the game exposes no range. */
  min: z.number().nullable(),
  max: z.number().nullable(),
});
const setupScaleSchema = z.enum(["native", "clicks"]);

const previewChangeWidgetSchema = setupChangeSchema.extend({
  ok: z.literal(true),
  noop: z.literal(false),
  scale: setupScaleSchema,
});

const applyChangesWidgetSchema = z.object({
  ok: z.literal(true),
  version: z.number(),
  label: z.string(),
  fileName: z.string(),
  fileWritten: z.boolean(),
  scale: setupScaleSchema,
  applied: z.array(setupChangeSchema).min(1),
  skipped: z.array(z.object({ component: z.string(), reason: z.string() })),
});

const instructionBase = z.object({
  targetLap: z.number(),
  referenceLap: z.number(),
  metres: z.number(),
  phase: z.enum(["entry", "apex", "exit"]),
  targetLapDistanceM: z.number(),
});
const cornerInstructionSchema = z.discriminatedUnion("measurement", [
  instructionBase.extend({
    measurement: z.literal("first-brake-application"),
    directionToTryOnTarget: z.enum(["earlier", "later"]),
    testBrakeOnDistanceM: z.number(),
  }),
  instructionBase.extend({
    measurement: z.literal("driven-line-offset"),
    directionToTryOnTarget: z.enum(["wider", "tighter"]),
  }),
]);

const cornerActionWidgetSchema = z.array(z.object({
  name: z.string(),
  targetSeconds: z.number().nullable(),
  referenceSeconds: z.number().nullable(),
  referenceLap: z.number().nullable(),
  quickerBySeconds: z.number().nullable(),
  instruction: cornerInstructionSchema.nullable(),
})).refine((rows) => rows.some((row) => row.instruction !== null), "At least one corner needs an instruction");

const drillWidgetSchema = z.object({
  ok: z.literal(true),
  version: z.number(),
  label: z.string(),
  title: z.string(),
  instruction: z.string(),
  corners: z.array(z.string()),
});

const setupValuesSchema = z.record(z.string(), z.number());
const setupCatalogWidgetSchema = z.object({
  available: z.literal(true),
  lapId: z.number(),
  trackName: z.string().optional(),
  currentSetup: setupValuesSchema,
  references: z.array(z.object({
    rank: z.number(),
    lapTime: z.string(),
    team: z.string(),
    author: z.string(),
    weather: z.string(),
    inputDevice: z.string(),
    setup: setupValuesSchema,
    /** Reference minus current, only for fields that differ. */
    delta: setupValuesSchema,
  })).min(1),
});

/** Keyed by the tool names the client receives. */
export const TOOL_WIDGET_SCHEMAS = {
  compare_laps: compareLapsWidgetSchema,
  get_compare_analysis: compareAnalysisWidgetSchema,
  get_segment_gaps: segmentGapsWidgetSchema,
  preview_change: previewChangeWidgetSchema,
  apply_changes: applyChangesWidgetSchema,
  select_corner_action: cornerActionWidgetSchema,
  record_drill: drillWidgetSchema,
  compare_f1_setup_to_catalog: setupCatalogWidgetSchema,
} as const;

export type ToolWidgetName = keyof typeof TOOL_WIDGET_SCHEMAS;
export type ToolWidgetData<Name extends ToolWidgetName> = z.infer<(typeof TOOL_WIDGET_SCHEMAS)[Name]>;
export type ToolWidgetResult = { [Name in ToolWidgetName]: { tool: Name; data: ToolWidgetData<Name> } }[ToolWidgetName];
