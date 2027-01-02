import { tyreWornInRace } from "../../detectors/tyre-wear";
import { supported, type AreaCallouts } from "../../types";

export const raceroomTyreWorn: Pick<AreaCallouts<"raceroom", "car-health">, "tyre-worn"> = {
  "tyre-worn": supported(tyreWornInRace),
};
