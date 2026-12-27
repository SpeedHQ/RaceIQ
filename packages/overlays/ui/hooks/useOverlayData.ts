import { useEffect, useState } from "react";
import { projectOverlayData, type OverlayData } from "../lib/streaming-data";
import type { OverlayConfig } from "../lib/streaming-config";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

function sessionIdentityOf(frame: LiveTelemetryFrameMessageV1 | null): string {
  return frame ? `${frame.streamId}\u0000${frame.sessionId ?? "null"}` : "";
}

function viewMatchesFrame(schema: LiveTelemetrySchemaMessageV1 | null, frame: LiveTelemetryFrameMessageV1 | null, view: LiveTelemetryView | null): boolean {
  if (!schema || !frame || !view) return false;
  return schema.schemaId === frame.schemaId && view.streamId === frame.streamId && view.sessionId === frame.sessionId && view.sequence === frame.sequence;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function useArrival(identity: string): { identity: string; at: number } {
  const [arrival, setArrival] = useState<{ identity: string; at: number }>(() => ({ identity: "", at: 0 }));
  // Record the arrival during render: an effect would commit one "waiting" render per frame,
  // which remounts every widget and makes overlays flash on each new frame.
  if (arrival.identity !== identity) setArrival({ identity, at: identity ? performance.now() : 0 });
  return arrival;
}

type DistanceState = { sessionIdentity: string; identity: string; previous?: number; total?: number };

export function advanceDistance(state: DistanceState, distance: number | undefined, sessionIdentity: string, identity: string): DistanceState {
  if (distance === undefined || !sessionIdentity) return state;
  const current = state.sessionIdentity === sessionIdentity ? state : { sessionIdentity, identity: "" };
  if (current.identity === identity || !Number.isFinite(distance) || distance < 0) return current;
  const { previous, total } = current;
  if (previous === undefined) return { sessionIdentity, identity, previous: distance };
  return { sessionIdentity, identity, previous: distance, total: (total ?? 0) + (distance >= previous ? distance - previous : distance) };
}

function useDistanceDriven(distance: number | undefined, sessionIdentity: string, identity: string): number | undefined {
  const [state, setState] = useState<DistanceState>({ sessionIdentity: "", identity: "" });
  const next = advanceDistance(state, distance, sessionIdentity, identity);
  // Advance during render: an effect would schedule another update after every frame, which React reports as a loop.
  if (next !== state) setState(next);
  return next.total;
}

export function useOverlayData(config: OverlayConfig): OverlayData {
  const schema = useTelemetryStore((state) => state.telemetrySchema);
  const frame = useTelemetryStore((state) => state.telemetryFrame);
  const view = useTelemetryStore((state) => state.telemetryView);
  const connected = useTelemetryStore((state) => state.connected);
  const sessionIdentity = sessionIdentityOf(frame);
  const identity = frame ? `${sessionIdentity}\u0000${frame.sequence}` : "";
  const arrival = useArrival(identity);
  const now = useNow(250);

  const matchingArrival = viewMatchesFrame(schema, frame, view) && arrival.identity === identity;
  const ageMs = matchingArrival ? Math.max(0, now - arrival.at) : 0;
  const projected = projectOverlayData(schema, frame, matchingArrival ? view : null, connected, ageMs, config);
  const distanceDrivenM = useDistanceDriven(matchingArrival ? view?.motion.distanceM : undefined, sessionIdentity, identity);
  return { ...projected, distanceDrivenM };
}
