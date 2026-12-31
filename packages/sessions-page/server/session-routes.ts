import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { GameIdQuerySchema, IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { getSessions, deleteSession, updateSession, updateSessionCarTrack, countStaleSessions, getSessionNativeSectorStarts, getStoredSessionRecapEvidence, getSessionProcessingById, getSessionRecapData, setSessionFavorite, setSessionEventBoundary, SessionCaptureActiveError } from "@raceiq/backend-core/db/session-queries";
import { RecordingIncompleteError, reprocessSession, SessionNotFoundError, SessionRawFileMissingError, SessionRecordingActiveError } from "@raceiq/backend-core/session-capture/reprocess";
import { reprocessStaleSessionsAfterStartup } from "@raceiq/backend-core/session-capture/reprocess-stale";
import { SessionSourceMutationActiveError } from "@raceiq/backend-core/session-capture/source-mutation-activity";
import {
  getClassificationMigrationStatus,
  listClassificationMigrationRecordings,
  retryClassificationMigrationRecording,
} from "@raceiq/backend-core/session-capture/classification-migration";
import { getSessionResult } from "@raceiq/db/session-result-queries";
import { LAP_DETECTOR_ID } from "@raceiq/game-sdk/lap-detection/detector";
import { LAP_DETECTOR_ACC_ID } from "@raceiq/game-acc/lap-detector";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { LAP_DETECTOR_IRACING_ID } from "@raceiq/game-iracing/lap-detector";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { computeRecap } from "@raceiq/backend-core/lap-analysis/recap";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { getRaceResultAggregate, getRecentRaceResults } from "@raceiq/backend-core/race-results/aggregates";
import { recoverDeletedSessions } from "@raceiq/backend-core/telemetry/live-pipeline";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { recapWeather, telemetryToTrackConditions } from "@raceiq/backend-core/ai/track-conditions";

import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionMeta, SessionRecapEvidence } from "@raceiq/shared/racing/sessions/types";
import { strategySessionRoutes } from "@raceiq/race-strategy-core/server";
const ALL_DETECTOR_IDS = [LAP_DETECTOR_ID, LAP_DETECTOR_ACC_ID, LAP_DETECTOR_AC_EVO_ID, LAP_DETECTOR_IRACING_ID];

async function loadSessionRecap(id: number, gameId: GameId) {
  const processing = await getSessionProcessingById(id, gameId);
  if (!processing) return { ok: false, status: 404, body: { error: "Session not found" } } as const;
  if (processing.state === "queued" || processing.state === "processing") {
    return { ok: false, status: 409, body: { code: "RECORDING_PROCESSING", error: "Recording is queued or processing" } } as const;
  }
  if (processing.state === "failed") {
    return { ok: false, status: 422, body: { code: "RECORDING_PROCESSING_FAILED", error: processing.error } } as const;
  }
  const [data, evidence] = await Promise.all([getSessionRecapData(id, gameId), getStoredSessionRecapEvidence(id)]);
  if (!data) return { ok: false, status: 404, body: { error: "Session not found" } } as const;
  const adapter = tryGetGame(gameId);
  const carId = data.session.carId ?? "";
  const trackId = data.session.trackId ?? "";
  const carName = adapter ? adapter.getCarName(carId) : resolveCarName(carId, gameId);
  const trackName = adapter ? adapter.getTrackName(trackId) : resolveTrackName(trackId, gameId);
  const recap = computeRecap({ ...data, carName, trackName, sectorStarts: evidence?.sectorStarts });
  recap.weather = reportsRecapWeather(gameId) ? evidence?.weather ?? null : null;
  recap.evidencePending = evidence === null && (reportsRecapWeather(gameId) || adapter?.nativeSectors === true);
  return { ok: true, laps: data.laps, recap } as const;
}

function reportsRecapWeather(gameId: GameId): boolean {
  return gameId === "f1-2025" || gameId === "iracing" || gameId === "lmu";
}

async function readLapWeather(lapId: number, gameId: GameId): Promise<SessionRecapEvidence["weather"]> {
  if (!reportsRecapWeather(gameId)) return null;
  const lap = await getLapById(lapId);
  return lap && !lap.parseError ? recapWeather(telemetryToTrackConditions(lap.telemetry)) : null;
}

