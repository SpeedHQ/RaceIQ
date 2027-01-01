import type { PaintChange, PaintDocument, PaintLayer } from "../contracts";

/** Stands for a layer whose id the server has not given yet. */
const NEW_LAYER_ID = "new-layer";

function reordered(layers: PaintLayer[], ids: readonly string[]): PaintLayer[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  return layers.toSorted((a, b) => (place.get(a.id) ?? ids.length) - (place.get(b.id) ?? ids.length));
}

/** What a change will look like before the server has answered. Only the server knows the result of an undo. */
export function previewChange(document: PaintDocument, change: PaintChange): PaintDocument {
  const { layers } = document;
  switch (change.type) {
    case "set_base_paint": return { ...document, base: change.base };
    case "add_layer": return { ...document, layers: [...layers, { ...change.layer, id: NEW_LAYER_ID }] };
    case "remove_layer": return { ...document, layers: layers.filter(({ id }) => id !== change.layerId) };
    case "reorder_layers": return { ...document, layers: reordered(layers, change.layerIds) };
    case "update_layer": return {
      ...document,
      layers: layers.map((layer) => layer.id === change.layerId
        ? { ...layer, ...change.patch, placement: { ...layer.placement, ...change.patch.placement } } as PaintLayer
        : layer),
    };
    case "undo": return document;
  }
}

/** One change that does the work of both, when the second continues the same edit. */
export function joinChanges(first: PaintChange, second: PaintChange): PaintChange | undefined {
  if (first.type === "set_base_paint" && second.type === "set_base_paint") return second;
  if (first.type !== "update_layer" || second.type !== "update_layer" || first.layerId !== second.layerId) return;
  const placement = first.patch.placement || second.patch.placement ? { ...first.patch.placement, ...second.patch.placement } : undefined;
  return { ...second, patch: { ...first.patch, ...second.patch, ...(placement && { placement }) } };
}
