import type { SetupContentSection } from "@raceiq/shared/racing/setups/content";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export type * from "./types";
export type * from "./start";

export type ImportableLap = LapMeta & { setupFingerprint?: string | null; setupSummary?: string | null };
export type SetupFileContentResult = {
  fileName: string;
  kind: "json" | "carsetup";
  presetId: string | null;
  formatted: string | null;
  sections: SetupContentSection[] | null;
  setup: Record<string, unknown> | null;
  error?: string;
};
export type InspectedCarSetup = {
  presetId: string | null;
  carModel: string | null;
  carName: string | null;
  knownCar: boolean;
  sections: SetupContentSection[];
  knobs: Record<string, number>;
};
export type PlaceSetupInput = {
  gameId: "acc" | "ac-evo";
  carName: string;
  trackName: string;
  fileName: string;
  content?: unknown;
  contentBase64?: string;
};
export type ImportTuneFileInput = {
  gameId: "acc" | "ac-evo";
  filePath?: string;
  fileName?: string;
  contentBase64?: string;
  name?: string;
  author?: string;
  carId: string;
  category?: string;
};
