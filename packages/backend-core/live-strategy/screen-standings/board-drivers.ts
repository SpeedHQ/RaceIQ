import type { BoardDriver, LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenCar, ScreenStandings, ScreenStandingsGameSettings } from "@raceiq/shared/telemetry/live/screen-standings";
import { SAME_CAR_S } from "../gap-lap-history";

export interface SpokenBoard { standings: ScreenStandings | null; sayDriversBy: NonNullable<ScreenStandingsGameSettings["sayDriversBy"]> }

/** The one board car at this gap. Two cars at about the same gap could be swapped, so then it is null. */
export function shownAt(standings: ScreenStandings | null, side: ScreenCar["side"], gapS: number | undefined): ScreenCar | null {
  if (!standings || gapS === undefined) return null;
  const close = standings.cars.filter((car) => car.side === side && car.gapS !== null && Math.abs(car.gapS - gapS) <= SAME_CAR_S);
  return close.length === 1 ? close[0]! : null;
}

function driverOf(board: SpokenBoard, side: ScreenCar["side"], gapS: number | undefined): BoardDriver | null {
  const car = shownAt(board.standings, side, gapS);
  if (board.sayDriversBy === "number") return car?.carNumber ? { number: car.carNumber } : null;
  return car?.name ? { name: car.name } : null;
}

export function withBoardDrivers(trend: LiveGapTrendData, board: SpokenBoard): LiveGapTrendData {
  return { ...trend, boardDrivers: { ahead: driverOf(board, "ahead", trend.ahead?.gapS), behind: driverOf(board, "behind", trend.behind?.gapS) } };
}
