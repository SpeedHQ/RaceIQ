import { m } from "@raceiq/client-platform/messages";
import type { ToolWidgetData } from "@raceiq/shared/integrations/ai/tool-widgets";
import { ValueTrack } from "./value-track";
import { WidgetCard } from "./widget-card";
import { formatValue } from "./widget-format";

type Applied = ToolWidgetData<"apply_changes">;
type Change = Applied["applied"][number];
type Scale = Applied["scale"];

function SetupChange({ change: { component, from, to, min, max }, scale }: { change: Change; scale: Scale }) {
  const print = (value: number) => (scale === "clicks" ? m.ai_widget_setup_click({ value: formatValue(value) }) : formatValue(value));
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">{component}</span>
        <span className="tabular-nums">{print(from)} → <span className="font-semibold">{print(to)}</span></span>
      </div>
      {min !== null && max !== null && min !== max && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1 text-app-caption text-app-text-muted tabular-nums">
          <span>{formatValue(min)}</span>
          <ValueTrack min={min} max={max} from={from} to={to} />
          <span>{formatValue(max)}</span>
        </div>
      )}
    </>
  );
}

export function SetupPreviewCard({ preview }: { preview: ToolWidgetData<"preview_change"> }) {
  return (
    <WidgetCard title={m.ai_widget_setup_preview()} subtitle={m.ai_widget_setup_not_saved()}>
      <SetupChange change={preview} scale={preview.scale} />
    </WidgetCard>
  );
}

export function SetupAppliedCard({ result: { label, fileName, fileWritten, scale, applied, skipped } }: { result: Applied }) {
  return (
    <WidgetCard title={m.ai_widget_setup_applied({ label })}>
      <ul className="space-y-2">
        {applied.map((change, index) => (
          <li key={`${index}-${change.component}`}><SetupChange change={change} scale={scale} /></li>
        ))}
      </ul>
      <p className="text-app-compact text-app-text-muted">{fileWritten ? m.ai_widget_setup_file_written({ file: fileName }) : m.ai_widget_setup_enter_manually()}</p>
      {skipped.length > 0 && (
        <p className="text-app-compact text-status-warning">{m.ai_widget_setup_not_changed({ components: skipped.map(({ component }) => component).join(", ") })}</p>
      )}
    </WidgetCard>
  );
}
