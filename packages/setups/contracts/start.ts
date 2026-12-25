import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

export type StartGameId = "acc" | "ac-evo";

export interface StartCar {
  model: string;
  name: string;
  carId: string;
}

export interface StartTrackOption {
  trackId: string;
  folder: string;
  name: string;
}

export interface StartSetupFile {
  carModel: string;
  trackName: string;
  fileName: string;
  absolutePath: string;
  modifiedAt: string;
}

export interface StartSetupFiles {
  baseDir: string | null;
  expectedDir: string;
  files: StartSetupFile[];
  cars: StartCar[];
  trackOptions: StartTrackOption[];
}

export interface SetupCandidate {
  path: string;
  fileName: string;
  trackFolder: string;
  modifiedAt: string;
  match: "exact" | "shared-folder" | "other-track";
  change: "new" | "modified";
  versionId: number | null;
}

export interface PlacedSetup {
  absolutePath: string;
  carModel: string;
  trackName: string;
  fileName: string;
  placed: boolean;
}

export interface PlaceTuneInput {
  gameId: StartGameId;
  tuneId: number;
  trackFolder: string;
  useOriginal?: boolean;
}

export interface CopySetupInput {
  gameId: StartGameId;
  carName: string;
  trackName: string;
  sourcePath: string;
}

export type PlaceSetupError = Error & { code?: string; fields?: string[] };

export interface LibraryTune {
  id: number;
  name: string;
  carId: string;
  trackId?: string | null;
  gameFile?: "present" | "library-only" | "not-exportable";
  settings?: unknown;
}

export interface InitialSetup {
  tuneId: number;
  carId: string;
  trackId: string | null;
}

export interface StartHost {
  useStartSetupFiles: (gameId: StartGameId | null) => UseQueryResult<StartSetupFiles, Error>;
  useSetupCandidates: (experimentId: number) => UseQueryResult<SetupCandidate[], Error>;
  usePlaceTune: () => UseMutationResult<PlacedSetup, PlaceSetupError, PlaceTuneInput, unknown>;
  useCopySetup: () => UseMutationResult<PlacedSetup, PlaceSetupError, CopySetupInput, unknown>;
}
