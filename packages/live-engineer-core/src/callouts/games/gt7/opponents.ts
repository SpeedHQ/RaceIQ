import { notBuilt, type AreaCallouts } from "../../types";

const cell = notBuilt("no-game-branch", "GT7 has no Race Engineer trigger branch");

export const gt7Opponents: AreaCallouts<"gt7", "opponents"> = {
  "gap-trend": cell,
  "battle-ahead": cell,
  incident: cell,
  hazard: cell,
  "opponent-lap-completed": cell,
  "multiclass-traffic": cell,
  "driver-changed": cell,
  "proximity-spotter": cell,
  "spotter-position": cell,
};
