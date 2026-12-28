import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { useOverlayData } from "../../hooks/useOverlayData";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { useOverlaySample } from "./sample";
import type { WidgetStatus } from "./timing-common";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

interface WidgetFeed {
  status: Exclude<WidgetStatus, "unsupported">;
  schema: LiveTelemetrySchemaMessageV1 | null;
  frame: LiveTelemetryFrameMessageV1 | null;
  view: LiveTelemetryView | null;
}

/**
 * Connection/frame-age status comes from useOverlayData (same freshness rules as the existing widgets);
 * schema, frame and view are only exposed while that status is `live`. A sample preview is always live.
 */
export function useWidgetFeed(unit: "metric" | "imperial"): WidgetFeed {
  const sample = useOverlaySample();
  const { status } = useOverlayData({ widget: "driving", unit });
  const schema = useTelemetryStore((state) => state.telemetrySchema);
  const frame = useTelemetryStore((state) => state.telemetryFrame);
  const view = useTelemetryStore((state) => state.telemetryView);
  if (sample) return { status: "live", schema: sample.schema, frame: sample.frame, view: sample.view };
  if (status !== "live") return { status, schema: null, frame: null, view: null };
  return { status, schema, frame, view };
}
