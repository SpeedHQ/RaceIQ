import { useQuery } from "@tanstack/react-query";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import type { ScreenStandingsGame, ScreenStandingsGameSettings, ScreenStandingsState, ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { fetchScreenStandingsStatus } from "./requests";

export const STANDINGS_STATUS_KEY = "screen-standings-status";

/** Saved settings win over a status that was read before the save. */
function shownState(gameId: ScreenStandingsGame, { enabled, region }: ScreenStandingsGameSettings, status: ScreenStandingsStatus | undefined): ScreenStandingsState | null {
  if (status?.state === "unsupported") return "unsupported";
  if (!enabled) return "off";
  if (!region) return "needs-region";
  if (!status) return null;
  if (status.gameId !== null && status.gameId !== gameId) return "waiting-for-race";
  return status.state === "off" || status.state === "needs-region" ? "waiting-for-race" : status.state;
}

export function useScreenStandings(gameId: ScreenStandingsGame, intervalMs: number) {
  const { displaySettings, settingsLoaded } = useSettings();
  const saved = displaySettings.screenStandings;
  const settings = saved[gameId];
  const status = useQuery({
    queryKey: [STANDINGS_STATUS_KEY, gameId],
    queryFn: () => fetchScreenStandingsStatus(gameId),
    refetchInterval: settings.enabled ? intervalMs : false,
  });
  return { settings, saved, settingsLoaded, status, state: shownState(gameId, settings, status.isError ? undefined : status.data) };
}
