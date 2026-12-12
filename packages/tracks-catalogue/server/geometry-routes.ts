import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { findAcEvoFreeRoamRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getTrackRacelineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getLMUTrackBoundaries } from "@raceiq/game-lmu-metadata/track-boundaries";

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
      if (validGameId === "lmu") {
        const boundaries = getLMUTrackBoundaries(trackId);
        return c.json(boundaries ? { ...boundaries, coordSystem: "lmu" } : null);
      }
      const freeRoamMap = validGameId === "ac-evo" ? AC_EVO_FREE_ROAM_MAPS.find((map) => map.id === trackId) : undefined;
      if (freeRoamMap) {
        const route = routeId ? findAcEvoFreeRoamRoute(freeRoamMap.key, routeId)?.route : undefined;
        return c.json(route ? { leftEdge: route.leftEdge, rightEdge: route.rightEdge, centerLine: route.path, raceLine: null, pitLane: null, coordSystem: "acc" } : null);
      }
      const extractedBoundaries = getTrackBoundariesById(trackId, validGameId);
      if (extractedBoundaries) {
        let leftEdge = extractedBoundaries.leftEdge;
        let rightEdge = extractedBoundaries.rightEdge;
        let centerLine = extractedBoundaries.centerLine;
        let pitLane = extractedBoundaries.pitLane;
        if (!centerLine?.length) {
          const minLen = Math.min(leftEdge.length, rightEdge.length);
          centerLine = [];
          for (let i = 0; i < minLen; i++) {
            centerLine.push({
              x: (leftEdge[i].x + rightEdge[i].x) / 2,
              z: (leftEdge[i].z + rightEdge[i].z) / 2,
            });
          }
        }

        return c.json({
          leftEdge,
          rightEdge,
          centerLine,
          // Game reference racing line, if the game shipped one (ACC/AC Evo, or an SVG racing-line).
          // A driving line, not track geometry — the analyse map may draw it as an
          // overlay on top of leftEdge/rightEdge. Null for every other game.
          raceLine: getTrackRacelineById(trackId, validGameId),
          pitLane,
          ...(extractedBoundaries.additionalSections ? { additionalSections: extractedBoundaries.additionalSections } : {}),
          coordSystem: validGameId === "ams2" ? "ams2-world" : validGameId === "f1-2025" ? "f1-2025" : (validGameId === "acc" || validGameId === "ac-evo") ? "acc" : "forza",
        });
      }

      return c.json(null);
    }
  );
