import { AC_EVO_FREE_ROAM_MAPS, getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { fmTrackCatalog } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { getF1Tracks } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import { getAMS2LayoutBoundaries, getAMS2Layouts, getAMS2TrackLayout } from "@raceiq/game-ams2-metadata/track-boundaries";
import { ams2TrackCatalog } from "@raceiq/game-ams2-metadata/index";
import { lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { getLMUTrackBoundaries } from "@raceiq/game-lmu-metadata/track-boundaries";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { acEvoFreeRoamRacelineKey, ams2LayoutRacelineKey, generatedRacelineSource, type GeneratedRacelineSource } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { isAcEvoTouristLayout, parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getTrackRacelineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

export interface RacingLineCorridor {
  gameId: string;
  /** Key the line is stored under: track id, AMS2 layout key, or free-roam route key. */
  key: string;
  /** SVG whose paths supply this corridor's edges and store its generated line; null when the key resolves to none. */
  source: GeneratedRacelineSource | null;
  /** Track id the boundary endpoint serves this corridor under; null when no catalogue id maps to it. */
  trackId: string | null;
  leftEdge: Point[];
  rightEdge: Point[];
  closed: boolean;
  /** The game ships its own racing line for this corridor; the generated one is offered as an alternative. */
  hasNativeLine: boolean;
}

const trackIds: Record<string, () => string[]> = {
  acc: () => [...getAccTracks().keys()].map(String),
  "ac-evo": () => [...getAcEvoTracks().keys()],
  "fm-2023": () => [...fmTrackCatalog.keys()].map(String),
  "f1-2025": () => [...getF1Tracks().keys()].map(String),
  lmu: () => lmuTrackCatalog.map((track) => track.id),
};

const pairedEdges = (leftEdge: Point[], rightEdge: Point[]) => leftEdge.length >= 10 && leftEdge.length === rightEdge.length;

function* catalogCorridors(): Generator<RacingLineCorridor> {
  for (const [gameId, ids] of Object.entries(trackIds)) {
    for (const trackId of ids()) {
      if (gameId === "ac-evo" && isAcEvoTouristLayout(parseAcEvoTrackId(trackId))) continue;
      const boundary = getTrackBoundariesById(trackId, gameId);
      if (!boundary || !pairedEdges(boundary.leftEdge, boundary.rightEdge)) continue;
      const hasNativeLine = gameId === "lmu" ? !!getLMUTrackBoundaries(trackId)?.raceLine?.length : !!getTrackRacelineById(trackId, gameId);
      yield { gameId, key: trackId, source: generatedRacelineSource(gameId, trackId), trackId, leftEdge: boundary.leftEdge, rightEdge: boundary.rightEdge, closed: true, hasNativeLine };
    }
  }
}

function* ams2Corridors(): Generator<RacingLineCorridor> {
  const ams2TrackIds = new Map<string, string>();
  for (const track of ams2TrackCatalog) {
    const layout = getAMS2TrackLayout(Number(track.id));
    if (layout && !ams2TrackIds.has(layout)) ams2TrackIds.set(layout, track.id);
  }
  for (const layout of getAMS2Layouts()) {
    const boundary = getAMS2LayoutBoundaries(layout);
    if (!boundary || !pairedEdges(boundary.leftEdge, boundary.rightEdge)) continue;
    const key = ams2LayoutRacelineKey(layout);
    yield { gameId: "ams2", key, source: generatedRacelineSource("ams2", key), trackId: ams2TrackIds.get(layout) ?? null, leftEdge: boundary.leftEdge, rightEdge: boundary.rightEdge, closed: true, hasNativeLine: false };
  }
}

function* freeRoamCorridors(): Generator<RacingLineCorridor> {
  for (const map of AC_EVO_FREE_ROAM_MAPS) {
    for (const route of getAllAcEvoFreeRoamRoutes(map)) {
      if (!pairedEdges(route.leftEdge, route.rightEdge)) continue;
      const key = acEvoFreeRoamRacelineKey(map.key, route.id);
      yield { gameId: "ac-evo", key, source: generatedRacelineSource("ac-evo", key), trackId: null, leftEdge: route.leftEdge, rightEdge: route.rightEdge, closed: false, hasNativeLine: false };
    }
  }
}

/** Every bundled track, AMS2 layout and AC Evo free-roam route whose paired edges can hold a racing line. */
export function* racingLineCorridors(): Generator<RacingLineCorridor> {
  yield* catalogCorridors();
  yield* ams2Corridors();
  yield* freeRoamCorridors();
}
