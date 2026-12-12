import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { findAcEvoFreeRoamRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { acEvoFreeRoamRacelineKey, generatedRacelineKey, getGeneratedRaceline } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { getTrackRacelineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getLMUTrackBoundaries } from "@raceiq/game-lmu-metadata/track-boundaries";

/** `raceLine` keeps the game's own line first; `generatedRaceLine` is always the minimum-curvature one. */
function raceLines(gameLine: Point[] | null | undefined, generated: Point[] | null) {
  const hasGameLine = (gameLine?.length ?? 0) > 1;
  return {
    raceLine: hasGameLine ? gameLine! : generated,
    generatedRaceLine: generated,
    raceLineSource: hasGameLine ? "game" as const : generated ? "generated" as const : null,
  };
}

type XZ = { x: number; z: number };

function edgeMidpoints(leftEdge: XZ[], rightEdge: XZ[]): XZ[] {
  const length = Math.min(leftEdge.length, rightEdge.length);
  return Array.from({ length }, (_, i) => ({
    x: (leftEdge[i].x + rightEdge[i].x) / 2,
    z: (leftEdge[i].z + rightEdge[i].z) / 2,
  }));
}

function lmuBoundariesBody(trackId: string) {
  const boundaries = getLMUTrackBoundaries(trackId);
  return boundaries ? { ...boundaries, ...raceLines(boundaries.raceLine, getGeneratedRaceline("lmu", trackId, boundaries.leftEdge, boundaries.rightEdge)), coordSystem: "lmu" } : null;
}

function freeRoamBoundariesBody(mapKey: string, routeId: string | undefined) {
  const route = routeId ? findAcEvoFreeRoamRoute(mapKey, routeId)?.route : undefined;
  if (!route) return null;
  const generated = getGeneratedRaceline("ac-evo", acEvoFreeRoamRacelineKey(mapKey, route.id), route.leftEdge, route.rightEdge);
  return { leftEdge: route.leftEdge, rightEdge: route.rightEdge, centerLine: route.path, ...raceLines(null, generated), pitLane: null, coordSystem: "acc" };
}

const EXTRACTED_COORD_SYSTEMS: Partial<Record<GameId, string>> = { ams2: "ams2-world", "f1-2025": "f1-2025", acc: "acc", "ac-evo": "acc" };

function extractedBoundariesBody(trackId: string, gameId: GameId, extracted: TrackBoundary) {
  const { leftEdge, rightEdge, pitLane } = extracted;
  const generatedKey = generatedRacelineKey(gameId, trackId);
  return {
    leftEdge,
    rightEdge,
    centerLine: extracted.centerLine?.length ? extracted.centerLine : edgeMidpoints(leftEdge, rightEdge),
    // Racing line the game ships, else the committed minimum-curvature line; the generated
    // line is always offered as an alternative. Driving lines, not track geometry — the
    // analyse map may draw one as an overlay on top of leftEdge/rightEdge.
    ...raceLines(getTrackRacelineById(trackId, gameId), generatedKey ? getGeneratedRaceline(gameId, generatedKey, leftEdge, rightEdge) : null),
    pitLane,
    ...(extracted.additionalSections ? { additionalSections: extracted.additionalSections } : {}),
    coordSystem: EXTRACTED_COORD_SYSTEMS[gameId] ?? "forza",
  };
}
async function trackBoundariesBody(trackId: string, gameId: GameId, routeId: string | undefined) {
  if (gameId === "lmu") return lmuBoundariesBody(trackId);
  const freeRoamMap = gameId === "ac-evo" ? AC_EVO_FREE_ROAM_MAPS.find((map) => map.id === trackId) : undefined;
  if (freeRoamMap) return freeRoamBoundariesBody(freeRoamMap.key, routeId);
  const extracted = getTrackBoundariesById(trackId, gameId);
  if (extracted) return extractedBoundariesBody(trackId, gameId, extracted);
  return null;
}

export const trackGeometryRoutes = new Hono()

  // GET /api/track-boundaries/:trackId — track boundary edges (left/right + pit lane). On an AC EVO free-roam
  // map, `routeId` selects one Time Attack or sprint race route: the map itself has no boundary.
  .get("/api/track-boundaries/:trackId",
    zValidator("param", TrackIdParamSchema),
    zValidator("query", GameIdQuerySchema.extend({ routeId: z.string().min(1).optional() })),
    async (c) => {
      const { trackId } = c.req.valid("param");
      const { gameId: validGameId, routeId } = c.req.valid("query");
      if (!validGameId) return c.json({ error: "gameId query parameter is required" }, 400);
      return c.json(await trackBoundariesBody(trackId, validGameId, routeId));
    }
  );
