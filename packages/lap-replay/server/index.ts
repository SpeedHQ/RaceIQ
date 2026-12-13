import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { analyseSemanticIds } from "@raceiq/shared/games/metric-contracts";
import { liveSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
import { runInsightScanWithCoverage } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan";
import { processLap, restoreFrameIndices } from "@raceiq/analysis-core/racing/analysis/laps/insights/process";
import { localizeInsightSpeeds } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-core";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { INSIGHT_DETECTORS } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { loadGeneratedRacingLineReference, resolveLapAnalysisContext } from "@raceiq/backend-core/lap-analysis/insights";
import { getOrComputeLapInsights, recomputeLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { getLapMetaById, getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getLapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { loadSessionCapture, resolveLapCaptureArtifact, resolveLiveLapCaptureArtifact } from "@raceiq/backend-core/session-capture/source-loader";
import { createRawCaptureIdentity, loadRawCaptureIdentity } from "@raceiq/backend-core/session-capture/identity";
import { getLiveLapCaptureSnapshot } from "@raceiq/backend-core/db/live-capture-queries";
import { opponentRoutes } from "./opponent-routes";
import { sceneRoutes } from "./scene-host";
import { resolveTelemetryReplay, visitTelemetryReplayFrames } from "@raceiq/backend-core/telemetry/replay";
import { canonicalizeTelemetryScalar, canonicalTelemetryValue } from "@raceiq/telemetry-core/telemetry/replay/canonicalize";
import { createLmuContextEncoder, encodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { createSemanticReplayEncoder, MOTION_REPLAY_MEDIA_TYPE, SEMANTIC_REPLAY_MEDIA_TYPE } from "../contracts/replay-wire";
import type { SemanticLapTelemetry } from "../contracts/replay";
const IRACING_TRACK_MAP_SEMANTIC_IDS: Record<string, true> = {
  "identity.track.latitude": true,
  "identity.track.longitude": true,
  "motion.latitude": true,
  "motion.longitude": true,
  "timing.lap-fraction": true,
};
import { resolveSuspensionStops } from "./suspension-stops";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

// `timing.last-lap` times frames a lap carries from before the game reset its lap clock.
const motionChannels = ["timing.current-lap", "timing.last-lap", "timing.distance-traveled", "motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw", "motion.speed", "inputs.throttle", "inputs.brake", "inputs.steer"];

export function semanticReplayIds(gameId: GameId): readonly string[] {
  // Replay bounces the body by metric suspension travel and places the car and track on recorded height,
  // even where Analyse only reads normalized travel and the XZ map.
  const ids = new Set([...analyseSemanticIds(getGame(gameId)), "suspension.suspension-travel-m", "motion.position-y", "timing.last-lap"]);
  if (gameId === "ac-evo") ids.add("fuel.battery-charge-fraction");
  return [...ids];
}
const timestampMilliseconds = (timestamp: { domain: string; milliseconds?: number; nanoseconds?: bigint }) =>
  timestamp.domain === "monotonic" ? Number(timestamp.nanoseconds ?? 0n) / 1_000_000 : timestamp.milliseconds ?? 0;

function processingFailure(processing: ProcessingMetadata) {
  if (processing.state === "queued" || processing.state === "processing") {
    return { code: "RECORDING_PROCESSING", error: "Recording is queued or processing", status: 409 as const };
  }
  if (processing.state === "failed") {
    return { code: "RECORDING_PROCESSING_FAILED", error: processing.error, status: 422 as const };
  }
  return null;
}

function f1FlashbackReplay(packets: TelemetryPacket[]): TelemetryPacket[] {
  let kept: TelemetryPacket[] | undefined;
  for (let i = 1; i < packets.length; i++) {
    const packet = packets[i]!;
    let previous = packets[i - 1]!;
    if (previous.LapNumber === packet.LapNumber && packet.TimestampMS < previous.TimestampMS) {
      // The game replaces this span of the lap after a flashback. Keep the
      // original capture intact and remove the abandoned attempt from replay.
      kept ??= packets.slice(0, i);
      while (kept.length && previous.LapNumber === packet.LapNumber && previous.TimestampMS >= packet.TimestampMS) {
        kept.pop();
        previous = kept[kept.length - 1]!;
      }
    }
    kept?.push(packet);
  }
  return kept ?? packets;
}

const ENVELOPES_PER_CHUNK = 512;

function semanticTelemetryJsonStream(metadataJson: string, envelopeJson: string[]): ReadableStream<Uint8Array> {
  const text = new TextEncoder();
  let next = -1;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < 0) {
        controller.enqueue(text.encode(`${metadataJson.slice(0, -1)},"envelopes":[`));
        next = 0;
        return;
      }
      if (next >= envelopeJson.length) {
        controller.enqueue(text.encode("]}"));
        controller.close();
        return;
      }
      const end = Math.min(next + ENVELOPES_PER_CHUNK, envelopeJson.length);
      let chunk = next > 0 ? "," : "";
      for (let index = next; index < end; index++) {
        chunk += index > next ? `,${envelopeJson[index]}` : envelopeJson[index];
        envelopeJson[index] = "";
      }
      controller.enqueue(text.encode(chunk));
      next = end;
    },
  });
}

