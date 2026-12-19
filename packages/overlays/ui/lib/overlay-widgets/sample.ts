import { createContext, useContext } from "react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";

/** Telemetry that widgets reading the live stores directly show instead, while previewing a sample. */
export interface OverlaySampleTelemetry {
  schema: LiveTelemetrySchemaMessageV1;
  frame: LiveTelemetryFrameMessageV1;
  view: LiveTelemetryView;
  sessionLaps: LapMeta[];
}

export const OverlaySampleContext = createContext<OverlaySampleTelemetry | null>(null);

/** True while the overlay is being positioned on screen, so widgets can draw layout guides. */
export const OverlayEditingContext = createContext(false);

export function useOverlayEditing(): boolean {
  return useContext(OverlayEditingContext);
}

export function useOverlaySample(): OverlaySampleTelemetry | null {
  return useContext(OverlaySampleContext);
}
