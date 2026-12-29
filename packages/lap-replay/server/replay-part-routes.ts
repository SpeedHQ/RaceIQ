import { stat } from "node:fs/promises";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { getLapSliceIndexKeys } from "@raceiq/backend-core/db/lap-slice-index-queries";
import { REPLAY_PART_MEDIA_TYPE, type ReplayPartsResponse, type ReplaySummaryResponse } from "@raceiq/lap-replay-contracts";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { TELEMETRY_PARSER_VERSIONS, TELEMETRY_RESOLVER_VERSION } from "@raceiq/shared/telemetry/resolver/versions";
import { TELEMETRY_DERIVATION_VERSION } from "@raceiq/telemetry-core/telemetry/derivations/builtins";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import { replayPartsToken, replayPartToken, replaySummaryToken, type ReplayFailure, type ReplayPartsInput, type ReplayPartsLayout } from "./lap-job-tokens";
import { findReplayLap, playerReplayIds, withOwnedWindow } from "./replay-request";
import { resolveSuspensionStops } from "./suspension-stops";

const MAX_LAYOUTS = 64;
const PartParamSchema = IdParamSchema.extend({ index: z.string().regex(/^\d+$/, "index must be a whole number").transform(Number) });
const RevisionQuerySchema = z.object({ revision: z.string().min(1) });

/** Opponents come from their own recording and routes; reading them here would mean decoding the whole field. */
const isOpponentChannel = (semanticId: string) => semanticId.includes(".competitor.") || semanticId === "identity.player-car-index";

function replayPartSemanticIds(gameId: GameId): string[] {
  return playerReplayIds(gameId).filter((semanticId) => gameId !== "lmu" || !isOpponentChannel(semanticId));
}

/** Oldest entries go first. */
const layouts = new Map<string, ReplayPartsLayout>();
const inseparableRecordings = new Set<string>();

function keepNewest(entries: Map<string, unknown> | Set<string>): void {
  for (const key of entries.keys()) {
    if (entries.size <= MAX_LAYOUTS) return;
    entries.delete(key);
  }
}

class ReplayRequestError extends Error {
  readonly failure: ReplayFailure;
  constructor(failure: ReplayFailure) {
    super("Replay request failed");
    this.failure = failure;
  }
}

const replayChanged = () => new ReplayRequestError({ status: 409, json: { code: "REPLAY_CHANGED", error: "The recording changed; load the replay again" } });

async function openReplay(id: number, gameId: GameId, expectedRevision?: string) {
  const found = await findReplayLap(id, gameId);
  if (!found) throw new ReplayRequestError({ status: 404, json: { code: "LAP_NOT_FOUND", error: "Lap not found" } });
  const { meta, source, blocked, resolveArtifact } = found;
  if (blocked) throw new ReplayRequestError({ status: blocked.status, json: { code: blocked.code, error: blocked.error } });
  const artifact = await resolveArtifact();
  if (source.captureLayoutVersion === 3 && !artifact) throw new ReplayRequestError({ status: 409, json: { error: "Live lap capture member is not committed" } });
  // A live archive gets a new identity with every lap added to it; the member of this lap stays the same.
  const artifactIdentity = source.captureLayoutVersion === 3 ? JSON.stringify(artifact!.chunk) : artifact?.publicationIdentity;
  const [recording, sliceIndexes, suspensionStops] = await Promise.all([
    artifactIdentity ?? (source.rawFile && stat(source.rawFile).then(({ size, mtimeMs }) => [size, mtimeMs])), getLapSliceIndexKeys([id]), resolveSuspensionStops(meta),
  ]);
  const ownedSource = withOwnedWindow(source, artifact);
  const identity = Bun.hash(JSON.stringify([
    id, recording, ownedSource.rawByteOffset, ownedSource.rawFrameCount, sliceIndexes.get(id), meta.carId, meta.trackId, meta.lapTime, meta.sectorTimes,
    TELEMETRY_PARSER_VERSIONS[gameId], TELEMETRY_RESOLVER_VERSION, TELEMETRY_DERIVATION_VERSION, suspensionStops, meta.suspensionIdle,
  ])).toString(36);
  const wholeLap = inseparableRecordings.has(identity);
  const revision = wholeLap ? `${identity}-whole` : identity;
  if (expectedRevision !== undefined && expectedRevision !== revision) throw replayChanged();
  const input: ReplayPartsInput = {
    lapId: id, meta, source: ownedSource, capture: artifact && { path: artifact.path, artifact: artifact.artifact }, semanticIds: replayPartSemanticIds(gameId), wholeLap,
  };
  return { identity, revision, input, suspensionStops, suspensionIdle: meta.suspensionIdle };
}

