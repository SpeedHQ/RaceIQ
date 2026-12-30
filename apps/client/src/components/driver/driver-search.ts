import { DRIVER_TRAIT_IDS, type DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

interface DriverSearch {
  trait?: DriverTraitId;
}

export function validateDriverSearch(search: Record<string, unknown>): DriverSearch {
  return { trait: DRIVER_TRAIT_IDS.find((id) => id === search.trait) };
}
