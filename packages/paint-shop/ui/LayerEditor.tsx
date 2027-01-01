import { m } from "@raceiq/client-platform/messages";
import type { PaintChange, PaintLayer, Placement } from "../contracts";
import { ChoiceField, ColorField, OptionalColorField, RangeField, TextField } from "./fields";
import { FINISH_LABELS, MIRROR_LABELS, SHAPE_LABELS, SIDE_LABELS } from "./labels";

type LayerPatch = Extract<PaintChange, { type: "update_layer" }>["patch"];

interface LayerEditorProps {
  layer: PaintLayer;
  onChange(patch: LayerPatch): void;
  onSettle(): void;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const metres = (value: number) => m.paint_shop_metres({ value: value.toFixed(2) });
const degrees = (value: number) => `${Math.round(value)}°`;

function ArtworkFields({ layer, onChange, onSettle }: LayerEditorProps) {
  switch (layer.kind) {
    case "image": return null;
    case "stripe": return <ColorField label={m.paint_shop_color()} value={layer.color} onChange={(color) => onChange({ color })} onSettle={onSettle} />;
    case "shape": return (
      <>
        <ChoiceField label={m.paint_shop_shape()} value={layer.shape} options={SHAPE_LABELS} onChange={(shape) => onChange({ shape })} onSettle={onSettle} />
        <ColorField label={m.paint_shop_color()} value={layer.color} onChange={(color) => onChange({ color })} onSettle={onSettle} />
      </>
    );
    case "text": return (
      <>
        <TextField label={m.paint_shop_text()} value={layer.text} maxLength={40} accepts={(text) => text.length > 0} onChange={(text) => onChange({ text })} onSettle={onSettle} />
        <ColorField label={m.paint_shop_color()} value={layer.color} onChange={(color) => onChange({ color })} onSettle={onSettle} />
        <OptionalColorField label={m.paint_shop_outline()} colorLabel={m.paint_shop_outline_color()} initial="#ffffff" value={layer.outline} onChange={(outline) => onChange({ outline })} onSettle={onSettle} />
      </>
    );
    case "number": return (
      <>
        <TextField label={m.paint_shop_number()} value={layer.number} maxLength={3} inputMode="numeric" accepts={(text) => /^\d{1,3}$/.test(text)} onChange={(number) => onChange({ number })} onSettle={onSettle} />
        <ColorField label={m.paint_shop_color()} value={layer.color} onChange={(color) => onChange({ color })} onSettle={onSettle} />
        <OptionalColorField label={m.paint_shop_plate()} colorLabel={m.paint_shop_plate_color()} initial="#ffffff" value={layer.plate} onChange={(plate) => onChange({ plate })} onSettle={onSettle} />
      </>
    );
  }
}

export function LayerEditor(props: LayerEditorProps) {
  const { layer, onChange, onSettle } = props;
  const { placement } = layer;
  const place = (changes: Partial<Placement>) => onChange({ placement: changes });
  const stripe = layer.kind === "stripe";
  return (
    <section aria-label={m.paint_shop_edit_layer({ name: layer.name })} className="space-y-2">
      <h2 className="truncate text-app-body font-semibold text-app-text">{layer.name}</h2>
      <TextField label={m.paint_shop_name()} value={layer.name} maxLength={60} accepts={(name) => name.length > 0} onChange={(name) => onChange({ name })} onSettle={onSettle} />
      <ArtworkFields {...props} />
      <ChoiceField label={m.paint_shop_finish()} value={layer.finish} options={FINISH_LABELS} onChange={(finish) => onChange({ finish })} onSettle={onSettle} />
      <RangeField label={m.paint_shop_opacity()} value={layer.opacity} min={0} max={1} step={0.01} format={percent} onChange={(opacity) => onChange({ opacity })} onSettle={onSettle} />
      <ChoiceField label={m.paint_shop_side()} value={placement.side} options={SIDE_LABELS} onChange={(side) => place({ side })} onSettle={onSettle} />
      <p className="text-app-label text-app-text-muted">{m.paint_shop_place_hint()}</p>
      <RangeField label={m.paint_shop_across()} value={placement.x} min={0} max={1} step={0.005} format={percent} onChange={(x) => place({ x })} onSettle={onSettle} />
      <RangeField label={m.paint_shop_up()} value={placement.y} min={0} max={1} step={0.005} format={percent} onChange={(y) => place({ y })} onSettle={onSettle} />
      {!stripe && <RangeField label={m.paint_shop_width()} value={placement.width} min={0.01} max={6} step={0.01} format={metres} onChange={(width) => place({ width })} onSettle={onSettle} />}
      <RangeField label={stripe ? m.paint_shop_thickness() : m.paint_shop_height()} value={placement.height} min={0.01} max={6} step={0.01} format={metres} onChange={(height) => place({ height })} onSettle={onSettle} />
      <RangeField label={m.paint_shop_rotation()} value={placement.rotation} min={-180} max={180} step={1} format={degrees} onChange={(rotation) => place({ rotation })} onSettle={onSettle} />
      <ChoiceField label={m.paint_shop_mirror()} value={placement.mirror} options={MIRROR_LABELS} onChange={(mirror) => place({ mirror })} onSettle={onSettle} />
    </section>
  );
}
