import { z } from "zod";
import { BasePaintSchema, LayerSchema, NewLayerSchema, PaintDocumentSchema, PlacementSchema } from "./design";

/** Zod keeps defaults through `partial()`, which would reset rotation and mirror on every move. */
const PlacementPatchSchema = PlacementSchema.extend({
  rotation: PlacementSchema.shape.rotation.unwrap(),
  mirror: PlacementSchema.shape.mirror.unwrap(),
}).partial();

/** Fields an edit may change; `kind` and `id` stay as they are. */
const LayerPatchSchema = z.object({
  name: z.string().trim().min(1).max(60),
  placement: PlacementPatchSchema,
  opacity: z.number().min(0).max(1),
  finish: BasePaintSchema.shape.finish,
  color: BasePaintSchema.shape.color,
  shape: z.enum(["rectangle", "ellipse", "triangle", "chevron"]),
  text: z.string().trim().min(1).max(40),
  outline: BasePaintSchema.shape.color.nullable(),
  number: z.string().regex(/^\d{1,3}$/),
  plate: BasePaintSchema.shape.color.nullable(),
  assetId: z.string().min(1),
}).partial();

export const PaintChangeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_base_paint"), base: BasePaintSchema }),
  z.object({ type: z.literal("add_layer"), layer: NewLayerSchema }),
  z.object({ type: z.literal("update_layer"), layerId: z.string().min(1), patch: LayerPatchSchema }),
  z.object({ type: z.literal("remove_layer"), layerId: z.string().min(1) }),
  z.object({ type: z.literal("reorder_layers"), layerIds: z.array(z.string().min(1)).describe("Every layer id, bottom first") }),
  z.object({ type: z.literal("undo") }),
]);

export const ChangeRequestSchema = z.object({ baseRevision: z.number().int().nonnegative(), change: PaintChangeSchema });
export const CreateDesignSchema = z.object({ carId: z.string().min(1), name: z.string().trim().min(1).max(48) });

const PaintDesignSchema = z.object({
  id: z.string(),
  carId: z.string(),
  name: z.string(),
  revision: z.number().int().nonnegative(),
  canUndo: z.boolean(),
  document: PaintDocumentSchema,
  updatedAt: z.string(),
});

const PAINT_WARNINGS = ["mostly_off_body", "livery_repeats"] as const;

const PaintFeedbackSchema = z.object({
  /** Share of the layer's box on paintable bodywork, 0 to 100. */
  paintedPercent: z.number(),
  clippedPercent: z.number(),
  warnings: z.array(z.enum(PAINT_WARNINGS)),
});

export const PREVIEW_MAX_BYTES = 1024 * 1024;
export const PREVIEW_MAX_SIDE = 1024;

const DesignSummarySchema = PaintDesignSchema.pick({ id: true, carId: true, name: true, updatedAt: true }).extend({
  /** The revision the gallery picture shows, or null without a picture. */
  previewRevision: z.number().int().nullable(),
});

const ChangeResultSchema = z.object({ design: PaintDesignSchema, layer: LayerSchema.optional(), feedback: PaintFeedbackSchema.optional() });

const PAINT_ERROR_CODES = [
  "design_not_found", "layer_not_found", "asset_not_found", "stale_revision", "misses_car", "invalid_change",
  "nothing_to_undo", "car_unavailable", "car_not_paintable", "unsupported_image",
  "saved_car_not_found", "car_takes_no_livery", "export_failed",
] as const;

export type PaintChange = z.infer<typeof PaintChangeSchema>;
export type DesignSummary = z.infer<typeof DesignSummarySchema>;
export type PaintDesign = z.infer<typeof PaintDesignSchema>;
export type PaintFeedback = z.infer<typeof PaintFeedbackSchema>;
export type ChangeResult = z.infer<typeof ChangeResultSchema>;
export type PaintWarning = (typeof PAINT_WARNINGS)[number];
export type PaintErrorCode = (typeof PAINT_ERROR_CODES)[number];
export interface PaintError { error: string; code: PaintErrorCode; design?: PaintDesign }
