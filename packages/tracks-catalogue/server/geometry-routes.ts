import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getGame } from "@raceiq/shared/games/registry";
import { getTrackGeometry } from "./track-geometry";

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
      return c.json({ ...geometry, coordSystem: getGame(validGameId).coordSystem });
    }
  );
