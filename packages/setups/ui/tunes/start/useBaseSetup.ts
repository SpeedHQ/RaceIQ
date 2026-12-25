import { useState } from "react";
import { useSetupsHost } from "../../host";
import type { LibraryTune, PlaceSetupError, PlacedSetup, StartCar, StartGameId, StartSetupFile, StartTrackOption } from "../../../contracts/start";
import { carFolder, filesForTrack, findCar, type TrackFile, wasRenamed } from "./matching";
import { readSetupFile, type ReadSetupFile } from "./setup-file";

type Messages = ReturnType<typeof useSetupsHost>["m"];

export type BaseSource = "game" | "library" | "file" | "later";

export type BaseChoice =
  | { source: "game"; path: string | null }
  | { source: "library"; tuneId: number | null }
  | { source: "file"; file: ReadSetupFile | null }
  | { source: "later" };

/** Whether a library setup still carries a game file RaceIQ can copy. */
export function hasGameSource(gameId: StartGameId, tune: LibraryTune): boolean {
  if (tune.gameFile !== "not-exportable" || gameId !== "ac-evo") return true;
  return typeof (tune.settings as { carSetupBase64?: unknown } | null | undefined)?.carSetupBase64 === "string";
}

function defaultChoice(exactPath: string | undefined, allowLater: boolean): BaseChoice {
  if (exactPath !== undefined) return { source: "game", path: exactPath };
  return allowLater ? { source: "later" } : { source: "game", path: null };
}

function missingChoice(m: Messages, gameId: StartGameId, choice: BaseChoice, matches: { absolutePath: string }[], tune: LibraryTune | undefined): string | null {
  if (choice.source === "game") return matches.some((file) => file.absolutePath === choice.path) ? null : m.experiment_missing_setup();
  if (choice.source === "library") return tune && hasGameSource(gameId, tune) ? null : m.experiment_missing_library();
  return choice.source === "file" && !choice.file ? m.experiment_missing_file() : null;
}

/** A new car or track invalidates the picked game file; a new car also invalidates a library pick and a file. */
function keptChoice(current: BaseChoice | null, changed: "car" | "track"): BaseChoice | null {
  if (current?.source === "game") return null;
  return changed === "car" && current?.source !== "later" ? null : current;
}

async function loadSetupFile({ m, gameId, file, inspect, cars, acceptFileCar, onRead, onError }: {
  m: Messages;
  gameId: StartGameId;
  file: File;
  inspect: Parameters<typeof readSetupFile>[3];
  cars: StartCar[];
  acceptFileCar: (fileCar: StartCar | undefined) => string | null;
  onRead: (read: ReadSetupFile) => void;
  onError: (message: string) => void;
}): Promise<void> {
  try {
    const read = await readSetupFile(m, gameId, file, inspect);
    const rejection = acceptFileCar(findCar(cars, read.carKey));
    if (rejection) onError(rejection);
    else onRead(read);
  } catch (cause) {
    onError(cause instanceof Error ? cause.message : m.experiment_setup_read_error());
  }
}

function carTunes(car: StartCar | undefined, tunes: LibraryTune[]): LibraryTune[] {
  return car ? tunes.filter((tune) => findCar([car], tune.carId)) : [];
}

function gameMatches(files: StartSetupFile[], car: StartCar | undefined, track: StartTrackOption | undefined, options: StartTrackOption[]): TrackFile[] {
  return car && track ? filesForTrack(files, car, track, options) : [];
}

function pickedTune(choice: BaseChoice, tunes: LibraryTune[]): LibraryTune | undefined {
  return choice.source === "library" ? tunes.find((candidate) => candidate.id === choice.tuneId) : undefined;
}

