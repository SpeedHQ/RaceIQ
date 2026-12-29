import { m } from "@raceiq/client-platform/messages";
import { Switch } from "@raceiq/client-ui/switch";

export function AudibleCountdownToggle({ checked, onChange, widgetTitle, className }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  widgetTitle: string;
  className?: string;
}) {
  return (
    <label className={`flex items-center gap-2 text-xs font-medium ${className ?? ""}`}>
      <Switch aria-label={`${m.overlays_markers_audible_countdown()}: ${widgetTitle}`} checked={checked} onCheckedChange={onChange} />
      <span>{m.overlays_markers_audible_countdown()}</span>
    </label>
  );
}
