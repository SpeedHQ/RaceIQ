import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getGame } from "@raceiq/shared/games/registry";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { acEvoFreeRoamRacelineKey, generatedRacelineKey, getGeneratedRaceline } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { getTrackGeometry } from "./track-geometry";

/** `raceLine` keeps the game's own line first; `generatedRaceLine` is always the minimum-curvature one. */
function raceLines(gameLine: Point[] | null | undefined, generated: Point[] | null) {
  const hasGameLine = (gameLine?.length ?? 0) > 1;
  return {
    raceLine: hasGameLine ? gameLine! : generated,
    generatedRaceLine: generated,
    raceLineSource: hasGameLine ? "game" as const : generated ? "generated" as const : null,
  };
}

function generatedRaceLineKey(trackId: string, gameId: string, routeId: string | undefined): string | null {
  const freeRoamMap = gameId === "ac-evo" ? AC_EVO_FREE_ROAM_MAPS.find((map) => map.id === trackId) : undefined;
  if (freeRoamMap) return routeId ? acEvoFreeRoamRacelineKey(freeRoamMap.key, routeId) : null;
  return generatedRacelineKey(gameId, trackId);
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
      const geometry = getTrackGeometry(validGameId)?.boundaries(trackId, { routeId });
      if (!geometry) return c.json(null);
      const generatedKey = generatedRaceLineKey(trackId, validGameId, routeId);
      const generated = generatedKey ? getGeneratedRaceline(validGameId, generatedKey) : null;
      return c.json({ ...geometry, ...raceLines(geometry.raceLine, generated), coordSystem: getGame(validGameId).coordSystem });
    }
  );
