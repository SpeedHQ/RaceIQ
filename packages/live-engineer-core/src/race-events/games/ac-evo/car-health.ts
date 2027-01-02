import { damageReportedFromZones, tyreTemperatureFromCoreAtMidLap, waterTemperatureWithPitGate } from "../../detectors/car-health";
import { tyreWornUntilRaceClockLap } from "../../detectors/tyre-wear";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const damage = damageReportedFromZones("ac-evo", [
  "damage.car-damage-front",
  "damage.car-damage-rear",
  "damage.car-damage-left",
  "damage.car-damage-right",
  "damage.suspension-damage",
] as const);

export const acEvoCarHealth: AreaCallouts<"ac-evo", "car-health"> = {
  "tyre-temperature": supported(tyreTemperatureFromCoreAtMidLap, {
    "tyres-normal": notBuilt("no-game-branch", "core-temperature tyres never announce the normal band"),
  }),
  "tyre-worn": supported(tyreWornUntilRaceClockLap),
  "water-temperature": supported(waterTemperatureWithPitGate),
  "damage-reported": supported(damage),
};
