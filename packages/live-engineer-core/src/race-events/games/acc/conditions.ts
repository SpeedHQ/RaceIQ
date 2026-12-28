import { rainChangedFromRainCode } from "../../detectors/conditions";
import { supported, type AreaCallouts } from "../../types";

export const accConditions: AreaCallouts<"acc", "conditions"> = {
  "rain-changed": supported(rainChangedFromRainCode),
};
