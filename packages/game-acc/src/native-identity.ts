import { STATIC } from "@raceiq/capture-formats/acc/structs";
import { getAccCarByModel } from "@raceiq/game-acc-metadata/racing/cars/acc";
import { getAccTrackByName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { readWString } from "./utils";

export function readAccCarModel(staticData: Buffer): string {
  return readWString(staticData, STATIC.carModel.offset, STATIC.carModel.size);
}

export function readAccTrackName(staticData: Buffer): string {
  return readWString(staticData, STATIC.track.offset, STATIC.track.size);
}

/** Catalog ID of a native car model; the model itself identifies cars the catalog lacks. */
export function accCarId(model: string): string {
  return String(getAccCarByModel(model)?.id ?? model);
}

/** Catalog ID of a native track name; the name itself identifies tracks the catalog lacks. */
export function accTrackId(trackName: string): string {
  return String(getAccTrackByName(trackName)?.id ?? trackName);
}
