import { useEffect, useState } from "react";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { GameId } from "@raceiq/shared/games/ids";
import { selectFreshIRacingLiveView } from "../iracing/live-state";

/** The view the page may show for this game, or null while it waits for data. */
export function useLiveView(gameId: GameId | undefined): LiveTelemetryView | null {
  const connected = useTelemetryStore((state) => state.connected);
  const view = useTelemetryStore((state) => state.telemetryView);
  const receivedAtMs = useTelemetryStore((state) => state.telemetryFrame?.receivedAtMs ?? null);
  const checksAge = connected && gameId === "iracing" && view?.simulator === "iracing";
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!checksAge) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [checksAge]);
  if (!view || view.simulator !== gameId || view.lmu?.status === "unavailable") return null;
  return gameId === "iracing" ? selectFreshIRacingLiveView(connected, view, receivedAtMs, nowMs) : view;
}
