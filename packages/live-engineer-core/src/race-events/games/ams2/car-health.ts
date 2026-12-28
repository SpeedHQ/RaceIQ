import { damageReportedFromZones, tyreTemperatureFromSurface } from "../../detectors/car-health";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const damage = damageReportedFromZones("ams2", [
  "damage.engine-damage",
  "damage.brakes-damage",
  "damage.suspension-damage",
  "damage.aero-damage",
] as const);

export const ams2CarHealth: AreaCallouts<"ams2", "car-health"> = {
  "tyre-temperature": supported(tyreTemperatureFromSurface),
  "water-temperature": notBuilt("no-game-branch", "ams2 has no coolant temperature callout"),
  "damage-reported": supported(damage),
};
