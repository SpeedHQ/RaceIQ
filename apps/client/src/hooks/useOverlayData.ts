import { useEffect, useRef, useState } from "react";
import { useTelemetryStore } from "@/stores/telemetry";
import { projectOverlayData, type OverlayData } from "@/lib/streaming-data";
import type { OverlayConfig } from "@/lib/streaming-config";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";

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

function useDistanceDriven(distance: number | undefined, sessionIdentity: string, identity: string): number | undefined {
  const state = useRef({ sessionIdentity: "", identity: "", previous: undefined as number | undefined, total: 0 });
  const [total, setTotal] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (distance === undefined || !sessionIdentity) return;
    const current = state.current;
    if (current.sessionIdentity !== sessionIdentity) {
      Object.assign(current, { sessionIdentity, identity: "", previous: undefined, total: 0 });
      setTotal(undefined);
    }
    if (current.identity === identity || !Number.isFinite(distance) || distance < 0) return;
    if (current.previous !== undefined) {
      current.total += distance >= current.previous ? distance - current.previous : distance;
      setTotal(current.total);
    }
    current.identity = identity;
    current.previous = distance;
  }, [distance, sessionIdentity, identity]);
  return total;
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