export const replayRoutes = new Hono()
  .get("/api/laps/:id/semantic-telemetry", zValidator("param", IdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const gameIdResult = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameIdResult.success) return c.json({ error: "Missing or invalid X-Game-Id header" }, 400);
    c.header("Vary", "Accept");
    try {
      const meta = await getLapMetaById(id);
      if (!meta || meta.gameId !== gameIdResult.data) return c.json({ error: "Lap not found" }, 404);
      const source = await getLapReplaySource(id);
      if (!source) return c.json({ error: "Lap not found" }, 404);
      const live = source.captureLayoutVersion === 3 ? await getLiveLapCaptureSnapshot(source.sessionId, id) : null;
      if (!(source.captureLayoutVersion === 3 && !live) && meta.processing.stage !== "opponent-index") {
        const blocked = processingFailure(meta.processing);
        if (blocked) return c.json({ code: blocked.code, error: blocked.error }, blocked.status);
      }
      const lap = await getLapById(id, meta.processing);
      if (!lap) return c.json({ error: "Lap not found" }, 404);
      const trackMapView = c.req.query("view") === "track-map";
      if (trackMapView && gameIdResult.data !== "iracing") return c.json({ error: "Track map replay is only available for iRacing" }, 400);
      if (lap.parseError) {
        if (trackMapView) return c.json({ lapId: id, trackOrigin: null, samples: [], parseError: lap.parseError });
        return c.json({
          lapId: id, requestedSemanticIds: [], sectorTimes: meta.sectorTimes ?? null,
          sectorStarts: null, insights: [], detectorCoverage: INSIGHT_DETECTORS.map((detector) => ({ ...detector, status: "unavailable" as const, reason: "Lap telemetry could not be parsed" })), parseError: lap.parseError, envelopes: [],
        } satisfies SemanticLapTelemetry);
      }
      const artifact = source.captureLayoutVersion === 3
        ? live ? resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot) : undefined
        : (source.captureLayoutVersion === 1 || source.captureLayoutVersion === 2) && source.captureManifestFile && source.captureChunkId
          ? await resolveLapCaptureArtifact(source.captureManifestFile, source.captureChunkId, id, source)
          : undefined;
      if (source.captureLayoutVersion === 3 && !artifact) return c.json({ error: "Live lap capture member is not committed" }, 409);
      const replaySource = artifact
        ? { ...source, rawByteOffset: artifact.chunk.ownedFrameByteOffset!, rawFrameCount: artifact.chunk.ownedFrameCount! }
        : source;
      const rawCapture = source.gameId === "iracing" && !source.rawFile?.toLowerCase().endsWith(".ibt")
        ? artifact
          ? createRawCaptureIdentity(
              await loadSessionCapture({ rawFile: artifact.path, artifact: artifact.artifact, source: null, gameId: source.gameId, carId: meta.carId, trackId: meta.trackId }),
              artifact.artifact ? "gzip" : "identity",
            )
          : source.rawFile ? await loadRawCaptureIdentity(source.rawFile) : undefined
        : undefined;
      if (trackMapView) {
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
      }
      const accepted = c.req.header("Accept")?.split(",").map(value => value.trim());
      const motionOnly = accepted?.includes(MOTION_REPLAY_MEDIA_TYPE);
      const replayIds = meta.gameId === "lmu" ? [...new Set([...semanticReplayIds(meta.gameId), ...liveSemanticIds("lmu")])] : semanticReplayIds(meta.gameId);
      const selectedIds = c.req.query("semanticIds")?.split(",").filter(Boolean);
      const unknownIds = selectedIds?.filter((semanticId) => !replayIds.includes(semanticId)) ?? [];
      if (unknownIds.length > 0) return c.json({ error: `Unknown semantic IDs: ${unknownIds.join(", ")}` }, 400);
      const allIds = selectedIds ?? replayIds;
      const semanticIds = motionOnly ? allIds.filter(id => motionChannels.includes(id)) : allIds;
      const replayPackets = meta.gameId === "f1-2025" ? f1FlashbackReplay(lap.telemetry) : lap.telemetry;
      const compact = motionOnly || accepted?.includes(SEMANTIC_REPLAY_MEDIA_TYPE);
      const encoder = compact ? createSemanticReplayEncoder() : undefined;
      const encodeContext = createLmuContextEncoder();
      const envelopeJson: string[] = [];
      const resolvedValues: ResolvedValue<unknown>[] = [];
      const requestedSemanticIds = encoder
        ? visitTelemetryReplayFrames(id, replaySource, replayPackets, semanticIds, (frame, _resolver, slots) => {
            encoder.addFrame({
              sequence: frame.sequence,
              observedAt: { domain: "wall-clock", milliseconds: timestampMilliseconds(frame.observedAt) },
              receivedAt: { domain: "wall-clock", milliseconds: timestampMilliseconds(frame.receivedAt) },
              simulator: source.gameId,
              values: slots.map((slot) => {
                const sample = frame.view.resolveSample(slot);
                sample.value = canonicalizeTelemetryScalar(sample.value, sample.semanticId);
                return sample;
              }),
              // Player-lap context omits the per-frame scoring table; opponent replays use the opponent routes.
              ...(!motionOnly && meta.gameId === "lmu" && frame.packet.lmuContext ? { lmu: encodeContext(frame.packet.lmuContext.playerVehicleId === null ? frame.packet.lmuContext : { ...frame.packet.lmuContext, competitors: undefined }) } : {}),
            });
          }, rawCapture)
        : visitTelemetryReplayFrames(id, replaySource, replayPackets, semanticIds, (frame, _resolver, slots) => {
            const resolved = frame.view.resolveMany(slots, resolvedValues);
            const values: SemanticLapTelemetry["envelopes"][number]["values"] = new Array(resolved.length);
            for (let index = 0; index < resolved.length; index++) {
              const { semanticId, value, unit, state, freshness } = canonicalTelemetryValue(slots[index], resolved[index]);
              values[index] = { semanticId, value, unit, state, freshness };
            }
            const lmu = source.gameId === "lmu" && frame.packet.lmuContext ? encodeLmuContext(frame.packet.lmuContext) : undefined;
            const envelope: SemanticLapTelemetry["envelopes"][number] = {
              sequence: frame.sequence,
              observedAt: { domain: "wall-clock", milliseconds: timestampMilliseconds(frame.observedAt) },
              receivedAt: { domain: "wall-clock", milliseconds: timestampMilliseconds(frame.receivedAt) },
              simulator: source.gameId,
              values,
              ...(lmu ? { lmu: lmu.playerVehicleId === null ? lmu : { ...lmu, competitors: undefined } } : {}),
            };
            envelopeJson.push(JSON.stringify(envelope));
          }, rawCapture);
      const replayGame = getGame(meta.gameId);
      const nativeLayout = replayGame.nativeSectors ? replayGame.getNativeSectorLayout?.(replayPackets[0]) : undefined;
      if (motionOnly && encoder) {
        return c.body(JSON.stringify(encoder.finish({ lapId: id, requestedSemanticIds, sectorTimes: meta.sectorTimes, sectorStarts: nativeLayout?.starts })), 200, { "Content-Type": MOTION_REPLAY_MEDIA_TYPE });
      }
      const processed = processLap(replayPackets, meta.gameId);
      const analysis = runInsightScanWithCoverage(processed.packets, meta.gameId, resolveLapAnalysisContext(meta.gameId, meta.trackId, processed.packets, await loadGeneratedRacingLineReference(meta.gameId, meta.trackId, meta.carId)));
      restoreFrameIndices(analysis.insights, processed.sourceIndices);
      const metadata = {
        lapId: id, requestedSemanticIds,
        sectorTimes: meta.sectorTimes ?? null, sectorStarts: nativeLayout?.starts ?? null,
        insights: localizeInsightSpeeds(analysis.insights, loadSettings().unit), detectorCoverage: analysis.detectorCoverage, parseError: lap.parseError ?? null,
        suspensionStops: await resolveSuspensionStops(meta),
      };
      if (encoder) {
        return c.body(JSON.stringify(encoder.finish(metadata)), 200, { "Content-Type": SEMANTIC_REPLAY_MEDIA_TYPE });
      }
      const verboseMetadata: Omit<SemanticLapTelemetry, "envelopes"> = metadata;
      return c.body(semanticTelemetryJsonStream(JSON.stringify(verboseMetadata), envelopeJson), 200, { "Content-Type": "application/json" });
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
  .route("/", sceneRoutes)
  .route("/", opponentRoutes);
