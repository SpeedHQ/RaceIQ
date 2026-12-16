import { resolve } from "node:path";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";
import { getIRacingTrack } from "./catalogs/iracing";
import { iRacingTrackMapPath, parseIRacingTrackMap } from "./track-map-file";

const outlineCache = new Map<number, Point[] | null>();

function loadOutline(ordinal: number): Point[] | null {
  const lengthKm = getIRacingTrack(ordinal)?.lengthKm;
  const content = readDataFile(iRacingTrackMapPath(resolve(gameCatalogDir("iracing"), "track-maps"), ordinal));
  if (!lengthKm || lengthKm <= 0 || !content) return null;
  const points = parseIRacingTrackMap(content)?.points;
  if (!points || points.length < 20) return null;
  const closed = [...points, points[0]!];
  let sourceLength = 0;
  for (let i = 1; i < closed.length; i++) sourceLength += Math.hypot(closed[i]!.x - closed[i - 1]!.x, closed[i]!.z - closed[i - 1]!.z);
  if (!(sourceLength > 0)) return null;
  // The official map is in image space; the catalogue length is the only metric reference.
  const scale = lengthKm * 1000 / sourceLength;
  return closed.map(({ x, z }) => ({ x: x * scale, z: z * scale }));
}

/** Closed centreline of an iRacing layout's bundled official map, scaled to its catalogue length in metres. */
export function getIRacingOfficialOutline(ordinal: number): Point[] | null {
  if (!outlineCache.has(ordinal)) outlineCache.set(ordinal, loadOutline(ordinal));
  return outlineCache.get(ordinal) ?? null;
}
