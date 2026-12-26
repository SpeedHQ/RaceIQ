import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { runLapRangeJob, type LapOutcome } from "@raceiq/backend-core/db/lap-range-fan-out";
import { withLapProcessingMetadata } from "@raceiq/backend-core/db/lap-read-queries";
import { readClient } from "@raceiq/db";
import type { ReplayWindowLap, ReplayWindowResponse, ReplayWindowUnavailableReason } from "@raceiq/lap-replay-contracts";
import type { ProcessingMetadata, SessionCaptureSplitPhase } from "@raceiq/shared/racing/sessions/types";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import { encodeReplayWindowChannels, replayWindowJob, replayWindowRange, type ReplayWindowSamples } from "./replay-window-decoder";

const LONGEST_WINDOW = { time: 30, position: 0.25 } as const;
const ROUNDING = 1e-6;

const ReplayWindowRequestSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, "Lap ids must be unique"),
  axis: z.enum(["time", "position"]),
  start: z.number().min(0),
  end: z.number(),
})
  .refine(({ start, end }) => end > start, "Window must end after it starts")
  .refine(({ axis, start, end }) => end - start <= LONGEST_WINDOW[axis] + ROUNDING, "Window is too long")
  .refine(({ axis, end }) => axis === "time" || end <= 1 + ROUNDING, "Position window must end within the lap");

interface RequestedLap {
  id: number;
  gameId: string;
  trackId: string;
  rawFile: string | null;
  captureManifestFile: string | null;
  capturePhase: SessionCaptureSplitPhase | null;
}

async function findLaps(ids: number[]) {
  const { rows } = await readClient.execute({
    sql: `SELECT laps.id AS id, sessions.game_id AS gameId, sessions.track_id AS trackId, sessions.raw_file AS rawFile,
        sessions.capture_manifest_file AS captureManifestFile, jobs.status AS capturePhase
      FROM laps
      JOIN sessions ON sessions.id = laps.session_id
      LEFT JOIN session_capture_split_jobs AS jobs ON jobs.session_id = sessions.id
      WHERE laps.id IN (${ids.map(() => "?").join(",")})`,
    args: ids,
  });
  return withLapProcessingMetadata(rows as unknown as RequestedLap[]);
}

/** Opponent indexing does not touch the player's own recording. */
const isReadable = ({ state, stage }: ProcessingMetadata) => state === "ready" || stage === "opponent-index";

function describeOutcome(outcome: LapOutcome<ReplayWindowSamples | null>): ReplayWindowLap {
  const { lapId } = outcome;
  if (!outcome.available) return { lapId, status: "unavailable", reason: outcome.code === "failed" ? "unreadable" : outcome.code };
  const samples = outcome.value;
  if (!samples) return { lapId, status: "unavailable", reason: "no-position" };
  return { lapId, status: "ready", lapTime: samples.lapTime, count: samples.count, channels: encodeReplayWindowChannels(samples) };
}

export const replayWindowRoutes = new Hono()
  .onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof WorkerJobError) return c.json({ error: error.message }, error.reason === "cancelled" ? 408 : 503);
    throw error;
  })
  .post("/api/laps/replay-window", zValidator("json", ReplayWindowRequestSchema, (result) => {
    if (!result.success) throw new HTTPException(400, { message: result.error.issues[0]?.message ?? "Invalid replay window" });
  }), async (c) => {
    const { ids, axis, start, end } = c.req.valid("json");
    const found = await findLaps(ids);
    if (found.some(({ gameId, trackId }) => gameId !== found[0]!.gameId || trackId !== found[0]!.trackId)) {
      throw new HTTPException(400, { message: "Laps must belong to the same game and track" });
    }

    const unavailable = new Map<number, ReplayWindowUnavailableReason>(ids.map((id) => [id, "not-found"]));
    for (const { id, processing } of found) {
      if (isReadable(processing)) unavailable.delete(id);
      else unavailable.set(id, "unreadable");
    }
    const span = { axis, start, end };
    const outcomes = await runLapRangeJob(replayWindowJob, {
      lapIds: ids.filter((id) => !unavailable.has(id)), range: replayWindowRange(span), params: span, signal: c.req.raw.signal,
    });

    let next = 0;
    const response: ReplayWindowResponse = {
      axis, start, end,
      laps: ids.map((lapId): ReplayWindowLap => {
        const reason = unavailable.get(lapId);
        return reason ? { lapId, status: "unavailable", reason } : describeOutcome(outcomes[next++]!);
      }),
    };
    return c.json(response);
  });
