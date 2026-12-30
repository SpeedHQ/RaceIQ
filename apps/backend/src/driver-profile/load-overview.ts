import { unsupportedDetectors } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan-coverage";
import { getDriverCareerTotals } from "@raceiq/backend-core/db/dashboard-queries";
import { getDriverOverviewLaps, getDriverPaceBests, getDriverRaceResults } from "@raceiq/backend-core/db/driver-profile-queries";
import { buildDriverProfileOverview, driverOverviewWindows } from "@raceiq/backend-core/driver-profile/overview";
import { getCachedLapScansBatch } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";

/** Reads cached and aggregated data only; no telemetry decode and no model call. */
export async function loadDriverProfileOverview({ gameId, now = new Date() }: { gameId: GameId; now?: Date }): Promise<DriverProfileOverview> {
  const supportsRacecraft = getServerGame(gameId).hasNativeGridPosition === true;
  const { current, previous } = driverOverviewWindows(now);
  const [career, laps, paceBests, races] = await Promise.all([
    getDriverCareerTotals(gameId),
    getDriverOverviewLaps(gameId, previous.from, current.to),
    getDriverPaceBests(gameId),
    supportsRacecraft ? getDriverRaceResults(gameId, previous.from, current.to) : [],
  ]);
  const scans = await getCachedLapScansBatch(laps.map((lap) => lap.id));
  return buildDriverProfileOverview({ gameId, now, career, laps, scans, paceBests, races, supportsRacecraft, unsupportedDetectors: unsupportedDetectors(gameId) });
}
