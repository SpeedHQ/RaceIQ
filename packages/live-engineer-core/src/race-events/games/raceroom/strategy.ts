import { notBuilt, type AreaCallouts } from "../../types";

const noFuelProjection = notBuilt("no-game-branch", "no fuel projection is built for RaceRoom");

export const raceroomStrategy: AreaCallouts<"raceroom", "strategy"> = {
  "fuel-warning": noFuelProjection,
  "fuel-to-finish": noFuelProjection,
  "push-now": noFuelProjection,
  "pit-lane": notBuilt("no-game-branch", "the game sends pit road status, but pit lane calls do not use it yet"),
};
