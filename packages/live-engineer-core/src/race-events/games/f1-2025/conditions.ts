import { rainChangedFromWeatherType } from "../../detectors/conditions";
import { supported, type AreaCallouts } from "../../types";

export const f12025Conditions: AreaCallouts<"f1-2025", "conditions"> = {
  "rain-changed": supported(rainChangedFromWeatherType),
};
