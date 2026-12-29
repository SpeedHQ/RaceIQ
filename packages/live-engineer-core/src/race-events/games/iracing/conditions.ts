import { rainChangedFromRainPercent } from "../../detectors/conditions";
import { supported, type AreaCallouts } from "../../types";

export const iracingConditions: AreaCallouts<"iracing", "conditions"> = {
  "rain-changed": supported(rainChangedFromRainPercent),
};
