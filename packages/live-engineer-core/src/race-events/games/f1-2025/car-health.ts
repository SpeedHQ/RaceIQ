import { damageReportedFromZones, tyreTemperatureFromCore, waterTemperatureWithPitGate } from "../../detectors/car-health";
import { tyreWornUntilLastCountedLap } from "../../detectors/tyre-wear";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

const damage = damageReportedFromZones("f1-2025", [
  "damage.front-left-wing-damage",
  "damage.front-right-wing-damage",
  "damage.rear-wing-damage",
  "damage.floor-damage",
  "damage.diffuser-damage",
  "damage.sidepod-damage",
  "damage.engine-damage",
  "inputs.gear-box-damage",
  "damage.tyres-damage",
  "damage.brakes-damage",
  "damage.drs-fault",
  "damage.ers-fault",
  "engine.engine-blown",
  "engine.engine-seized",
] as const);

export const f12025CarHealth: AreaCallouts<"f1-2025", "car-health"> = {
  "tyre-temperature": supported(tyreTemperatureFromCore, {
    "tyres-normal": notBuilt("no-game-branch", "core-temperature tyres never announce the normal band"),
  }),
  "tyre-worn": supported(tyreWornUntilLastCountedLap),
  "water-temperature": noData(waterTemperatureWithPitGate),
  "damage-reported": supported(damage),
};
