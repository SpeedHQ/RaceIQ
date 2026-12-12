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
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import type { GameId } from "@raceiq/shared/games/ids";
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

type XZ = { x: number; z: number };
type SharedBoundary = { leftEdge: XZ[]; rightEdge: XZ[]; pitLane: XZ[] | null };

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

async function recordedOutlineFor(trackId: string, gameId: GameId) {
  const stored = await getDbTrackOutline(trackId, gameId);
  if (stored) return stored;
  return hasRecordedOutlineById(trackId, gameId) ? getTrackOutlineById(trackId, gameId) : null;
}

function forzaOrRawBoundaries(boundaries: SharedBoundary, centerLine: XZ[], toSource: (points: XZ[]) => XZ[] | null) {
  const leftForza = toSource(boundaries.leftEdge);
  const rightForza = toSource(boundaries.rightEdge);
  const centerForza = toSource(centerLine);
  if (!leftForza || !rightForza || !centerForza) {
    return { leftEdge: boundaries.leftEdge, rightEdge: boundaries.rightEdge, centerLine, pitLane: boundaries.pitLane, coordSystem: "tumftm" };
  }
  const pitForza = boundaries.pitLane ? toSource(boundaries.pitLane) : null;
  return { leftEdge: leftForza, rightEdge: rightForza, centerLine: centerForza, pitLane: pitForza, coordSystem: "forza" };
}

async function sharedBoundariesBody(trackId: string, gameId: GameId) {
  const calibration = getServerGame(gameId).runtime.trackCalibration!;
  const sharedName = getSharedTrackName(trackId, gameId);
  const boundaries = sharedName ? loadSharedBoundary(sharedName) as SharedBoundary | null : null;
  if (!boundaries) return null;

  // If we have a recorded Forza-coords outline AND a bundled TUMFTM outline,
  // compute static alignment so boundaries match without needing live driving.
  const recordedOutline = await recordedOutlineFor(trackId, gameId);
  const bundledOutline = getBundledOutlineByOrdinal(Number(trackId));
  if (recordedOutline && bundledOutline) {
    calibration.computeStaticAlignment(trackId, bundledOutline, recordedOutline);
  }

  const centerLine = edgeMidpoints(boundaries.leftEdge, boundaries.rightEdge);
  return forzaOrRawBoundaries(boundaries, centerLine, (points) => calibration.transformToSourceSpace(trackId, points));
}

async function trackBoundariesBody(trackId: string, gameId: GameId, routeId: string | undefined) {
  if (gameId === "lmu") return lmuBoundariesBody(trackId);
  const freeRoamMap = gameId === "ac-evo" ? AC_EVO_FREE_ROAM_MAPS.find((map) => map.id === trackId) : undefined;
  if (freeRoamMap) return freeRoamBoundariesBody(freeRoamMap.key, routeId);
  const extracted = getTrackBoundariesById(trackId, gameId);
  if (extracted) return extractedBoundariesBody(trackId, gameId, extracted);
  // Shared TUMFTM boundaries only work for Forza (has calibration transforms).
  // F1/ACC use different coordinate spaces — shared data would be misaligned.
  return gameId === "fm-2023" ? sharedBoundariesBody(trackId, gameId) : null;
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
