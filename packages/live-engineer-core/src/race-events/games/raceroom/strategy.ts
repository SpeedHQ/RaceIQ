import { notBuilt, type AreaCallouts } from "../../types";

const noRaceRoomStrategy = notBuilt("no-game-branch", "RaceRoom does not provide the required race-strategy telemetry.");

export const raceroomStrategy: AreaCallouts<"raceroom", "strategy"> = {
  "fuel-warning": noRaceRoomStrategy,
  "fuel-to-finish": noRaceRoomStrategy,
  "push-now": noRaceRoomStrategy,
  "pit-lane": noRaceRoomStrategy,
};
