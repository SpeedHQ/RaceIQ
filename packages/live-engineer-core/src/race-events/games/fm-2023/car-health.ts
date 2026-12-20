import { tyreTemperatureFromSurface, waterTemperatureWithPitGate } from "../../detectors/car-health";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const fm2023CarHealth: AreaCallouts<"fm-2023", "car-health"> = {
  "tyre-temperature": supported(tyreTemperatureFromSurface),
  "water-temperature": noData(waterTemperatureWithPitGate),
  "damage-reported": notBuilt("no-game-branch", "fm-2023 has no damage signals"),
};
