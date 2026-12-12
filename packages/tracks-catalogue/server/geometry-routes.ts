import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { findAcEvoFreeRoamRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { TrackIdParamSchema, GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { getLapMetaById, getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getTrackOutline as getDbTrackOutline } from "@raceiq/backend-core/db/track-queries";
import { getBundledOutlineByOrdinal } from "@raceiq/game-catalogs/racing/tracks/geometry/outlines";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { acEvoFreeRoamRacelineKey, generatedRacelineKey, getGeneratedRaceline } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import {
  getTrackOutlineById,
  getTrackRacelineById,
  hasRecordedOutlineById,
} from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { loadSharedBoundary } from "@raceiq/shared/racing/tracks/geometry/shared";
import { getLMUTrackBoundaries } from "@raceiq/game-lmu-metadata/track-boundaries";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { getSharedTrackName, recordingProcessingHttpError, requireGameId, resolveTrackOutline } from "./support";

export const trackCalibrationRoutes = new Hono()

  // GET /api/track-calibration/:trackId — calibration status
  .get("/api/track-calibration/:trackId",
    zValidator("param", TrackIdParamSchema),
    (c) => {
      const { trackId } = c.req.valid("param");
      return c.json(getServerGame("fm-2023").runtime.trackCalibration!.getCalibrationStatus(trackId));
    }
  )
  .get("/api/track-calibration/:trackId/comparison",
    zValidator("param", TrackIdParamSchema),
    (c) => c.json(getServerGame("fm-2023").runtime.trackCalibration!.getCalibrationComparison(c.req.valid("param").trackId))
  )

  // POST /api/track-calibration/:trackId/from-lap — calibrate using a stored lap's positions
  .post("/api/track-calibration/:trackId/from-lap",
    zValidator("param", TrackIdParamSchema),
    async (c) => {
      const { trackId } = c.req.valid("param");

      const body = await c.req.json<{ lapId: number }>();
      if (!body?.lapId) return c.json({ error: "lapId required" }, 400);
      const gameId = requireGameId(c);
      if (gameId !== "fm-2023") return c.json({ error: "Stored-lap track calibration is only available for Forza Motorsport" }, 400);

      const lapMeta = await getLapMetaById(body.lapId);
      if (!lapMeta) return c.json({ error: "Lap not found" }, 404);
      if (lapMeta.gameId !== gameId || lapMeta.trackId !== trackId) return c.json({ error: "Lap is not from this game and track" }, 400);
      const processingFailure = recordingProcessingHttpError([lapMeta.processing]);
      if (processingFailure) {
        return c.json(processingFailure.body, processingFailure.status);
      }

      const lapData = await getLapById(body.lapId, lapMeta.processing);
      if (!lapData) return c.json({ error: "Lap not found" }, 404);
      if (lapData.trackId !== trackId) return c.json({ error: "Lap is not from this track" }, 400);
      if (!lapData.telemetry || lapData.telemetry.length < 50) {
        return c.json({ error: "Lap has insufficient telemetry data" }, 400);
      }

      // Get the track geometry
      const outline = (await resolveTrackOutline(trackId, gameId))?.points;
      if (!outline || outline.length === 0) return c.json({ error: "No outline available for this track" }, 400);

      // Extract positions from telemetry
      const positions = lapData.telemetry.map(p => ({ x: p.PositionX, z: p.PositionZ }));

      const calibration = getServerGame(gameId).runtime.trackCalibration!;
      const success = calibration.calibrateFromPositions(
        trackId,
        positions,
        outline,
        getTrackBoundariesById(trackId, gameId) ?? undefined
      );
      if (!success) return c.json({ error: "Calibration failed — not enough valid position points" }, 400);

      return c.json(calibration.getCalibrationStatus(trackId));
    }
  );

/** `raceLine` keeps the game's own line first; `generatedRaceLine` is always the minimum-curvature one. */
function raceLines(gameLine: Point[] | null | undefined, generated: Point[] | null) {
  const hasGameLine = (gameLine?.length ?? 0) > 1;
  return {
    raceLine: hasGameLine ? gameLine! : generated,
    generatedRaceLine: generated,
    raceLineSource: hasGameLine ? "game" as const : generated ? "generated" as const : null,
  };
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
      if (validGameId === "lmu") {
        const boundaries = getLMUTrackBoundaries(trackId);
        return c.json(boundaries ? { ...boundaries, ...raceLines(boundaries.raceLine, getGeneratedRaceline("lmu", trackId, boundaries.leftEdge, boundaries.rightEdge)), coordSystem: "lmu" } : null);
      }
      const freeRoamMap = validGameId === "ac-evo" ? AC_EVO_FREE_ROAM_MAPS.find((map) => map.id === trackId) : undefined;
      if (freeRoamMap) {
        const route = routeId ? findAcEvoFreeRoamRoute(freeRoamMap.key, routeId)?.route : undefined;
        const generated = route ? getGeneratedRaceline("ac-evo", acEvoFreeRoamRacelineKey(freeRoamMap.key, route.id), route.leftEdge, route.rightEdge) : null;
        return c.json(route ? { leftEdge: route.leftEdge, rightEdge: route.rightEdge, centerLine: route.path, ...raceLines(null, generated), pitLane: null, coordSystem: "acc" } : null);
      }
      const sharedName = getSharedTrackName(trackId, validGameId);
      const extractedBoundaries = getTrackBoundariesById(trackId, validGameId);
      if (extractedBoundaries) {
        let leftEdge = extractedBoundaries.leftEdge;
        let rightEdge = extractedBoundaries.rightEdge;
        let centerLine = extractedBoundaries.centerLine;
        let pitLane = extractedBoundaries.pitLane;
        const generatedKey = generatedRacelineKey(validGameId, trackId);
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
          // Racing line the game ships, else the committed minimum-curvature line; the generated
          // line is always offered as an alternative. Driving lines, not track geometry — the
          // analyse map may draw one as an overlay on top of leftEdge/rightEdge.
          ...raceLines(getTrackRacelineById(trackId, validGameId), generatedKey ? getGeneratedRaceline(validGameId, generatedKey, leftEdge, rightEdge) : null),
          pitLane,
          ...(extractedBoundaries.additionalSections ? { additionalSections: extractedBoundaries.additionalSections } : {}),
          coordSystem: validGameId === "ams2" ? "ams2-world" : validGameId === "f1-2025" ? "f1-2025" : (validGameId === "acc" || validGameId === "ac-evo") ? "acc" : "forza",
        });
      }

      // Shared TUMFTM boundaries only work for Forza (has calibration transforms).
      // F1/ACC use different coordinate spaces — shared data would be misaligned.
      if (validGameId !== "fm-2023") return c.json(null);
      const calibration = getServerGame(validGameId).runtime.trackCalibration!;

      // Fall back to shared TUMFTM boundaries (need coordinate transform)
      type SharedBoundary = { leftEdge: { x: number; z: number }[]; rightEdge: { x: number; z: number }[]; pitLane: { x: number; z: number }[] | null };
      const boundaries: SharedBoundary | null = sharedName ? loadSharedBoundary(sharedName) as SharedBoundary : null;
      if (!boundaries) return c.json(null);

      // If we have a recorded Forza-coords outline AND a bundled TUMFTM outline,
      // compute static alignment so boundaries match without needing live driving.
      const recordedOutline = (await getDbTrackOutline(trackId, validGameId)) ?? (hasRecordedOutlineById(trackId, validGameId) ? getTrackOutlineById(trackId, validGameId) : null);
      const bundledOutline = getBundledOutlineByOrdinal(Number(trackId));
      if (recordedOutline && bundledOutline) {
        calibration.computeStaticAlignment(trackId, bundledOutline, recordedOutline);
      }

      // Compute geometric center-line from midpoint of left/right edges
      const minLen = Math.min(boundaries.leftEdge.length, boundaries.rightEdge.length);
      const centerLine: { x: number; z: number }[] = [];
      for (let i = 0; i < minLen; i++) {
        centerLine.push({
          x: (boundaries.leftEdge[i].x + boundaries.rightEdge[i].x) / 2,
          z: (boundaries.leftEdge[i].z + boundaries.rightEdge[i].z) / 2,
        });
      }

      // Transform TUMFTM coords -> Forza coords (uses live calibration or static alignment)
      const leftForza = calibration.transformToSourceSpace(trackId, boundaries.leftEdge);
      const rightForza = calibration.transformToSourceSpace(trackId, boundaries.rightEdge);
      const centerForza = calibration.transformToSourceSpace(trackId, centerLine);
      const pitForza = boundaries.pitLane ? calibration.transformToSourceSpace(trackId, boundaries.pitLane) : null;

      if (leftForza && rightForza && centerForza) {
        return c.json({
          leftEdge: leftForza,
          rightEdge: rightForza,
          centerLine: centerForza,
          pitLane: pitForza,
          coordSystem: "forza",
        });
      }

      // No transform available — return raw TUMFTM coords
      return c.json({
        leftEdge: boundaries.leftEdge,
        rightEdge: boundaries.rightEdge,
        centerLine,
        pitLane: boundaries.pitLane,
        coordSystem: "tumftm",
      });
    }
  );
