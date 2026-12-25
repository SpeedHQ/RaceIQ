import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

export function useLiveSessionId(explicit: number | null | undefined): number | null {
  const liveId = useTelemetryStore((state) => state.telemetryView?.sessionId ?? state.serverStatus?.currentSession?.id ?? null);
  return explicit ?? liveId;
}