export function useBaseSetup({
  gameId,
  car,
  track,
  allowLater,
  initialChoice = null,
  acceptFileCar,
}: {
  gameId: StartGameId;
  car: StartCar | undefined;
  track: StartTrackOption | undefined;
  allowLater: boolean;
  initialChoice?: BaseChoice | null;
  /** Returns why a file naming this car is refused, or null to accept it. */
  acceptFileCar: (fileCar: StartCar | undefined) => string | null;
}) {
  const { m, useStartSetupFiles, useUserTunes, useInspectCarSetup, usePlaceSetup, usePlaceTune } = useSetupsHost();
  const setupFiles = useStartSetupFiles(gameId);
  const userTunes = useUserTunes(gameId);
  const inspect = useInspectCarSetup();
  const placeFile = usePlaceSetup();
  const placeTune = usePlaceTune();
  const [chosen, setChosen] = useState<BaseChoice | null>(initialChoice);
  const [savedAs, setSavedAs] = useState<PlacedSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blockedFields, setBlockedFields] = useState<string[] | null>(null);

  const trackOptions = setupFiles.data?.trackOptions ?? [];
  const matches = gameMatches(setupFiles.data?.files ?? [], car, track, trackOptions);
  const tunes = carTunes(car, (userTunes.data ?? []) as LibraryTune[]);
  const exact = matches.find((file) => !file.shared);
  const choice: BaseChoice = chosen ?? defaultChoice(exact?.absolutePath, allowLater);
  const tune = pickedTune(choice, tunes);

  const clearResult = () => {
    setSavedAs(null);
    setError(null);
    setBlockedFields(null);
  };
  const choose = (next: BaseChoice) => {
    setChosen(next);
    clearResult();
  };
  const forget = (changed: "car" | "track") => {
    setChosen((current) => keptChoice(current, changed));
    clearResult();
  };

  const takeFile = async (file: File | undefined) => {
    if (!file) return;
    clearResult();
    await loadSetupFile({
      m, gameId, file, inspect: inspect.mutateAsync, cars: setupFiles.data?.cars ?? [], acceptFileCar,
      onRead: (read) => choose({ source: "file", file: read }),
      onError: setError,
    });
  };

  const missing = missingChoice(m, gameId, choice, matches, tune);

  /** Copies the chosen library or file setup into the game, or returns undefined when there is nothing to copy. */
  const place = async (car: StartCar, track: StartTrackOption, useOriginal: boolean): Promise<PlacedSetup | undefined> => {
    if (choice.source === "library") {
      return tune && (await placeTune.mutateAsync({ gameId, tuneId: tune.id, trackFolder: track.folder, useOriginal }));
    }
    if (choice.source !== "file" || !choice.file) return undefined;
    return placeFile.mutateAsync({ gameId, carName: carFolder(gameId, car), trackName: track.folder, ...choice.file.payload });
  };

  const reportPlaceFailure = (failure: PlaceSetupError) => {
    if (failure.code === "edits-not-exportable") setBlockedFields(failure.fields ?? []);
    else setError(failure.code === "no-source-file" ? m.experiment_no_game_file() : m.experiment_copy_failed());
  };

  /** The setup path to create from, null for none, or undefined when the driver has to look at a notice first. */
  const resolve = async (useOriginal = false): Promise<string | null | undefined> => {
    if (choice.source === "later") return null;
    if (choice.source === "game") return choice.path;
    if (savedAs) return savedAs.absolutePath;
    if (!car || !track) return undefined;
    setError(null);
    setBlockedFields(null);
    try {
      const placed = await place(car, track, useOriginal);
      if (!placed) return undefined;
      if (!wasRenamed(placed)) return placed.absolutePath;
      setSavedAs(placed);
    } catch (cause) {
      reportPlaceFailure(cause as PlaceSetupError);
    }
    return undefined;
  };

  return {
    setupFiles,
    matches,
    tunes,
    tune,
    choice,
    choose,
    forget,
    takeFile,
    resolve,
    missing,
    savedAs,
    error,
    blockedFields,
    pending: inspect.isPending || placeFile.isPending || placeTune.isPending,
  };
}

export type BaseSetup = ReturnType<typeof useBaseSetup>;