export const createSessionRoutes = (
  isSessionIdentityInCatalog: (gameId: GameId, carId: string, trackId: string) => boolean,
) => new Hono()
  .route("/", strategySessionRoutes)
  .use("/api/sessions/:id/*", async (c, next) => {
    await next();
    if (c.res.status === 400 && /\/(stints|pit-estimates|strategy-baseline)$/.test(c.req.path)) {
      const response = await c.res.clone().json().catch(() => null);
      if (!response || typeof response !== "object" || !("code" in response)) {
        return c.json({ code: "INVALID_STRATEGY_REQUEST", error: "Malformed strategy request" }, 400);
      }
    }
  })
  .get("/api/sessions/classification-migration-status", async (c) =>
    c.json(await getClassificationMigrationStatus()))

  .get("/api/sessions/classification-migration-recordings", async (c) => {
    const query = c.req.query();
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return c.json({ error: "limit must be an integer from 1 to 100" }, 400);
    try {
      const result = await listClassificationMigrationRecordings(limit, query.cursor);
      if (!result) return c.json({ error: "stale snapshot cursor" }, 409);
      return c.json(result);
    } catch {
      return c.json({ error: "invalid cursor" }, 400);
    }
  })
  .post("/api/sessions/classification-migration-retry", zValidator("json", z.object({ recordingId: z.string().min(1) }).strict(), (result, c) => {
    if (!result.success) return c.json({ error: "Invalid retry request" }, 400);
  }), async (c) => {
    const { recordingId } = c.req.valid("json");
    const state = await retryClassificationMigrationRecording(recordingId);
    if (!state) return c.json({ error: "Recording not found" }, 404);
    const status = await getClassificationMigrationStatus();
    wsManager.setClassificationMigrationStatusNotification({ type: "classification-migration-status", ...status });
    return c.json({ recordingId, state }, 202);
  })
  .get("/api/sessions", zValidator("query", GameIdQuerySchema), async (c) => {
    const { gameId } = c.req.valid("query");
    return c.json<SessionMeta[]>(await getSessions(gameId));
  })
  // fallow-ignore-next-line code-duplication -- each handler keeps its own 400 return so Hono infers the typed RPC response
  .get("/api/sessions/:id/recap", zValidator("param", IdParamSchema), zValidator("query", GameIdQuerySchema), async (c) => {
    const { id } = c.req.valid("param");
    const { gameId } = c.req.valid("query");
    if (!gameId) return c.json({ error: "gameId is required" }, 400);
    const result = await loadSessionRecap(id, gameId);
    return result.ok ? c.json(result.recap) : c.json(result.body, result.status);
  })
  .get("/api/sessions/:id/recap/evidence", zValidator("param", IdParamSchema), zValidator("query", GameIdQuerySchema), async (c) => {
    const { id } = c.req.valid("param");
    const { gameId } = c.req.valid("query");
    if (!gameId) return c.json({ error: "gameId is required" }, 400);
    const result = await loadSessionRecap(id, gameId);
    if (!result.ok) return c.json(result.body, result.status);
    const { recap, laps } = result;
    const weatherLapId = recap.bestLapId ?? laps[0]?.id;
    const weather = weatherLapId == null ? null : await readLapWeather(weatherLapId, gameId);
    const starts = recap.sectors ? await getSessionNativeSectorStarts(gameId, laps) : null;
    const sectorStarts = starts?.length === recap.sectors?.length ? starts : null;
    return c.json<SessionRecapEvidence>({ weather, sectorStarts });
  })
  .get("/api/sessions/:id/result", zValidator("param", IdParamSchema), zValidator("query", GameIdQuerySchema), async (c) => {
    const { id } = c.req.valid("param");
    const { gameId } = c.req.valid("query");
    if (!gameId) return c.json({ error: "gameId is required" }, 400);
    const result = await getSessionResult(id, gameId);
    if (!result) return c.json({ error: "Session result unavailable", outcomeStatus: "unavailable" as const }, 404);
    return c.json(result);
  })
  .get("/api/race-results/summary", zValidator("query", z.object({
    gameId: GameIdSchema,
    carId: z.string().min(1).optional(),
    trackId: z.string().min(1).optional(),
  })), async (c) => c.json(await getRaceResultAggregate(c.req.valid("query"))))
  .get("/api/race-results/recent", zValidator("query", z.object({ gameId: GameIdSchema, limit: z.coerce.number().int().min(1).max(50).default(10) })), async (c) => c.json(await getRecentRaceResults(c.req.valid("query").gameId, c.req.valid("query").limit)))
  .patch("/api/sessions/:id/identity", zValidator("param", IdParamSchema), zValidator("json", z.object({
    gameId: GameIdSchema,
    carId: z.string().min(1),
    trackId: z.string().min(1),
  }).strict()), async (c) => {
    const { id } = c.req.valid("param");
    const { gameId, carId, trackId } = c.req.valid("json");
    const session = (await getSessions(gameId)).find((candidate) => candidate.id === id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!isSessionIdentityInCatalog(gameId, carId, trackId)) {
      return c.json({ error: "Car or track ID is not in the selected game's catalog" }, 400);
    }
    if (!await updateSessionCarTrack(id, carId, trackId)) return c.json({ error: "Session not found" }, 404);
    return c.json({ ok: true, sessionId: id, carId, trackId });
  })
  .patch("/api/sessions/:id/notes", zValidator("param", IdParamSchema), zValidator("json", z.object({ notes: z.string().nullable() })), async (c) => {
    const { id } = c.req.valid("param");
    await updateSession(id, { notes: c.req.valid("json").notes });
    return c.json({ ok: true });
  })
  .patch("/api/sessions/:id/favorite", zValidator("param", IdParamSchema), zValidator("json", z.object({ favorite: z.boolean() }).strict()), async (c) => {
    const { id } = c.req.valid("param");
    const { favorite } = c.req.valid("json");
    if (!await setSessionFavorite(id, favorite)) return c.json({ error: "Session not found" }, 404);
    return c.json({ ok: true, sessionId: id, favorite });
  })
  .patch("/api/sessions/:id/event-boundary", zValidator("param", IdParamSchema), zValidator("json", z.object({ boundary: z.enum(["start", "join"]).nullable() }).strict()), async (c) => {
    const { id } = c.req.valid("param");
    const { boundary } = c.req.valid("json");
    if (!await setSessionEventBoundary(id, boundary)) return c.json({ error: "Session not found" }, 404);
    return c.json({ ok: true, sessionId: id, boundary });
  })
  .post("/api/sessions/:id/reprocess", zValidator("param", IdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    try {
      const result = await reprocessSession(id);
      wsManager.broadcastNotification({ type: "lap-reprocessed", ...result });
      const remaining = await countStaleSessions(
        ALL_DETECTOR_IDS,
        getAllServerGames().map((adapter) => adapter.id),
      );
      if (remaining === 0) wsManager.setStaleSessionsNotification(null);
      return c.json(result);
    } catch (error) {
      if (error instanceof SessionSourceMutationActiveError) {
        return c.json({ error: error.message, code: "SOURCE_MUTATION_ACTIVE" }, 409);
      }
      if (error instanceof SessionRawFileMissingError) {
        return c.json({ error: error.message }, 410);
      }
      if (error instanceof SessionNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof SessionRecordingActiveError || error instanceof RecordingIncompleteError) {
        return c.json({ error: error.message }, 409);
      }
      throw error;
    }
  })
  .post("/api/sessions/reprocess-stale", async (c) => {
    const { results, failed, deferred } = await reprocessStaleSessionsAfterStartup(ALL_DETECTOR_IDS);
    return c.json({ reprocessed: results.length, failed, deferred, results });
  })
  .post("/api/sessions/bulk-delete", zValidator("json", z.object({ ids: z.array(z.number().int()) })), async (c) => {
    const { ids } = c.req.valid("json");
    await recoverDeletedSessions(ids);
    let lapCount = 0;
    let deletedSessions = 0;
    try {
      for (const sessionId of ids) {
        lapCount += await deleteSession(sessionId);
        deletedSessions++;
      }
    } catch (error) {
      if (error instanceof SessionCaptureActiveError) {
        return c.json({ error: error.message, deleted: lapCount, sessions: deletedSessions }, 409);
      }
      throw error;
    }
    return c.json({ deleted: lapCount, sessions: ids.length });
  });

export type SessionRoutes = ReturnType<typeof createSessionRoutes>;
