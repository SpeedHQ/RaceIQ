import { useRaceStrategyHost } from "./host";

export function useLiveSessionId(explicit: number | null | undefined): number | null {
  const { useTelemetryState } = useRaceStrategyHost();
  const liveId = useTelemetryState((state) => state.telemetryView?.sessionId ?? state.serverStatus?.currentSession?.id ?? null);
  return explicit ?? liveId;
}
