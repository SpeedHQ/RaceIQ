import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { getOrComputeLapInsights, recomputeLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { getLapMetaById, getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { opponentRoutes } from "./opponent-routes";
import { replayPartRoutes } from "./replay-part-routes";
import { findReplayLap, playerReplayIds, processingFailure, semanticReplayIds, withOwnedWindow, type ReplayArtifact } from "./replay-request";
import { replayWindowRoutes } from "./replay-window-routes";
import { sceneRoutes } from "./scene-host";
import { resolveTelemetryReplay } from "@raceiq/backend-core/telemetry/replay";
import { MOTION_REPLAY_MEDIA_TYPE, SEMANTIC_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";
import type { ReplayFailure } from "./lap-job-tokens";
import { loadReplayRawCapture } from "./semantic-replay-decoder";
import { replaySemanticOnPool } from "./semantic-replay-job";
const IRACING_TRACK_MAP_SEMANTIC_IDS: Record<string, true> = {
  "identity.track.latitude": true,
  "identity.track.longitude": true,
  "motion.latitude": true,
  "motion.longitude": true,
  "timing.lap-fraction": true,
};
import { resolveSuspensionStops } from "./suspension-stops";

// `timing.last-lap` times frames a lap carries from before the game reset its lap clock.
const motionChannels = ["timing.current-lap", "timing.last-lap", "timing.distance-traveled", "motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw", "motion.speed", "inputs.throttle", "inputs.brake", "inputs.steer"];

export { semanticReplayIds };

function selectSemanticIds(gameId: GameId, query: string | undefined, motionOnly: boolean): { semanticIds: string[] } | { error: string } {
  const replayIds = playerReplayIds(gameId);
  const selectedIds = query?.split(",").filter(Boolean);
  const unknownIds = selectedIds?.filter((semanticId) => !replayIds.includes(semanticId)) ?? [];
  if (unknownIds.length > 0) return { error: `Unknown semantic IDs: ${unknownIds.join(", ")}` };
  const allIds = selectedIds ?? replayIds;
  return { semanticIds: motionOnly ? allIds.filter(id => motionChannels.includes(id)) : allIds };
}

export const replayRoutes = new Hono()
  .get("/api/laps/:id/semantic-telemetry", zValidator("param", IdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const gameIdResult = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameIdResult.success) return c.json({ error: "Missing or invalid X-Game-Id header" }, 400);
    c.header("Vary", "Accept");
    try {
      const found = await findReplayLap(id, gameIdResult.data);
      if (!found) return c.json({ error: "Lap not found" }, 404);
      const { meta, source, blocked, resolveArtifact } = found;
      if (blocked) return c.json({ code: blocked.code, error: blocked.error }, blocked.status);
      const trackMapView = c.req.query("view") === "track-map";
      const accepted = c.req.header("Accept")?.split(",").map(value => value.trim());
      const motionOnly = accepted?.includes(MOTION_REPLAY_MEDIA_TYPE) ?? false;
      if (!trackMapView) {
        const compact = motionOnly || accepted?.includes(SEMANTIC_REPLAY_MEDIA_TYPE) === true;
        let failures: { beforeCapture?: ReplayFailure; afterCapture?: ReplayFailure } = {};
        let artifact: ReplayArtifact | undefined;
        try {
          artifact = await resolveArtifact();
          if (source.captureLayoutVersion === 3 && !artifact) failures = { beforeCapture: { status: 409, json: { error: "Live lap capture member is not committed" } } };
        } catch (error) {
          failures = { beforeCapture: { status: 422, json: { error: error instanceof Error ? error.message : "Unable to replay telemetry" } } };
        }
        const selection = selectSemanticIds(gameIdResult.data, c.req.query("semanticIds"), motionOnly);
        if ("error" in selection) failures.afterCapture = { status: 400, json: { error: selection.error } };
        const result = await replaySemanticOnPool({
          lapId: id, meta, source: withOwnedWindow(source, artifact), capture: artifact && { path: artifact.path, artifact: artifact.artifact },
          semanticIds: "semanticIds" in selection ? selection.semanticIds : [], motionOnly, compact,
          unit: motionOnly ? "metric" : loadSettings().unit,
          suspensionStops: motionOnly ? null : await resolveSuspensionStops(meta),
          suspensionIdle: meta.suspensionIdle,
          ...failures,
        });
        return result.ok
          ? new Response(result.body, { headers: { "Content-Type": result.contentType, Vary: "Accept" } })
          : new Response(JSON.stringify(result.json), { status: result.status, headers: { "Content-Type": "application/json", Vary: "Accept" } });
      }
      const lap = await getLapById(id, meta.processing);
      if (!lap) return c.json({ error: "Lap not found" }, 404);
      if (gameIdResult.data !== "iracing") return c.json({ error: "Track map replay is only available for iRacing" }, 400);
      if (lap.parseError) return c.json({ lapId: id, trackOrigin: null, samples: [], parseError: lap.parseError });
      const artifact = await resolveArtifact();
      if (source.captureLayoutVersion === 3 && !artifact) return c.json({ error: "Live lap capture member is not committed" }, 409);
      const replaySource = withOwnedWindow(source, artifact);
      const rawCapture = await loadReplayRawCapture(source, meta, artifact && { path: artifact.path, artifact: artifact.artifact });
      const trackMapSemanticIds = semanticReplayIds("iracing").filter((semanticId) => IRACING_TRACK_MAP_SEMANTIC_IDS[semanticId] === true);
      const trackMapReplay = resolveTelemetryReplay(id, replaySource, lap.telemetry, trackMapSemanticIds, rawCapture);
      const readNumber = (values: typeof trackMapReplay.envelopes[number]["values"], semanticId: string) => {
        const value = values.find((entry) => entry.semanticId === semanticId);
        return value
          && (value.state === undefined || value.state === "ok")
          && (value.freshness === undefined || value.freshness === "fresh")
          && typeof value.value === "number"
          && Number.isFinite(value.value)
          ? value.value
          : null;
      };
      const firstNumber = (semanticId: string) => {
        for (const envelope of trackMapReplay.envelopes) {
          const value = readNumber(envelope.values, semanticId);
          if (value !== null) return value;
        }
        return null;
      };
      const latitude = firstNumber("identity.track.latitude");
      const longitude = firstNumber("identity.track.longitude");
      return c.json({
        lapId: trackMapReplay.lapId,
        trackOrigin: latitude !== null && longitude !== null ? { latitude, longitude } : null,
        samples: trackMapReplay.envelopes.map(({ values }) => ({
          latitude: readNumber(values, "motion.latitude"),
          longitude: readNumber(values, "motion.longitude"),
          fraction: readNumber(values, "timing.lap-fraction"),
        })),
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Unable to replay telemetry" }, 422);
    }
  })
  .post("/api/laps/:id/insights/rerun", zValidator("param", IdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const meta = await getLapMetaById(id);
    if (!meta) return c.json({ error: "Lap not found or has no telemetry" }, 404);
    const blocked = processingFailure(meta.processing);
    if (blocked) return c.json({ code: blocked.code, error: blocked.error }, blocked.status);
    const insights = await recomputeLapInsights(id);
    return insights ? c.json({ insights }) : c.json({ error: "Lap not found or has no telemetry" }, 404);
  })
  .get("/api/laps/:id/insights", zValidator("param", IdParamSchema), async (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "Missing or invalid X-Game-Id header" }, 400);
    const { id } = c.req.valid("param");
    const meta = await getLapMetaById(id);
    if (!meta || meta.gameId !== gameId.data) return c.json({ error: "Lap not found" }, 404);
    const blocked = processingFailure(meta.processing);
    if (blocked) return c.json({ code: blocked.code, error: blocked.error }, blocked.status);
    return c.json({ insights: await getOrComputeLapInsights(id) ?? [] });
  })
  .route("/", replayPartRoutes)
  .route("/", replayWindowRoutes)
  .route("/", sceneRoutes)
  .route("/", opponentRoutes);
