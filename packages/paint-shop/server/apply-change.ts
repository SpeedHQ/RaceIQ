import { Effect } from "effect";
import { type PaintWarning, paintCoverage, type PaintChange, type PaintErrorCode, type PaintFeedback, type PaintLayer } from "../contracts";
import { PaintFailure } from "./failure";
import type { PaintedCar } from "./painted-car";
import type { PaintHistory } from "./store";

const UNDO_STEPS = 50;
const MAX_LAYERS = 100;
const LOW_COVERAGE = 60;

interface AppliedChange extends PaintHistory {
  layer?: PaintLayer;
  feedback?: PaintFeedback;
}

const refuse = (code: PaintErrorCode, message: string) => Effect.fail(new PaintFailure({ code, message }));

/** A model's blank fields arrive as undefined, which would otherwise erase the layer's own values. */
const givenFields = <T extends object>(patch: T): T => Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as T;

function layerFeedback({ surface, repeatsSheet }: PaintedCar, layer: PaintLayer): Effect.Effect<PaintFeedback, PaintFailure> {
  const coverage = paintCoverage(surface, layer);
  if (!coverage) return refuse("misses_car", "The layer does not touch any paintable bodywork. Move it onto the car.");
  const paintedPercent = Math.round(coverage * 100);
  const warnings: PaintWarning[] = [];
  if (paintedPercent < LOW_COVERAGE) warnings.push("mostly_off_body");
  if (repeatsSheet) warnings.push("livery_repeats");
  return Effect.succeed({ paintedPercent, clippedPercent: 100 - paintedPercent, warnings });
}

/**
 * The one place a design changes, for the driver and the AI alike. `car` is needed to place a layer; without it,
 * other edits to a layer go through with no feedback.
 */
export function applyPaintChange({ document, undo }: PaintHistory, change: PaintChange, car?: PaintedCar): Effect.Effect<AppliedChange, PaintFailure> {
  const { layers } = document;
  const edited = (next: Partial<PaintHistory["document"]>): PaintHistory => ({
    document: { ...document, ...next },
    undo: [...undo, document].slice(-UNDO_STEPS),
  });
  const withFeedback = (layer: PaintLayer, next: PaintLayer[]): Effect.Effect<AppliedChange, PaintFailure> => car
    ? layerFeedback(car, layer).pipe(Effect.map(feedback => ({ ...edited({ layers: next }), layer, feedback })))
    : Effect.succeed({ ...edited({ layers: next }), layer });
  const unknownLayer = () => refuse("layer_not_found", "This layer no longer exists.");

  switch (change.type) {
    case "undo": {
      const previous = undo.at(-1);
      return previous ? Effect.succeed({ document: previous, undo: undo.slice(0, -1) }) : refuse("nothing_to_undo", "There is nothing to undo.");
    }
    case "set_base_paint":
      return Effect.succeed(edited({ base: change.base }));
    case "add_layer": {
      if (layers.length >= MAX_LAYERS) return refuse("invalid_change", `A design holds ${MAX_LAYERS} layers at most.`);
      const layer: PaintLayer = { ...change.layer, id: crypto.randomUUID().slice(0, 8) };
      return withFeedback(layer, [...layers, layer]);
    }
    case "update_layer": {
      const { layerId } = change;
      const patch = givenFields(change.patch);
      const current = layers.find(({ id }) => id === layerId);
      if (!current) return unknownLayer();
      const foreign = Object.keys(patch).filter(field => !(field in current));
      if (foreign.length) return refuse("invalid_change", `A ${current.kind} layer has no ${foreign.join(" or ")}.`);
      const layer = { ...current, ...patch, placement: { ...current.placement, ...givenFields(patch.placement ?? {}) } } as PaintLayer;
      return withFeedback(layer, layers.map(other => other === current ? layer : other));
    }
    case "remove_layer": {
      const kept = layers.filter(({ id }) => id !== change.layerId);
      return kept.length < layers.length ? Effect.succeed(edited({ layers: kept })) : unknownLayer();
    }
    case "reorder_layers": {
      const ordered = [...new Set(change.layerIds)].flatMap(id => layers.find(layer => layer.id === id) ?? []);
      return ordered.length === layers.length && change.layerIds.length === layers.length
        ? Effect.succeed(edited({ layers: ordered }))
        : refuse("invalid_change", "Name every layer of the design exactly once.");
    }
  }
}
