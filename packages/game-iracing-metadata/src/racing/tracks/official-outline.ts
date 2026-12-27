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
  let sourceLength = 0;
  for (let i = 1; i < points.length; i++) sourceLength += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.z - points[i - 1]!.z);
  const gap = Math.hypot(points[0]!.x - points.at(-1)!.x, points[0]!.z - points.at(-1)!.z);
  const pointToPoint = gap > sourceLength * 0.1;
  if (!pointToPoint) sourceLength += gap;
  if (!(sourceLength > 0)) return null;
  // The official map is in image space; the catalogue length is the only metric reference.
  const scale = lengthKm * 1000 / sourceLength;
  return (pointToPoint ? points : [...points, points[0]!]).map(({ x, z }) => ({ x: x * scale, z: z * scale }));
}

/** Centreline of an iRacing layout's bundled official map, closed unless the route is point-to-point, scaled to its catalogue length in metres. */
export function getIRacingOfficialOutline(ordinal: number): Point[] | null {
  if (!outlineCache.has(ordinal)) outlineCache.set(ordinal, loadOutline(ordinal));
  return outlineCache.get(ordinal) ?? null;
}
