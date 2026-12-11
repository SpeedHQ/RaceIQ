import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { getLapSummariesByTrack } from "@raceiq/backend-core/db/lap-read-queries";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { TrackIdParamSchema, requireGameId } from "./support";
import { piClass, toTrackLap } from "./track-laps";

export const trackLeaderboardRoutes = new Hono()

  // GET /api/tracks/:trackId/leaderboard — fastest laps grouped by PI class
  .get("/api/tracks/:trackId/leaderboard",
    zValidator("param", TrackIdParamSchema),
    async (c) => {
      const { trackId } = c.req.valid("param");
      const gameId = requireGameId(c);
      const trackLaps = await getLapSummariesByTrack(trackId, gameId);
      const entries = trackLaps.map((lap) => {
        const pi = lap.pi ?? 0;
        return {
          lapId: lap.lapId,
          lapNumber: lap.lapNumber,
          lapTime: lap.lapTime,
          carId: lap.carId,
          carName: tryGetServerGame(lap.gameId)?.getCarName(lap.carId) ?? resolveCarName(lap.carId, lap.gameId),
          carClass: piClass(pi),
          pi,
          createdAt: lap.createdAt,
        };
      });

      const grouped: Record<string, typeof entries> = {};
      for (const e of entries) {
        const cls = piClass(e.pi);
        if (!grouped[cls]) grouped[cls] = [];
        grouped[cls].push(e);
      }

      // Sort each group by lap time, keep top 5 per class
      const result: Record<string, typeof entries> = {};
      const classOrder = ["X", "P", "R", "S", "A", "B", "C", "D", "E"];
      for (const cls of classOrder) {
        if (grouped[cls]) {
          result[cls] = grouped[cls].sort((a, b) => a.lapTime - b.lapTime).slice(0, 5);
        }
      }

      return c.json(result);
    }
  )

  // GET /api/tracks/:trackId/all-laps — all laps for a track (ungrouped, for detail view)
  .get("/api/tracks/:trackId/all-laps",
    zValidator("param", TrackIdParamSchema),
    async (c) => {
      const { trackId } = c.req.valid("param");
      const gameId = requireGameId(c);
      return c.json((await getLapSummariesByTrack(trackId, gameId)).map(toTrackLap));
    }
  );
