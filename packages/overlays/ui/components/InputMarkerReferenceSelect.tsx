import { DEFAULT_MARKER_REFERENCES, INPUT_MARKER_REFERENCES, type InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import { inputMarkerReferenceLabel, parseInputMarkerReference } from "../lib/overlay-widgets/input-markers";
import { m } from "@raceiq/client-platform/messages";

export function InputMarkerReferenceSelect({ value, onChange, widgetTitle, className, practice = false }: {
  value: InputMarkerReference | undefined;
  onChange: (reference: InputMarkerReference) => void;
  widgetTitle: string;
  className?: string;
  practice?: boolean;
}) {
  return (
    <label className={`flex items-center gap-2 text-xs font-medium ${className ?? ""}`}>
      <span>{m.overlays_markers_reference_label()}</span>
      <select
        aria-label={`${m.overlays_markers_reference_label()}: ${widgetTitle}`}
        className="rounded-md border border-app-border bg-app-surface px-2 py-1"
        value={parseInputMarkerReference(value)}
        onChange={(event) => onChange(parseInputMarkerReference(event.target.value))}
      >
        {(practice ? INPUT_MARKER_REFERENCES : DEFAULT_MARKER_REFERENCES).map((reference) => <option key={reference} value={reference}>{inputMarkerReferenceLabel(reference)}</option>)}
      </select>
    </label>
  );
}
