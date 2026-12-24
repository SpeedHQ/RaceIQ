import type { TuneCategory } from "@raceiq/shared/racing/tuning/types";
import type { TuneSettings } from "@raceiq/shared/racing/tuning/types";

// Tune form domain types.
export interface TuneFormData {
  gameId: "fm-2023";
  name: string;
  author: string;
  carId: string;
  category: TuneCategory;
  description: string;
  settings: TuneSettings;
  unitSystem: "metric" | "imperial";
}
