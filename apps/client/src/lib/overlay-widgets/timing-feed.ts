import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { useOverlayData } from "@/hooks/useOverlayData";
import { useTelemetryStore } from "@/stores/telemetry";
import type { LiveTelemetryView } from "@/lib/live-telemetry-view";
import type { WidgetStatus } from "./timing-common";

export interface WidgetFeed {
  status: Exclude<WidgetStatus, "unsupported">;
  schema: LiveTelemetrySchemaMessageV1 | null;
  frame: LiveTelemetryFrameMessageV1 | null;
  view: LiveTelemetryView | null;
}

/**
 * Connection/frame-age status comes from useOverlayData (same freshness rules as the existing widgets);
 * schema, frame and view are only exposed while that status is `live`.
 */
export function useWidgetFeed(unit: "metric" | "imperial"): WidgetFeed {
  const { status } = useOverlayData({ widget: "driving", unit });
  const schema = useTelemetryStore((state) => state.telemetrySchema);
  const frame = useTelemetryStore((state) => state.telemetryFrame);
  const view = useTelemetryStore((state) => state.telemetryView);
  if (status !== "live") return { status, schema: null, frame: null, view: null };
  return { status, schema, frame, view };
}
