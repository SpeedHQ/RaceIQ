import { getGame } from "@raceiq/shared/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import { runInsightScanWithCoverage } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan";
import { processLap, restoreFrameIndices } from "@raceiq/analysis-core/racing/analysis/laps/insights/process";
import { localizeInsightSpeeds } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-core";
import { INSIGHT_DETECTORS } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { loadGeneratedRacingLineReference, resolveLapAnalysisContext } from "@raceiq/backend-core/lap-analysis/insights";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { type LapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { loadSessionCapture, type SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { createRawCaptureIdentity, loadRawCaptureIdentity, type RawCaptureIdentity } from "@raceiq/backend-core/session-capture/identity";
import { visitTelemetryReplayFrames } from "@raceiq/backend-core/telemetry/replay";
import { canonicalizeTelemetryScalar, canonicalTelemetryValue } from "@raceiq/telemetry-core/telemetry/replay/canonicalize";
import { createLmuContextEncoder, encodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SuspensionStops, SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { createSemanticReplayEncoder, MOTION_REPLAY_MEDIA_TYPE, SEMANTIC_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";
import type { SceneDecoder } from "./scene-engine/scene-decoder";

interface ReplayCapture { path: string; artifact?: SessionCaptureSource["artifact"] }
export type ReplayFailure = { status: 200 | 400 | 404 | 409 | 422; json: object };

export interface SemanticReplayInput {
  lapId: number;
  meta: LapMeta;
  source: LapReplaySource;
  capture: ReplayCapture | undefined;
  semanticIds: string[];
  motionOnly: boolean;
  compact: boolean;
  unit: "metric" | "imperial";
  suspensionStops: SuspensionStops | null;
  /** Answers decided on the main thread that apply once the lap is known to parse; a lap that cannot parse is reported first. */
  beforeCapture?: ReplayFailure;
  afterCapture?: ReplayFailure;
}

export type SemanticReplayResult = { ok: true; contentType: string; body: Uint8Array<ArrayBuffer> } | ({ ok: false } & ReplayFailure);

interface SemanticMetadataInput {
  lapId: number;
  gameId: GameId;
  meta: LapMeta;
  packets: TelemetryPacket[];
  requestedSemanticIds: string[];
  nativeSectorStarts: number[] | null;
  unit: "metric" | "imperial";
  suspensionStops: SuspensionStops | null;
  parseError: string | null;
}

const timestampMilliseconds = (timestamp: { domain: string; milliseconds?: number; nanoseconds?: bigint }) =>
  timestamp.domain === "monotonic" ? Number(timestamp.nanoseconds ?? 0n) / 1_000_000 : timestamp.milliseconds ?? 0;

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

function unparsedLapReplay(lapId: number, meta: LapMeta, parseError: string) {
  return {
    lapId, requestedSemanticIds: [], sectorTimes: meta.sectorTimes ?? null,
    sectorStarts: null, insights: [], detectorCoverage: INSIGHT_DETECTORS.map((detector) => ({ ...detector, status: "unavailable" as const, reason: "Lap telemetry could not be parsed" })), parseError, envelopes: [],
  } satisfies SemanticLapTelemetry;
}

export async function loadReplayRawCapture(source: LapReplaySource, meta: Pick<LapMeta, "carId" | "trackId">, capture: ReplayCapture | undefined) {
  if (source.gameId !== "iracing" || source.rawFile?.toLowerCase().endsWith(".ibt")) return undefined;
  if (capture) {
    return createRawCaptureIdentity(
      await loadSessionCapture({ rawFile: capture.path, artifact: capture.artifact, source: null, gameId: source.gameId, carId: meta.carId, trackId: meta.trackId }),
      capture.artifact ? "gzip" : "identity",
    );
  }
  return source.rawFile ? await loadRawCaptureIdentity(source.rawFile) : undefined;
}

function nativeSectorStarts(gameId: GameId, firstPacket: TelemetryPacket | undefined) {
  const game = getGame(gameId);
  return (firstPacket && game.nativeSectors ? game.getNativeSectorLayout?.(firstPacket) : undefined)?.starts;
}

async function semanticReplayMetadata({ lapId, gameId, meta, packets, requestedSemanticIds, nativeSectorStarts: sectorStarts, unit, suspensionStops, parseError }: SemanticMetadataInput) {
  const processed = processLap(packets, gameId);
  const analysis = runInsightScanWithCoverage(processed.packets, gameId, resolveLapAnalysisContext(gameId, meta.trackId, processed.packets, await loadGeneratedRacingLineReference(gameId, meta.trackId, meta.carId)));
  restoreFrameIndices(analysis.insights, processed.sourceIndices);
  return {
    lapId, requestedSemanticIds,
    sectorTimes: meta.sectorTimes ?? null, sectorStarts,
    insights: localizeInsightSpeeds(analysis.insights, unit), detectorCoverage: analysis.detectorCoverage, parseError,
    suspensionStops,
  };
}

const jsonBody = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

type EnvelopeValues = SemanticLapTelemetry["envelopes"][number]["values"];

async function encodeVerboseReplay(input: SemanticReplayInput, replayPackets: TelemetryPacket[], rawCapture: RawCaptureIdentity | undefined, parseError: string | null): Promise<SemanticReplayResult> {
  const { lapId, meta, source, semanticIds } = input;
  const envelopeJson: string[] = [];
  const resolvedValues: ResolvedValue<unknown>[] = [];
  const requestedSemanticIds = visitTelemetryReplayFrames(lapId, source, replayPackets, semanticIds, (frame, _resolver, slots) => {
    const resolved = frame.view.resolveMany(slots, resolvedValues);
    const values: EnvelopeValues = new Array(resolved.length);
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
  const metadata: Omit<SemanticLapTelemetry, "envelopes"> = await semanticReplayMetadata({
    lapId, gameId: source.gameId, meta, packets: replayPackets, requestedSemanticIds, nativeSectorStarts: nativeSectorStarts(source.gameId, replayPackets[0]) ?? null,
    unit: input.unit, suspensionStops: input.suspensionStops, parseError,
  });
  const head = JSON.stringify(metadata);
  return { ok: true, contentType: "application/json", body: new TextEncoder().encode(`${head.slice(0, -1)},"envelopes":[${envelopeJson.join(",")}]}`) };
}

async function encodeCompactReplay(input: SemanticReplayInput): Promise<SemanticReplayResult> {
  const { lapId, meta, source, capture, semanticIds, motionOnly, compact } = input;
  const lap = await getLapById(lapId, meta.processing);
  if (!lap) return { ok: false, status: 404, json: { error: "Lap not found" } };
  if (lap.parseError) return { ok: false, status: 200, json: unparsedLapReplay(lapId, meta, lap.parseError) };
  if (input.beforeCapture) return { ok: false, ...input.beforeCapture };
  const rawCapture = await loadReplayRawCapture(source, meta, capture);
  if (input.afterCapture) return { ok: false, ...input.afterCapture };
  const replayPackets = meta.gameId === "f1-2025" ? f1FlashbackReplay(lap.telemetry) : lap.telemetry;
  if (!compact) return encodeVerboseReplay(input, replayPackets, rawCapture, lap.parseError ?? null);
  const encoder = createSemanticReplayEncoder();
  const encodeContext = createLmuContextEncoder();
  const requestedSemanticIds = visitTelemetryReplayFrames(lapId, source, replayPackets, semanticIds, (frame, _resolver, slots) => {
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
  }, rawCapture);
  const sectorStarts = nativeSectorStarts(source.gameId, replayPackets[0]);
  if (motionOnly) {
    return { ok: true, contentType: MOTION_REPLAY_MEDIA_TYPE, body: jsonBody(encoder.finish({ lapId, requestedSemanticIds, sectorTimes: meta.sectorTimes, sectorStarts })) };
  }
  const metadata = await semanticReplayMetadata({
    lapId, gameId: source.gameId, meta, packets: replayPackets, requestedSemanticIds, nativeSectorStarts: sectorStarts ?? null,
    unit: input.unit, suspensionStops: input.suspensionStops, parseError: lap.parseError ?? null,
  });
  return { ok: true, contentType: SEMANTIC_REPLAY_MEDIA_TYPE, body: jsonBody(encoder.finish(metadata)) };
}

export const SEMANTIC_REPLAY_JOB = "semantic-replay";

export const semanticReplayDecoder: SceneDecoder<SemanticReplayInput, SemanticReplayResult> = {
  async decode(input) {
    try {
      return await encodeCompactReplay(input);
    } catch (error) {
      return { ok: false, status: 422, json: { error: error instanceof Error ? error.message : "Unable to replay telemetry" } };
    }
  },
  transfer: (result) => (result.ok ? [result.body.buffer as ArrayBuffer] : []),
};
