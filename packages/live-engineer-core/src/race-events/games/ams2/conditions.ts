import { notBuilt, type AreaCallouts } from "../../types";

export const ams2Conditions: AreaCallouts<"ams2", "conditions"> = {
  "rain-changed": notBuilt("no-game-branch", "ams2 has no rain callout"),
};
