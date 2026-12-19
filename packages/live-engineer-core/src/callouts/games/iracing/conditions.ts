import { rainChangedFromRainIntensity } from "../../blocks/conditions";
import { noData, type AreaCallouts } from "../../types";

export const iracingConditions: AreaCallouts<"iracing", "conditions"> = {
  "rain-changed": noData(rainChangedFromRainIntensity),
};
