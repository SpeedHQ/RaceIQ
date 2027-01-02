import { damageReportedFromZones, iracingEngineWarningGate, tyreTemperatureFromCore, waterTemperature } from "../../detectors/car-health";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

const damage = damageReportedFromZones("iracing", [
  "engine.engine-warnings",
  "race.pit-service.mandatory-repair-time-remaining",
  "race.pit-service.optional-repair-time-remaining",
] as const, iracingEngineWarningGate);

export const iracingCarHealth: AreaCallouts<"iracing", "car-health"> = {
  "tyre-temperature": noData(tyreTemperatureFromCore),
  "tyre-worn": notBuilt("no-game-branch", "iRacing only measures tire wear in the pits, never on track"),
  "water-temperature": supported(waterTemperature),
  "damage-reported": supported(damage),
};
