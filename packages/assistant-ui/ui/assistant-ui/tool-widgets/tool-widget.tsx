import type { ToolWidgetResult } from "@raceiq/shared/integrations/ai/tool-widgets";
import { CornerActionCard } from "./corner-action-card";
import { DrillCard } from "./drill-card";
import { LapDeltaCard } from "./lap-delta-card";
import { lapDelta } from "./lap-delta-rows";
import { SetupCatalogCard } from "./setup-catalog-card";
import { SetupAppliedCard, SetupPreviewCard } from "./setup-change-card";

export function ToolWidget({ widget }: { widget: ToolWidgetResult }) {
  switch (widget.tool) {
    case "compare_laps":
    case "get_compare_analysis":
    case "get_segment_gaps":
      return <LapDeltaCard delta={lapDelta(widget)} />;
    case "preview_change":
      return <SetupPreviewCard preview={widget.data} />;
    case "apply_changes":
      return <SetupAppliedCard result={widget.data} />;
    case "select_corner_action":
      return <CornerActionCard rows={widget.data} />;
    case "record_drill":
      return <DrillCard drill={widget.data} />;
    case "compare_f1_setup_to_catalog":
      return <SetupCatalogCard catalog={widget.data} />;
  }
}
