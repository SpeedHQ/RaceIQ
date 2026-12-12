import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getLaps, getLapMetaById, getLapById, getLapSummariesByTrack } from "@raceiq/backend-core/db/lap-read-queries";
import {
  deleteRecordedOutlineById,
  getStartYaw,
  recordLapTraceById,
} from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getTrackAltitudeByOrdinal } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import {
  filterLapOutliers,
  normalizeToFixedPoints,
  averageOutlines,
  smoothOutline,
} from "@raceiq/game-sdk/lap-detection/detector";
import type { GameId } from "@raceiq/shared/games/ids";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { getLMUTrackOutline } from "@raceiq/game-lmu-metadata/track-boundaries";
import {
  recordingProcessingHttpError,
  requireGameId,
  resolveTrackOutline,
} from "./support";

export const trackRecomputeOutlineRoutes = new Hono()

  // POST /api/tracks/:trackId/recompute-outline — rebuild outline from stored laps
  .post("/api/tracks/:trackId/recompute-outline",
    zValidator("param", TrackIdParamSchema),
    async (c) => {
      const { trackId } = c.req.valid("param");

      // Check for ?lapId= query param to use a single lap directly
      const lapIdParam = new URL(c.req.url).searchParams.get("lapId");

      if (lapIdParam) {
        // Single lap mode — use its telemetry directly as the outline
        const lapId = parseInt(lapIdParam, 10);
        const lapMeta = await getLapMetaById(lapId);
        if (!lapMeta) {
          return c.json({ error: `Lap ${lapId} not found` }, 404);
        }
        const processingFailure = recordingProcessingHttpError([lapMeta.processing]);
        if (processingFailure) {
          requireGameId(c);
          return c.json(processingFailure.body, processingFailure.status);
        }

        const lapData = await getLapById(lapId, lapMeta.processing);
        if (!lapData?.telemetry) {
          return c.json({ error: `Lap ${lapId} not found` }, 404);
        }

        const raw: { x: number; z: number }[] = [];
        for (const p of lapData.telemetry) {
          if (p.PositionX === 0 && p.PositionZ === 0) continue;
          raw.push({ x: p.PositionX, z: p.PositionZ });
        }
        if (raw.length < 50) {
          return c.json({ error: "Not enough telemetry data" }, 400);
        }

        // Light smoothing to clean up noise while preserving shape
        const outline = smoothOutline(raw, 5);
        const recomputeGameId = requireGameId(c);

        recordLapTraceById(trackId, outline, null, null, recomputeGameId);
        return c.json({
          success: true,
          lapsUsed: 1,
          lapId,
          points: outline.length,
          message: `Saved outline from lap ${lapId} (${outline.length} points)`,
        });
      }

      // Multi-lap mode — average best laps
      const outlineGameId = c.req.query("gameId") as GameId | undefined;
      const allLaps = (await getLaps(outlineGameId)).filter(
        (l) => l.trackId === trackId && l.lapTime > 0
      );
      if (allLaps.length === 0) {
        return c.json({ error: "No laps found for this track" }, 404);
      }

      const sortedLaps = [...allLaps].sort((a, b) => a.lapTime - b.lapTime);
      const bestLaps = sortedLaps.slice(0, 10);
      const processingFailure = recordingProcessingHttpError(bestLaps.map((lap) => lap.processing));
      if (processingFailure) {
        requireGameId(c);
        return c.json(processingFailure.body, processingFailure.status);
      }

      const rawLaps: { x: number; z: number; speed: number }[][] = [];
      const startPositions: { x: number; z: number }[] = [];

      for (const lapMeta of bestLaps) {
        const lapData = await getLapById(lapMeta.id, lapMeta.processing);
        if (!lapData?.telemetry || lapData.telemetry.length < 50) continue;

        let raw: { x: number; z: number; speed: number }[] = [];
        for (const p of lapData.telemetry) {
          if (p.PositionX === 0 && p.PositionZ === 0) continue;
          raw.push({ x: p.PositionX, z: p.PositionZ, speed: (p.Speed ?? 0) * 2.23694 });
        }
        raw = filterLapOutliers(raw);
        if (raw.length < 50) continue;

        rawLaps.push(raw);
        const last = raw[raw.length - 1];
        startPositions.push({ x: last.x, z: last.z });
      }

      // Normalize all laps to the same point count (max raw count) for averaging
      const maxPoints = Math.max(...rawLaps.map(l => l.length));
      const normalized = rawLaps.map(l =>
        l.length === maxPoints ? l : normalizeToFixedPoints(l, maxPoints)
      );

      if (normalized.length === 0) {
        return c.json({ error: "No usable telemetry data" }, 400);
      }

      const averaged = averageOutlines(normalized);
      let outline = smoothOutline(smoothOutline(averaged, 9), 7);

      if (startPositions.length > 0) {
        let sx = 0, sz = 0;
        for (const p of startPositions) { sx += p.x; sz += p.z; }
        const avgStart = { x: sx / startPositions.length, z: sz / startPositions.length };

        let bestIdx = 0, bestDist = Infinity;
        for (let i = 0; i < outline.length; i++) {
          const dx = outline[i].x - avgStart.x;
          const dz = outline[i].z - avgStart.z;
          const d = dx * dx + dz * dz;
          if (d < bestDist) { bestDist = d; bestIdx = i; }
        }
        if (bestIdx > 0) {
          outline = [...outline.slice(bestIdx), ...outline.slice(0, bestIdx)];
        }
      }
      const recomputeGameId = requireGameId(c);

      recordLapTraceById(trackId, outline, null, null, recomputeGameId);
      return c.json({
        success: true,
        lapsUsed: normalized.length,
        points: outline.length,
        message: `Recomputed outline from ${normalized.length} laps (${outline.length} points)`,
      });
    }
  );

export const trackLapSectorRoutes = new Hono()

  // GET /api/tracks/:trackId/lap-sectors — compute sector times for all laps on a track.
  .get("/api/tracks/:trackId/lap-sectors",
    zValidator("param", TrackIdParamSchema),
    zValidator("query", GameIdQuerySchema),
    async (c) => {
      const { trackId } = c.req.valid("param");
      const gameId = c.req.query("gameId") as GameId | undefined;
      if (gameId === "lmu") {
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
            { sectors: resolveTrack(lapGameId, trackId).sectors },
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
      if (gameId === "lmu") {
        const points = getLMUTrackOutline(trackId);
        if (!points?.length) return unavailable();
        // LMU world +Z points down-screen under the default canvas mapping; rotate 180° (flip both axes) for the catalogue map.
        return c.json({ points, flipX: true, flipZ: true, source: "extracted" });
      }
      const resolved = gameId ? await resolveTrackOutline(trackId, gameId, routeId) : null;
      if (resolved) {
        const startYaw = gameId === "iracing" || routeId ? null : getStartYaw(trackId, gameId!);
        const altitude = gameId === "fm-2023" ? getTrackAltitudeByOrdinal(Number(trackId)) : null;
        return c.json({
          ...resolved,
          startYaw,
          flipX: gameId === "acc" || gameId === "ac-evo",
          ...(altitude && { altitude }),
        });
      }

      return unavailable();
    }
  )

  // DELETE /api/track-outline/:trackId — delete recorded outline for a track
  .delete("/api/track-outline/:trackId",
    zValidator("param", TrackIdParamSchema),
    zValidator("query", GameIdQuerySchema),
    (c) => {
      const { trackId } = c.req.valid("param");

      const deleted = deleteRecordedOutlineById(trackId, requireGameId(c));
      return c.json({ success: true, hadRecorded: deleted });
    }
  );
