import type { LapTrace } from "@raceiq/analysis-core/racing/laps/trace/types";
import type { TrackCorner } from "@raceiq/client-platform/hooks/track-queries";
import type { TooltipDisplayMode } from "./ChartTooltip";
import type { AnnotationMarker } from "./Lane";

export interface LanePanelProps {
  traces: LapTrace[];
  primaryLapId: number | null;
  cornerFracs: number[];
  cursorFrac: number | null;
  onCursorFrac: (f: number | null) => void;
  annotationMarkers?: AnnotationMarker[];
  visibleRange?: { start: number; end: number } | null;
  onRangeSelect?: (startFrac: number, endFrac: number) => void;
  onZoomOut?: () => void;
  tooltipMode?: TooltipDisplayMode;
}

export interface CornerInputPanelProps {
  traces: LapTrace[];
  metricTraces?: LapTrace[];
  primaryLapId: number | null;
  corners: TrackCorner[];
  cornerFracs: number[];
  nominalSpanMeters: number;
  cursorFrac: number | null;
  onCursorFrac: (frac: number | null) => void;
  visibleRange?: { start: number; end: number } | null;
  onRangeSelect?: (startFrac: number, endFrac: number) => void;
  onZoomOut?: () => void;
  tooltipMode?: TooltipDisplayMode;
}
