import type { FmCarSpecs } from "@raceiq/game-fm-2023-metadata/racing/cars/fm-specs";

export interface Car {
  id: string;
  /** Year, make and model. */
  name: string;
  year: number;
  make: string;
  model: string;
  specs?: FmCarSpecs;
}
