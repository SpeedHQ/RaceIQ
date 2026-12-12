import { resolve } from "node:path";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";
import { getIRacingTrack } from "./catalogs/iracing";

const outlineCache = new Map<number, Point[] | null>();

function isPoint(value: unknown): value is Point {
  return !!value && typeof value === "object" && "x" in value && "z" in value
    && typeof value.x === "number" && Number.isFinite(value.x) && typeof value.z === "number" && Number.isFinite(value.z);
}

function loadOutline(ordinal: number): Point[] | null {
  const lengthKm = getIRacingTrack(ordinal)?.lengthKm;
  const content = readDataFile(resolve(gameCatalogDir("iracing"), "track-maps", `${ordinal}.json`));
  if (!lengthKm || lengthKm <= 0 || !content) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    const raw: unknown[] = parsed && typeof parsed === "object" && "points" in parsed && Array.isArray(parsed.points) ? parsed.points : [];
    const points = raw.filter(isPoint);
    if (points.length < 20 || points.length !== raw.length) return null;
    const closed = [...points, points[0]!];
    let sourceLength = 0;
    for (let i = 1; i < closed.length; i++) sourceLength += Math.hypot(closed[i]!.x - closed[i - 1]!.x, closed[i]!.z - closed[i - 1]!.z);
    if (!(sourceLength > 0)) return null;
    // The official map is in image space; the catalogue length is the only metric reference.
    const scale = lengthKm * 1000 / sourceLength;
    return closed.map(({ x, z }) => ({ x: x * scale, z: z * scale }));
  } catch {
    return null;
  }
}

/** Closed centreline of an iRacing layout's bundled official map, scaled to its catalogue length in metres. */
export function getIRacingOfficialOutline(ordinal: number): Point[] | null {
  if (!outlineCache.has(ordinal)) outlineCache.set(ordinal, loadOutline(ordinal));
  return outlineCache.get(ordinal) ?? null;
}
