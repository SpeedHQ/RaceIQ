import type { CauseChange, CauseEvidence, EvidenceValue, SymptomCause, SymptomCauseTree } from "@raceiq/shared/racing/tuning/causes";
import { Check, TriangleAlert, X } from "lucide-react";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { CATEGORY_LABELS, CAUSE_LABELS, DIRECTION_LABELS, EFFECT_LABELS, EVIDENCE_LABELS, FINDING_LABELS, MAGNITUDE_LABELS, NO_INTENT_LABELS, SKIP_LABELS } from "./cause-labels";

type EvidenceUnits = Pick<ReturnType<typeof useUnits>, "speed" | "speedLabel" | "temp" | "tempLabel">;

/** One setup change in the words the chat message uses. `component` stays untranslated: the chat tools match on it. */
export interface PreviewChange {
  component: string;
  direction: string;
  magnitude: string;
  cause: string;
  place: string;
}

interface CauseTreeProps {
  tree: SymptomCauseTree;
  units: EvidenceUnits;
  /** Omitted where the page has no Setup Engineer chat. */
  onPreviewChange?: (change: PreviewChange) => void;
}

const MEASUREMENT_TEXT: Record<EvidenceValue["unit"], (value: number, units: EvidenceUnits) => string> = {
  rad: (value) => `${value.toFixed(3)} rad`,
  ratio: (value) => value.toFixed(2),
  fraction: (value) => `${Math.round(value * 100)}%`,
  celsius: (value, { temp, tempLabel }) => `${temp(value).toFixed(1)} ${tempLabel}`,
  psi: (value) => `${value.toFixed(1)} psi`,
  kph: (value, { speed, speedLabel }) => `${speed(value / 3.6).toFixed(0)} ${speedLabel}`,
  kw: (value) => `${value.toFixed(0)} kW`,
  nm: (value) => `${value.toFixed(0)} Nm`,
  seconds: (value) => `${value.toFixed(2)} s`,
  count: String,
};

function formatEvidenceValue({ value, unit, reference }: EvidenceValue, units: EvidenceUnits): string {
  const measured = MEASUREMENT_TEXT[unit](value, units);
  if (reference === null) return measured;
  if (unit === "count") return `${measured}/${reference}`;
  return m.causes_compared_with({ value: measured, reference: MEASUREMENT_TEXT[unit](reference, units) });
}

function EvidenceLine({ evidence: { id, finding, effect, values }, units }: { evidence: CauseEvidence; units: EvidenceUnits }) {
  const text = `${EVIDENCE_LABELS[id]()}: ${FINDING_LABELS[finding]()}, ${values.map((value) => formatEvidenceValue(value, units)).join(", ")}`;
  if (effect === "neutral") return <li className="text-app-text-muted">{text}</li>;
  const { Icon, label, color } = effect === "supports"
    ? { Icon: Check, label: m.causes_supports(), color: "text-status-success" }
    : { Icon: X, label: m.causes_contradicts(), color: "text-status-danger" };
  return (
    <li className="flex items-start gap-1.5 text-app-text-muted">
      <Icon aria-hidden="true" className={`mt-0.5 size-3.5 shrink-0 ${color}`} />
      <span className="min-w-0"><span className="font-medium text-app-text">{label}</span> · {text}</span>
    </li>
  );
}

interface ChangeDetailProps {
  change: CauseChange;
  cause: string;
  place: string;
  onPreviewChange: CauseTreeProps["onPreviewChange"];
}

function PreviewButton({ change: { component, direction, intent }, cause, place, onPreviewChange }: ChangeDetailProps) {
  if (!onPreviewChange || !component || !direction || !intent) return null;
  const change = { component, direction: DIRECTION_LABELS[direction](), magnitude: MAGNITUDE_LABELS[intent.magnitude](), cause, place };
  return (
    <Button variant="app-outline" size="app-sm" className="max-w-full !whitespace-normal self-start" onClick={() => onPreviewChange(change)}>
      {m.causes_preview()}
    </Button>
  );
}

function ChangeLine({ component, direction, intent }: CauseChange) {
  if (!component || !direction) return null;
  return <p className="text-app-text">{m.causes_change()}: {component}, {DIRECTION_LABELS[direction]()}{intent && ` (${MAGNITUDE_LABELS[intent.magnitude]()})`}</p>;
}

function ChangeDetail(props: ChangeDetailProps) {
  const { noIntentReason, sideEffects } = props.change;
  return (
    <>
      <ChangeLine {...props.change} />
      {noIntentReason && <p className="text-app-text-muted">{NO_INTENT_LABELS[noIntentReason]()}</p>}
      {sideEffects.length > 0 && (
        <p className="flex items-start gap-1.5 text-status-warning">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">{m.causes_gets_worse()}: {sideEffects.map((effect) => EFFECT_LABELS[effect]()).join(", ")}</span>
        </p>
      )}
      <PreviewButton {...props} />
    </>
  );
}

function CauseItem({ cause, rank, units, place, onPreviewChange }: { cause: SymptomCause; rank: number | null; place: string } & Pick<CauseTreeProps, "units" | "onPreviewChange">) {
  const label = CAUSE_LABELS[cause.id]();
  return (
    <li className="flex items-start gap-2 py-2">
      {rank !== null && <span className="w-4 shrink-0 font-mono text-app-text-muted">{rank}</span>}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="min-w-0 font-medium text-app-text">{label}</span>
          <Badge variant={cause.category === "driver" ? "info" : "neutral"} size="compact">{CATEGORY_LABELS[cause.category]()}</Badge>
        </div>
        <ul className="flex flex-col gap-0.5">
          {cause.evidence.map((evidence) => <EvidenceLine key={evidence.id} evidence={evidence} units={units} />)}
        </ul>
        {cause.category !== "driver" && <ChangeDetail change={cause.change} cause={label} place={place} onPreviewChange={onPreviewChange} />}
      </div>
    </li>
  );
}

/** The competing causes of one symptom, with what was measured, what is missing, and what each change makes worse. */
export function CauseTree({ tree: { verdict, causes, corner, undecidedBy, unavailable }, units, onPreviewChange }: CauseTreeProps) {
  const ranked = verdict === "ranked";
  const List = ranked ? "ol" : "ul";
  return (
    <div className="rounded border border-app-border bg-app-surface px-3 py-1 text-app-detail">
      {!ranked && <p className="pt-1 font-semibold text-app-text">{m.causes_inconclusive()}</p>}
      {causes.length > 0 && (
        <List className="divide-y divide-app-border">
          {causes.map((cause, index) => (
            <CauseItem key={cause.id} cause={cause} rank={ranked ? index + 1 : null} units={units} place={corner ?? m.review_whole_lap()} onPreviewChange={onPreviewChange} />
          ))}
        </List>
      )}
      {undecidedBy.length > 0 && (
        <p className="border-t border-app-border py-1.5 text-app-text-muted">
          <span className="font-medium text-app-text">{m.causes_still_unknown()}:</span> {undecidedBy.map(({ id, reason }) => `${EVIDENCE_LABELS[id]()} (${SKIP_LABELS[reason]()})`).join(", ")}
        </p>
      )}
      {unavailable.length > 0 && (
        <p className="border-t border-app-border py-1.5 text-app-text-muted">
          <span className="font-medium text-app-text">{m.causes_unavailable()}:</span> {unavailable.map(({ id, missing }) => `${CAUSE_LABELS[id]()} (${EVIDENCE_LABELS[missing]()})`).join(", ")}
        </p>
      )}
    </div>
  );
}
