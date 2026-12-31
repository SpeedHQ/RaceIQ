import { loadKunosCarCatalog } from "@raceiq/shared/racing/cars/kunos-catalog";
import { parseKunosTrackCatalog } from "@raceiq/shared/racing/tracks/catalogs/kunos";
import { readCatalogText } from "@raceiq/shared/platform/runtime/game-catalog";

const normalize = (name: string) => name.toLowerCase().replace(/[-_\s]/g, "");

// Loaded with the parser, because the lookups below run for every telemetry frame.
const carsByModel = loadKunosCarCatalog("acc").byModel;
const tracks = Array.from(parseKunosTrackCatalog(readCatalogText("acc", "tracks.csv")).values(), ({ id, name }) => ({ id, key: normalize(name) }));
let lastTrack: { name: string; track: { id: number } | undefined } | undefined;

export function getAccParserCarByModel(model: string): { id: number } | undefined {
  return carsByModel.get(model);
}

/** Consecutive frames name the same track, so only a new name is compared with the catalog. */
export function getAccParserTrackByName(name: string): { id: number } | undefined {
  if (lastTrack?.name === name) return lastTrack.track;
  const needle = normalize(name);
  const track = tracks.find(({ key }) => key === needle || key.includes(needle) || needle.includes(key));
  lastTrack = { name, track };
  return track;
}
