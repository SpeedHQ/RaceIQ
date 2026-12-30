import { m } from "@raceiq/client-platform/messages";
import type { ToolWidgetData } from "@raceiq/shared/integrations/ai/tool-widgets";
import { WidgetCard } from "./widget-card";

export function DrillCard({ drill: { label, title, instruction, corners } }: { drill: ToolWidgetData<"record_drill"> }) {
  return (
    <WidgetCard title={m.ai_widget_drill_recorded({ label })} subtitle={corners.length > 0 ? corners.join(", ") : m.review_whole_lap()}>
      <p className="font-semibold">{title}</p>
      <p className="whitespace-pre-line text-app-text-secondary">{instruction}</p>
    </WidgetCard>
  );
}
