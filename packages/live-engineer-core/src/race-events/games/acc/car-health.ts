import { damageReportedFromZones, tyreTemperatureFromCore, waterTemperatureWithPitGate } from "../../detectors/car-health";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const damage = damageReportedFromZones("acc", [
  "damage.car-damage-front",
  "damage.car-damage-rear",
  "damage.car-damage-left",
  "damage.car-damage-right",
  "damage.car-damage-centre",
] as const);

export const accCarHealth: AreaCallouts<"acc", "car-health"> = {
  "tyre-temperature": supported(tyreTemperatureFromCore, {
    "tyres-normal": notBuilt("no-game-branch", "core-temperature tyres never announce the normal band"),
  }),
  "tyre-worn": notBuilt("no-game-branch", "ACC does not report tire wear"),
  "water-temperature": supported(waterTemperatureWithPitGate),
  "damage-reported": supported(damage),
};
