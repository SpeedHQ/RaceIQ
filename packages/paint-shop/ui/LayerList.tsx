import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { PaintLayer } from "../contracts";
import { KIND_LABELS } from "./labels";

interface LayerListProps {
  /** Bottom layer first, as the design stores them. */
  layers: readonly PaintLayer[];
  selectedId: string | null;
  disabled: boolean;
  onSelect(layerId: string): void;
  onReorder(layerIds: string[]): void;
  onRemove(layerId: string): void;
}

/** The layers as they lie on the car, topmost first. */
export function LayerList({ layers, selectedId, disabled, onSelect, onReorder, onRemove }: LayerListProps) {
  if (!layers.length) return <p className="text-app-label text-app-text-muted">{m.paint_shop_no_layers()}</p>;
  const swap = (index: number, other: number) => {
    const ids = layers.map(({ id }) => id);
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    onReorder(ids);
  };
  return (
    <ol aria-label={m.paint_shop_layers()} className="max-h-64 space-y-1 overflow-y-auto">
      {layers.map((layer, index) => {
        const { id, name } = layer;
        return (
          <li key={id} className={`flex items-center gap-0.5 rounded-lg pr-1 ${id === selectedId ? "bg-app-selected" : "hover:bg-app-surface-hover"}`}>
            <button type="button" aria-pressed={id === selectedId} disabled={disabled} onClick={() => onSelect(id)} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-app-subtext text-app-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent">
              <span aria-hidden="true" className="size-3.5 shrink-0 rounded-sm border border-app-border-input" style={{ backgroundColor: layer.kind === "image" ? undefined : layer.color }} />
              <span className="min-w-0 truncate">{name}</span>
              <span className="ml-auto shrink-0 text-app-label text-app-text-muted">{KIND_LABELS[layer.kind]()}</span>
            </button>
            <Button variant="app-ghost" size="icon-sm" aria-label={m.paint_shop_layer_up({ name })} disabled={disabled || index === layers.length - 1} onClick={() => swap(index, index + 1)}><ChevronUp className="size-4" /></Button>
            <Button variant="app-ghost" size="icon-sm" aria-label={m.paint_shop_layer_down({ name })} disabled={disabled || index === 0} onClick={() => swap(index, index - 1)}><ChevronDown className="size-4" /></Button>
            <Button variant="app-ghost" size="icon-sm" aria-label={m.paint_shop_layer_remove({ name })} disabled={disabled} onClick={() => onRemove(id)}><Trash2 className="size-3.5" /></Button>
          </li>
        );
      }).reverse()}
    </ol>
  );
}
