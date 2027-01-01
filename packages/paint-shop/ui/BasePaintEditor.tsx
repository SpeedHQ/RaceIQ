import { m } from "@raceiq/client-platform/messages";
import type { BasePaint } from "../contracts";
import { ChoiceField, ColorField } from "./fields";
import { FINISH_LABELS } from "./labels";

export function BasePaintEditor({ base, onChange, onSettle }: { base: BasePaint; onChange(base: BasePaint): void; onSettle(): void }) {
  return (
    <section aria-label={m.paint_shop_base()} className="space-y-2">
      <h2 className="text-app-body font-semibold text-app-text">{m.paint_shop_base()}</h2>
      <ColorField label={m.paint_shop_color()} value={base.color} onChange={(color) => onChange({ ...base, color })} onSettle={onSettle} />
      <ChoiceField label={m.paint_shop_finish()} value={base.finish} options={FINISH_LABELS} onChange={(finish) => onChange({ ...base, finish })} onSettle={onSettle} />
    </section>
  );
}
