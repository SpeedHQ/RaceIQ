import { notBuilt, type AreaCallouts } from "../../types";

export const gt7CarHealth: AreaCallouts<"gt7", "car-health"> = {
  "tyre-temperature": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "tyre-worn": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "water-temperature": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "damage-reported": notBuilt("no-game-branch", "gt7 has no callout branches"),
};
