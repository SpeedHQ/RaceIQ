import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";
import { loadGeneratedRaceLine } from "@raceiq/shared/racing/tracks/geometry/native-svg";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { AC_EVO_FREE_ROAM_MAPS, getAcEvoSharedTrackName } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { isAcEvoTouristLayout, parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getAMS2TrackLayout } from "@raceiq/game-ams2-metadata/track-boundaries";
import { lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { getBundledTrackName } from "../resolve-name";

const FREE_ROAM_PREFIX = "free-roam/";
const AMS2_LAYOUT_PREFIX = "layout/";

/** The SVG that stores a generated line; `routeId` selects one path by `data-route` when the SVG holds several. */
export interface GeneratedRacelineSource {
  file: string;
  routeId: string | null;
}

let ams2TrackSvgByLayout: Map<string, string> | undefined;

export function acEvoFreeRoamRacelineKey(mapKey: string, routeId: string): string {
  return `${FREE_ROAM_PREFIX}${mapKey}/${routeId}`;
}

export function ams2LayoutRacelineKey(layout: string): string {
  return `${AMS2_LAYOUT_PREFIX}${layout}`;
}

/** AMS2 ordinals share SVG layouts, so its lines are stored per layout rather than per track id. */
export function generatedRacelineKey(gameId: string, trackId: string): string | null {
  if (gameId !== "ams2") return trackId;
  const layout = getAMS2TrackLayout(Number(trackId));
  return layout ? ams2LayoutRacelineKey(layout) : null;
}

function ams2LayoutSvg(layout: string): string | null {
  if (!ams2TrackSvgByLayout) {
    const content = readDataFile(resolve(gameAssetsDir("ams2"), "tracks.json"));
    const tracks: { layout: string; trackSvg: string }[] = content ? JSON.parse(content).tracks : [];
    ams2TrackSvgByLayout = new Map(tracks.map((track) => [track.layout, track.trackSvg]));
  }
  const trackSvg = ams2TrackSvgByLayout.get(layout);
  return trackSvg ? resolve(gameAssetsDir("ams2"), trackSvg) : null;
}

function freeRoamSource(key: string): GeneratedRacelineSource | null {
  const [mapKey, routeId] = key.slice(FREE_ROAM_PREFIX.length).split("/");
  const map = AC_EVO_FREE_ROAM_MAPS.find((candidate) => candidate.key === mapKey);
  return map && routeId ? { file: resolve(gameAssetsDir("ac-evo"), map.mapSvg), routeId } : null;
}

function acEvoTrackSource(trackId: string): GeneratedRacelineSource | null {
  if (isAcEvoTouristLayout(parseAcEvoTrackId(trackId))) return null;
  const slug = getAcEvoSharedTrackName(trackId);
  if (!slug) return null;
  const native = resolve(gameAssetsDir("ac-evo"), "tracks", `${slug}.track.svg`);
  return { file: existsSync(native) ? native : resolve(gameAssetsDir("acc"), "tracks", `${slug}.track.svg`), routeId: null };
}

/** The SVG a corridor's edges are read from, mirroring each game's boundary loader; null when it has none. */
export function generatedRacelineSource(gameId: string, key: string): GeneratedRacelineSource | null {
  if (gameId === "ams2") {
    const file = key.startsWith(AMS2_LAYOUT_PREFIX) ? ams2LayoutSvg(key.slice(AMS2_LAYOUT_PREFIX.length)) : null;
    return file ? { file, routeId: null } : null;
  }
  if (gameId === "lmu") {
    const track = lmuTrackCatalog.find((candidate) => candidate.id === key);
    return track ? { file: resolve(gameAssetsDir("lmu"), track.boundariesSvg), routeId: null } : null;
  }
  if (gameId === "ac-evo") return key.startsWith(FREE_ROAM_PREFIX) ? freeRoamSource(key) : acEvoTrackSource(key);
  const slug = getBundledTrackName(gameId, Number(key));
  return slug ? { file: resolve(gameAssetsDir(gameId), "tracks", `${slug}.track.svg`), routeId: null } : null;
}

/**
 * Minimum-curvature line written by `bun run tracks:racelines` into the corridor's source SVG,
 * offered beside any line the game ships.
 */
export function getGeneratedRaceline(gameId: string, key: string): Point[] | null {
  const source = generatedRacelineSource(gameId, key);
  return source ? loadGeneratedRaceLine(source.file, source.routeId) : null;
}
