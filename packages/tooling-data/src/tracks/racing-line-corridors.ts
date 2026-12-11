import { AC_EVO_FREE_ROAM_MAPS, getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { fmTrackCatalog } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { getF1Tracks } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import { ams2TrackCatalog } from "@raceiq/game-ams2-metadata/index";
import { lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { getLMUTrackBoundaries } from "@raceiq/game-lmu-metadata/track-boundaries";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { acEvoFreeRoamRacelineKey } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { getTrackRacelineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

export interface RacingLineCorridor {
  gameId: string;
  /** Track id, or the free-roam route key for a point-to-point route. */
  key: string;
  leftEdge: Point[];
  rightEdge: Point[];
  closed: boolean;
  /** The game ships its own racing line for this corridor. */
  hasNativeLine: boolean;
}

const trackIds: Record<string, () => string[]> = {
  acc: () => [...getAccTracks().keys()].map(String),
  "ac-evo": () => [...getAcEvoTracks().keys()],
  "fm-2023": () => [...fmTrackCatalog.keys()].map(String),
  "f1-2025": () => [...getF1Tracks().keys()].map(String),
  ams2: () => ams2TrackCatalog.map((track) => track.id),
  lmu: () => lmuTrackCatalog.map((track) => track.id),
};

/** Every bundled track and AC Evo free-roam route whose paired edges can hold a racing line. */
export function* racingLineCorridors(): Generator<RacingLineCorridor> {
  for (const [gameId, ids] of Object.entries(trackIds)) {
    for (const trackId of ids()) {
      const boundary = getTrackBoundariesById(trackId, gameId);
      if (!boundary || boundary.leftEdge.length < 10 || boundary.leftEdge.length !== boundary.rightEdge.length) continue;
      const hasNativeLine = gameId === "lmu" ? !!getLMUTrackBoundaries(trackId)?.raceLine?.length : !!getTrackRacelineById(trackId, gameId);
      yield { gameId, key: trackId, leftEdge: boundary.leftEdge, rightEdge: boundary.rightEdge, closed: true, hasNativeLine };
    }
  }
  for (const map of AC_EVO_FREE_ROAM_MAPS) {
    for (const route of getAllAcEvoFreeRoamRoutes(map)) {
      if (route.leftEdge.length < 10 || route.leftEdge.length !== route.rightEdge.length) continue;
      yield { gameId: "ac-evo", key: acEvoFreeRoamRacelineKey(map.key, route.id), leftEdge: route.leftEdge, rightEdge: route.rightEdge, closed: false, hasNativeLine: false };
    }
  }
}
