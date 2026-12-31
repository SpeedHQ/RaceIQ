import { median } from "@raceiq/backend-core/driver-profile/math";
import { driverOverviewWindows } from "@raceiq/backend-core/driver-profile/overview";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DriverCornerAnalysis, DriverSpread, DriverTurn } from "@raceiq/shared/racing/driver-profile/corners";
import type { CornerQueryResult, CornerTurnRow } from "./query-sql";

const MAX_TURNS = 10;

export const NO_CORNER_RESULT: CornerQueryResult = {
  measuredLaps: 0,
  turns: [],
  throttleRampS: { current: null, previous: null },
  steering: [],
};

/** DuckDB adds rows in thread order, so the last digits can differ between identical runs. */
function rounded(value: number | null): number | null {
  return value === null ? null : Math.round(value * 1e6) / 1e6;
}

const roundedSpread = ({ current, previous }: DriverSpread): DriverSpread => ({ current: rounded(current), previous: rounded(previous) });

/** Compares the same turns or cars in both windows; without a shared one, only the current window has a value. */
function comparableMedian(spreads: readonly DriverSpread[]): DriverSpread {
  const values = (group: readonly DriverSpread[], window: keyof DriverSpread) => group.flatMap((spread) => spread[window] ?? []);
  const shared = spreads.filter(({ current, previous }) => current !== null && previous !== null);
  if (shared.length === 0) return { current: rounded(median(values(spreads, "current"))), previous: null };
  return { current: rounded(median(values(shared, "current"))), previous: rounded(median(values(shared, "previous"))) };
}

function namedTurn(row: CornerTurnRow, gameId: GameId): DriverTurn {
  return {
    ...row,
    carName: resolveCarName(row.carId, gameId),
    trackName: resolveTrackName(row.trackId, gameId),
    timeSpreadS: roundedSpread(row.timeSpreadS),
    minSpeedMps: roundedSpread(row.minSpeedMps),
    minSpeedSpreadMps: roundedSpread(row.minSpeedSpreadMps),
    brakeReleaseSpreadM: roundedSpread(row.brakeReleaseSpreadM),
    throttlePickupSpreadM: roundedSpread(row.throttlePickupSpreadM),
    minSpeedTrendMpsPer30d: rounded(row.minSpeedTrendMpsPer30d),
  };
}

export function buildCornerAnalysis({ gameId, now, eligibleLaps, result }: { gameId: GameId; now: Date; eligibleLaps: number; result: CornerQueryResult }): DriverCornerAnalysis {
  return {
    version: 1,
    gameId,
    windows: driverOverviewWindows(now),
    coverage: { eligibleLaps, measuredLaps: result.measuredLaps },
    summary: {
      turnsMeasured: result.turns.length,
      timeSpreadS: comparableMedian(result.turns.map((turn) => turn.timeSpreadS)),
      throttleRampS: roundedSpread(result.throttleRampS),
      steeringSpreadPerS: comparableMedian(result.steering),
    },
    turns: result.turns.slice(0, MAX_TURNS).map((turn) => namedTurn(turn, gameId)),
  };
}
