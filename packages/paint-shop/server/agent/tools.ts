import { createTool } from "@mastra/core/tools";
import { Effect, type Semaphore } from "effect";
import { z } from "zod";
import { NewLayerSchema, PaintChangeSchema, type PaintChange, type PaintLayer } from "../../contracts";
import type { PaintFailure } from "../failure";
import type { PaintShop } from "../paint-shop";
import { readDesign } from "../store";

/** The design one chat turn works on. It comes from the route, so the model cannot pick another one. */
export interface PaintShopTurn {
  designId: string;
  shop: PaintShop;
  /** One permit: a model may call several tools at once, and layers must stack in the order it asked for them. */
  inOrder: Semaphore.Semaphore;
}

export const PAINT_SHOP_TURN_KEY = "raceiq.paintShopTurn";

interface ToolContext { requestContext?: { get(key: string): unknown } }

function runTool<T extends object>({ requestContext }: ToolContext, operation: (turn: PaintShopTurn) => Effect.Effect<T, PaintFailure>) {
  const turn = requestContext?.get(PAINT_SHOP_TURN_KEY) as PaintShopTurn | undefined;
  if (!turn) throw new Error("Paint shop tools need the design in the request context");
  return Effect.runPromise(turn.inOrder.withPermits(1)(operation(turn)).pipe(Effect.match({
    onSuccess: value => ({ ok: true as const, ...value }),
    onFailure: ({ code, message }) => ({ ok: false as const, code, error: message }),
  })));
}

const applyChange = (context: ToolContext, change: PaintChange) =>
  runTool(context, ({ shop, designId }) => shop.changeLatest(designId, change));

type LayerPatch = Extract<PaintChange, { type: "update_layer" }>["patch"];

/** Local models fill in every field of the patch, whatever the layer's kind. A patch with nothing for this layer stays as it is, so it is refused. */
function withoutForeignFields(patch: LayerPatch, layer: PaintLayer | undefined): LayerPatch {
  if (!layer) return patch;
  const own = Object.entries(patch).filter(([field, value]) => value !== undefined && field in layer);
  return own.length ? Object.fromEntries(own) : patch;
}

const [SetBasePaint, AddLayer, UpdateLayer, RemoveLayer, ReorderLayers] = PaintChangeSchema.options;

const LAYER_KINDS: ReadonlySet<unknown> = new Set(NewLayerSchema.options.map(({ shape }) => shape.kind.value));

/** Local models also send the fields a layer does not have: empty, or with the layer's kind as its `shape`. */
function filledFields(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input;
  return Object.fromEntries(Object.entries(input).filter(([field, value]) => value !== "" && !(field === "shape" && LAYER_KINDS.has(value))));
}

/** A layer's content tells its kind when the model leaves that out; content for two kinds stays unclear and is refused. */
function completeLayer(input: unknown): unknown {
  const layer = filledFields(input) as Record<string, unknown> | null | undefined;
  if (typeof layer !== "object" || layer === null) return layer;
  const contents = ([["text", layer.text], ["number", layer.number], ["image", layer.assetId]] as const).filter(([, content]) => content != null);
  const [kind, content] = contents[0] ?? (layer.shape == null ? [] : ["shape", layer.shape] as const);
  if (!kind || contents.length > 1) return layer;
  return { ...layer, kind: layer.kind ?? kind, name: layer.name ?? content };
}

export const paintShopTools = {
  get_design: createTool({
    id: "get_design",
    description: "Read the design as it is now: base paint and every layer, bottom first, with layer ids.",
    inputSchema: z.object({}),
    execute: (_input, context) => runTool(context, ({ designId }) => readDesign(designId).pipe(Effect.map(({ design }) => ({ design })))),
  }),
  list_zones: createTool({
    id: "list_zones",
    description: "List the car's body parts as ready-made placements: side, centre x and y, and size in metres. Positions are approximate.",
    inputSchema: z.object({}),
    execute: (_input, context) => runTool(context, ({ shop, designId }) => shop.zones(designId).pipe(Effect.map(zones => ({ zones })))),
  }),
  set_base_paint: createTool({
    id: "set_base_paint",
    description: "Set the colour and finish of the whole body, under all layers.",
    inputSchema: SetBasePaint.omit({ type: true }),
    execute: (input, context) => applyChange(context, { type: "set_base_paint", ...input }),
  }),
  add_layer: createTool({
    id: "add_layer",
    description: "Add one stripe, shape, text, number or image on top of the other layers. Returns the new layer's id and how much of it lands on bodywork.",
    inputSchema: z.object({ layer: z.preprocess(completeLayer, AddLayer.shape.layer) }),
    execute: (input, context) => applyChange(context, { type: "add_layer", ...input }),
  }),
  update_layer: createTool({
    id: "update_layer",
    description: "Change fields of one layer, such as its placement, colour or text. Send only the fields to change.",
    inputSchema: z.object({ layerId: UpdateLayer.shape.layerId, patch: z.preprocess(filledFields, UpdateLayer.shape.patch) }),
    execute: ({ layerId, patch }, context) => runTool(context, ({ shop, designId }) => readDesign(designId).pipe(
      Effect.flatMap(({ design }) => shop.changeLatest(designId, {
        type: "update_layer", layerId, patch: withoutForeignFields(patch, design.document.layers.find(({ id }) => id === layerId)),
      })),
    )),
  }),
  remove_layer: createTool({
    id: "remove_layer",
    description: "Remove one layer.",
    inputSchema: RemoveLayer.omit({ type: true }),
    execute: (input, context) => applyChange(context, { type: "remove_layer", ...input }),
  }),
  reorder_layers: createTool({
    id: "reorder_layers",
    description: "Set the stacking order. Name every layer id once, bottom first.",
    inputSchema: ReorderLayers.omit({ type: true }),
    execute: (input, context) => applyChange(context, { type: "reorder_layers", ...input }),
  }),
  undo: createTool({
    id: "undo",
    description: "Take back the newest change, whether you or the driver made it.",
    inputSchema: z.object({}),
    execute: (_input, context) => applyChange(context, { type: "undo" }),
  }),
};
