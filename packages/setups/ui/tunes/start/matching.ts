import type { StartCar, StartGameId, StartSetupFile, StartTrackOption } from "../../../contracts/start";

const normalise = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");

export function findCar(cars: StartCar[], key: string | null | undefined): StartCar | undefined {
  if (!key) return undefined;
  const wanted = normalise(key);
  return cars.find((car) => car.carId === key) ?? cars.find((car) => normalise(car.model) === wanted || normalise(car.name) === wanted);
}

export function carFolder(gameId: StartGameId, car: StartCar): string {
  return gameId === "ac-evo" ? car.name : car.model;
}

export function isCarFile(car: StartCar, file: StartSetupFile): boolean {
  const folder = normalise(file.carModel);
  return folder === normalise(car.model) || folder === normalise(car.name);
}

export interface TrackFile extends StartSetupFile {
  shared: boolean;
}

/** The car's setups usable on this layout, newest first. `shared` marks a folder several layouts write to. */
export function filesForTrack(files: StartSetupFile[], car: StartCar, track: StartTrackOption, options: StartTrackOption[]): TrackFile[] {
  const folder = normalise(track.folder);
  const layout = normalise(track.name);
  const sharedFolder = options.filter((option) => normalise(option.folder) === folder).length > 1;
  return files
    .flatMap((file) => {
      const fileFolder = normalise(file.trackName);
      if (!isCarFile(car, file) || (fileFolder !== folder && fileFolder !== layout)) return [];
      return [{ ...file, shared: sharedFolder && fileFolder === folder }];
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function setupFolderPath(expectedDir: string, ...segments: string[]): string {
  const separator = expectedDir.includes("\\") ? "\\" : "/";
  return [expectedDir.replace(/[\\/]+$/, ""), ...segments].join(separator);
}

export function wasRenamed(result: { placed: boolean; fileName: string }): boolean {
  return result.placed && / \(\d+\)\.[^.]+$/.test(result.fileName);
}
