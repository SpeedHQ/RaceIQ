import { rainChangedFromRainIntensity } from "../../detectors/conditions";
import { noData, type AreaCallouts } from "../../types";

export const fm2023Conditions: AreaCallouts<"fm-2023", "conditions"> = {
  "rain-changed": noData(rainChangedFromRainIntensity),
};
