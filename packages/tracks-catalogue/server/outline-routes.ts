import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { recordingProcessingHttpError } from "@raceiq/shared/platform/http/recording-processing";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getLaps, getLapById, getLapSummariesByTrack } from "@raceiq/backend-core/db/lap-read-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { getTrackGeometry } from "./track-geometry";
import { resolveTrackOutline } from "./support";

export const trackLapSectorRoutes = new Hono()

  // GET /api/tracks/:trackId/lap-sectors — compute sector times for all laps on a track.
  // fallow-ignore-next-line code-duplication -- Hono infers typed RPC inputs from the validators in each route chain
  .get("/api/tracks/:trackId/lap-sectors",
    zValidator("param", TrackIdParamSchema),
    zValidator("query", GameIdQuerySchema),
    async (c) => {
      const { trackId } = c.req.valid("param");
      const gameId = c.req.query("gameId") as GameId | undefined;
      // Both games report the finished lap's sectors only in the next lap, so the stored times are used.
      if (gameId === "lmu" || gameId === "raceroom") {
        const trackLaps = await getLapSummariesByTrack(trackId, gameId);
        return c.json(Object.fromEntries(
          trackLaps
            .filter((lap) => lap.sectorTimes?.length)
            .map((lap) => [lap.lapId, lap.sectorTimes]),
        ));
      }
      if (gameId !== "iracing") {
        const trackLaps = (await getLaps(gameId)).filter((l) => l.trackId === trackId && l.lapTime > 0);
        const processingFailure = recordingProcessingHttpError(trackLaps.map((lap) => lap.processing));
        if (processingFailure) return c.json(processingFailure.body, processingFailure.status);
        const result: Record<number, number[]> = {};
        for (const lapMeta of trackLaps) {
          const lapData = await getLapById(lapMeta.id, lapMeta.processing);
          if (!lapData?.telemetry || lapData.telemetry.length < 50) continue;
          const lapGameId = lapMeta.gameId ?? gameId;
          if (!lapGameId) continue;
          const times = await computeLapSectors(
            trackId,
            lapGameId,
            lapData.telemetry,
            lapMeta.lapTime,
            { sectors: resolveTrack(lapGameId, trackId).sectors, policy: getServerGame(lapGameId).lapPolicy },
          );
          if (times) result[lapMeta.id] = times;
        }
        return c.json(result);
      }
      return c.json({});
    }
  );

export const trackOutlineRoutes = new Hono()

  // GET /api/track-outline/:trackId — track outline coordinates.
  .get("/api/track-outline/:trackId",
    zValidator("param", TrackIdParamSchema),
    zValidator("query", GameIdQuerySchema.extend({ optional: z.literal("1").optional(), routeId: z.string().min(1).optional() })),
    async (c) => {
      const { trackId } = c.req.valid("param");
      const { routeId } = c.req.valid("query");
      const gameId = c.req.query("gameId");
      // Dashboard maps are optional data. Preserve 404 for callers requiring
      // geometry, without inventing a layout for ambiguous legacy identities.
      const unavailable = () => c.req.valid("query").optional === "1"
        ? c.json({ points: [], source: "unavailable" })
        : c.json({ error: "No outline available" }, 404);
      const geometry = gameId ? getTrackGeometry(gameId) : null;
      if (geometry?.referenceOutline) {
        const points = geometry.referenceOutline(trackId);
        if (!points?.length) return unavailable();
        return c.json({ points, source: "extracted" });
      }
      const resolved = gameId ? await resolveTrackOutline(trackId, gameId, routeId) : null;
      if (resolved) {
        const altitude = geometry?.altitude?.(trackId) ?? null;
        return c.json({
          ...resolved,
          ...(altitude && { altitude }),
        });
      }

      return unavailable();
    }
  );
