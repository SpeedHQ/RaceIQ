import { rainChangedFromRainIntensity } from "../../detectors/conditions";
import { noData, type AreaCallouts } from "../../types";

export const acEvoConditions: AreaCallouts<"ac-evo", "conditions"> = {
  "rain-changed": noData(rainChangedFromRainIntensity),
};
