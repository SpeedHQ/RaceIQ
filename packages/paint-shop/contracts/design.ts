import { z } from "zod";

export const PAINT_SIDES = ["left", "right", "top", "front", "rear"] as const;
const PAINT_FINISHES = ["gloss", "satin", "matte", "metallic", "chrome"] as const;

const Color = z.string().regex(/^#[0-9a-f]{6}$/i, "Use a #rrggbb colour");
const Finish = z.enum(PAINT_FINISHES);

/** Where a layer sits on the car. Sizes are in metres; `x` and `y` are fractions of that side of the body. */
export const PlacementSchema = z.object({
  side: z.enum(PAINT_SIDES),
  x: z.number().min(0).max(1).describe("left, right and top: 0 front, 1 rear. front and rear: 0 car's left, 1 car's right"),
  y: z.number().min(0).max(1).describe("0 bottom, 1 top. On top: 0 car's left, 1 car's right"),
  width: z.number().min(0.01).max(6),
  height: z.number().min(0.01).max(6),
  rotation: z.number().min(-180).max(180).default(0),
  mirror: z.enum(["none", "exact", "readable"]).default("none").describe("Repeats the layer on the other half of the car; readable keeps text the right way round"),
});

const layerBase = {
  name: z.string().trim().min(1).max(60),
  placement: PlacementSchema,
  opacity: z.number().min(0).max(1).default(1),
  finish: Finish.default("gloss"),
};

/** A stripe runs the whole side, so only its `height` counts as thickness. */
const Stripe = z.object({ kind: z.literal("stripe"), color: Color, ...layerBase });
const Shape = z.object({ kind: z.literal("shape"), shape: z.enum(["rectangle", "ellipse", "triangle", "chevron"]), color: Color, ...layerBase });
const Text = z.object({ kind: z.literal("text"), text: z.string().trim().min(1).max(40), color: Color, outline: Color.nullable().default(null), ...layerBase });
const RaceNumber = z.object({ kind: z.literal("number"), number: z.string().regex(/^\d{1,3}$/), color: Color, plate: Color.nullable().default(null), ...layerBase });
const Image = z.object({ kind: z.literal("image"), assetId: z.string().min(1), ...layerBase });

export const NewLayerSchema = z.discriminatedUnion("kind", [Stripe, Shape, Text, RaceNumber, Image]);
const layerId = { id: z.string().min(1) };
export const LayerSchema = z.discriminatedUnion("kind", [
  Stripe.extend(layerId), Shape.extend(layerId), Text.extend(layerId), RaceNumber.extend(layerId), Image.extend(layerId),
]);
export const BasePaintSchema = z.object({ color: Color, finish: Finish });
export const PaintDocumentSchema = z.object({ base: BasePaintSchema, layers: z.array(LayerSchema).max(100) });

export type PaintSide = (typeof PAINT_SIDES)[number];
export type PaintFinish = (typeof PAINT_FINISHES)[number];
export type Placement = z.infer<typeof PlacementSchema>;
export type NewPaintLayer = z.infer<typeof NewLayerSchema>;
export type PaintLayer = z.infer<typeof LayerSchema>;
export type BasePaint = z.infer<typeof BasePaintSchema>;
export type PaintDocument = z.infer<typeof PaintDocumentSchema>;
