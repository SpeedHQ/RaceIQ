import { damageReportedFromZones, tyreTemperatureFromSurface } from "../../detectors/car-health";
import { tyreWornUntilFinishStatus } from "../../detectors/tyre-wear";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const damage = damageReportedFromZones("lmu", [
  "tires.wheel-flat",
  "tires.wheel-detached",
] as const);

export const lmuCarHealth: AreaCallouts<"lmu", "car-health"> = {
  "tyre-temperature": supported(tyreTemperatureFromSurface),
  "tyre-worn": supported(tyreWornUntilFinishStatus({ finishedCode: 1 })),
  "water-temperature": notBuilt("no-game-branch", "lmu has no coolant temperature callout"),
  "damage-reported": supported(damage),
};
