import { rainChangedFromRainIntensity } from "../../blocks/conditions";
import { supported, type AreaCallouts } from "../../types";

export const lmuConditions: AreaCallouts<"lmu", "conditions"> = {
  "rain-changed": supported(rainChangedFromRainIntensity),
};
