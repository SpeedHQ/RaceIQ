import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { getLapIdentitiesByIds, getLapProcessingByIds } from "@raceiq/backend-core/db/lap-read-queries";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { compareLapToRacingLine, getPersonalRacingLine, RacingLineRequestError } from "@raceiq/backend-core/racing-line/service";
import { LapRacingLineParamSchema, RacingLineQuerySchema } from "../contracts/racing-line";
import { ReviewLapsQuerySchema, ReviewLineSpreadQuerySchema } from "../contracts/requests";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import type { ReviewLineSpreadRunner } from "./line-spread";
import { getReviewLaps } from "./review-laps";
type ProcessingFailure = {
  status: 409 | 422;
  body: { code: "RECORDING_PROCESSING" | "RECORDING_PROCESSING_FAILED"; error: string };
};

function processingFailure(processing: readonly ProcessingMetadata[]): ProcessingFailure | undefined {
  const failed = processing.find((item) => item.state === "failed");
  if (failed) {
    return { status: 422, body: { code: "RECORDING_PROCESSING_FAILED", error: failed.error?.trim() || "Recording processing failed" } };
  }
  if (processing.some((item) => item.state === "queued" || item.state === "processing")) {
    return { status: 409, body: { code: "RECORDING_PROCESSING", error: "Recording is queued or processing" } };
  }
}

export function createSessionAnalyseRoutes(runLineSpread: ReviewLineSpreadRunner) {
  return new Hono()
    .get("/api/laps/review", zValidator("query", ReviewLapsQuerySchema), async (c) => {
      const { gameId, sessionId, trackId, carId, limit } = c.req.valid("query");
      return c.json(await getReviewLaps(gameId, trackId ?? null, carId ?? null, limit, sessionId));
    })
    .get("/api/laps/review-line-spread", zValidator("query", ReviewLineSpreadQuerySchema), async (c) => {
      const { gameId, sessionId, lapIds } = c.req.valid("query");
      const identities = await getLapIdentitiesByIds(lapIds);
      if (identities.length !== lapIds.length || identities.some((lap) => lap.gameId !== gameId || lap.sessionId !== sessionId)) {
        return c.json({ error: "Selected laps must belong to session." }, 400);
      }
      const processingRows = await getLapProcessingByIds(lapIds);
      if (processingRows.length !== lapIds.length || processingRows.some((lap) => lap.gameId !== gameId || lap.sessionId !== sessionId)) {
        return c.json({ error: "Selected laps must belong to session." }, 400);
      }
      const blocked = processingFailure(processingRows.map((lap) => lap.processing));
      if (blocked) return c.json(blocked.body, blocked.status);

      try {
        const { laps, trace } = await runLineSpread({ lapIds }, c.req.raw.signal);
        if (laps.length !== lapIds.length || laps.some((lap) => lap.gameId !== gameId || lap.sessionId !== sessionId)) {
          return c.json({ error: "Selected laps must belong to session." }, 400);
        }
        return c.json(trace);
      } catch (error) {
        if (error instanceof WorkerJobError && error.reason === "cancelled") return c.json({ error: "Request was cancelled." }, 408);
        throw error;
      }
    })
    .get("/api/racing-line", zValidator("query", RacingLineQuerySchema), async (c) => {
      const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
      if (!gameId.success) return c.json({ error: "Missing or invalid X-Game-Id header" }, 400);
      const { trackId, carId } = c.req.valid("query");
      return c.json(await getPersonalRacingLine(gameId.data, trackId, carId), 200);
    })
    .get("/api/laps/:id/racing-line", zValidator("param", LapRacingLineParamSchema), async (c) => {
      const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
      if (!gameId.success) return c.json({ error: "Missing or invalid X-Game-Id header" }, 400);
      const { id } = c.req.valid("param");
      try {
        return c.json(await compareLapToRacingLine(id, gameId.data), 200);
      } catch (error) {
        if (error instanceof RacingLineRequestError) return c.json({ error: error.message }, error.status);
        throw error;
      }
    });
}

export type SessionAnalyseRoutes = ReturnType<typeof createSessionAnalyseRoutes>;