async function layOut(revision: string, input: ReplayPartsInput, signal: AbortSignal): Promise<ReplayPartsLayout> {
  const known = layouts.get(revision);
  if (known) return known;
  const result = await runWorkerJob(replayPartsToken, input, { signal });
  if (!result.ok) throw new ReplayRequestError(result);
  layouts.set(revision, result.layout);
  keepNewest(layouts);
  return result.layout;
}

function requestedGame(header: string | undefined): GameId {
  const gameId = GameIdSchema.safeParse(header);
  if (!gameId.success) throw new ReplayRequestError({ status: 400, json: { error: "Missing or invalid X-Game-Id header" } });
  return gameId.data;
}

export const replayPartRoutes = new Hono()
  .onError((error, c) => {
    if (error instanceof ReplayRequestError) return c.json(error.failure.json, error.failure.status);
    if (error instanceof WorkerJobError) return c.json({ error: error.message }, error.reason === "cancelled" ? 408 : 503);
    return c.json({ error: error.message || "Unable to replay telemetry" }, 422);
  })
  .get("/api/laps/:id/replay-parts", zValidator("param", IdParamSchema), async (c) => {
    const { revision, input } = await openReplay(c.req.valid("param").id, requestedGame(c.req.header("X-Game-Id")));
    const { sliced: _sliced, ...layout } = await layOut(revision, input, c.req.raw.signal);
    return c.json({ revision, ...layout } satisfies ReplayPartsResponse);
  })
  .get("/api/laps/:id/replay-parts/:index", zValidator("param", PartParamSchema), zValidator("query", RevisionQuerySchema), async (c) => {
    const { id, index } = c.req.valid("param");
    const { signal } = c.req.raw;
    const { identity, revision, input } = await openReplay(id, requestedGame(c.req.header("X-Game-Id")), c.req.valid("query").revision);
    const layout = await layOut(revision, input, signal);
    if (index >= layout.parts.length) return c.json({ error: "Replay part not found" }, 404);
    const result = await runWorkerJob(replayPartToken, { ...input, layout, part: index }, { signal });
    if (result.ok) return c.body(result.body, 200, { "Content-Type": REPLAY_PART_MEDIA_TYPE });
    if (!("layoutProblem" in result)) throw new ReplayRequestError(result);
    if (result.layoutProblem === "inseparable") {
      inseparableRecordings.add(identity);
      keepNewest(inseparableRecordings);
    }
    throw replayChanged();
  })
  .get("/api/laps/:id/replay-summary", zValidator("param", IdParamSchema), zValidator("query", RevisionQuerySchema), async (c) => {
    const { input: { lapId, meta }, suspensionStops, suspensionIdle } = await openReplay(c.req.valid("param").id, requestedGame(c.req.header("X-Game-Id")), c.req.valid("query").revision);
    const result = await runWorkerJob(replaySummaryToken, { lapId, meta, unit: loadSettings().unit, suspensionStops, suspensionIdle }, { signal: c.req.raw.signal });
    if (!result.ok) throw new ReplayRequestError(result);
    return c.json(JSON.parse(new TextDecoder().decode(result.body)) as ReplaySummaryResponse);
  });
