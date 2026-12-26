import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import type { SetupRangeProvider, SetupRange } from "@raceiq/game-sdk/games/types";
import { getAcEvoCarByDisplayName } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import acEvoRangesJson from "@raceiq/game-ac-evo-metadata/setup-ranges.json" with { type: "json" };

const AC_EVO_CAR_RANGES = acEvoRangesJson as unknown as Record<string, Record<string, SetupRange>>;

/** Extracted per-car AC Evo ranges, addressed by slug or display name. */
export const acEvoSetupRanges: SetupRangeProvider = {
  forCar(carModel) {
    const direct = AC_EVO_CAR_RANGES[carModel];
    if (direct) return direct;
    const car = getAcEvoCarByDisplayName(carModel);
    return (car && AC_EVO_CAR_RANGES[acEvoCarImageModel(car.model)]) ?? null;
  },
};
