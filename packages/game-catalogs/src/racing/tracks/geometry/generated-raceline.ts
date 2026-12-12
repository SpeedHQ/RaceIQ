import { resolve } from "node:path";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { getAMS2TrackLayout } from "@raceiq/game-ams2-metadata/track-boundaries";
import { bundledTrackDir } from "../resolve-name";

export const GENERATED_RACELINES_FILE = "generated-racelines.json";

/** Line position per edge station, right edge 0 to left edge 1000; -1 where the line does not cross the station. */
export interface GeneratedRaceline {
  stations: number;
  t: number[];
}

export interface GeneratedRacelines {
  margin: number;
  lines: Partial<Record<string, GeneratedRaceline>>;
}

const cache = new Map<string, GeneratedRacelines | null>();

export function acEvoFreeRoamRacelineKey(mapKey: string, routeId: string): string {
  return `free-roam/${mapKey}/${routeId}`;
}

export function ams2LayoutRacelineKey(layout: string): string {
  return `layout/${layout}`;
}

/** AMS2 ordinals share SVG layouts, so its lines are stored per layout rather than per track id. */
export function generatedRacelineKey(gameId: string, trackId: string): string | null {
  if (gameId !== "ams2") return trackId;
  const layout = getAMS2TrackLayout(Number(trackId));
  return layout ? ams2LayoutRacelineKey(layout) : null;
}

/**
 * Minimum-curvature line written by `bun run tracks:racelines` for every corridor, offered beside
 * any line the game ships. Stored as positions across each edge station, so it is rebuilt on the
 * edges actually served, including any telemetry alignment applied to them.
 */
export function getGeneratedRaceline(gameId: string, key: string, leftEdge: Point[], rightEdge: Point[]): Point[] | null {
  let file = cache.get(gameId);
  if (file === undefined) {
    const content = readDataFile(resolve(bundledTrackDir(gameId), GENERATED_RACELINES_FILE));
    file = content ? (JSON.parse(content) as GeneratedRacelines) : null;
    cache.set(gameId, file);
  }
  const line = file?.lines[key];
  if (!line || line.stations !== leftEdge.length || rightEdge.length !== leftEdge.length) return null;
  const points: Point[] = [];
  line.t.forEach((t, i) => {
    if (t >= 0) points.push({ x: rightEdge[i].x + ((leftEdge[i].x - rightEdge[i].x) * t) / 1000, z: rightEdge[i].z + ((leftEdge[i].z - rightEdge[i].z) * t) / 1000 });
  });
  return points;
}
