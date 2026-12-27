import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { analyseSemanticIds } from "@raceiq/shared/games/metric-contracts";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { liveSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
import { getLapMetaById } from "@raceiq/backend-core/db/lap-read-queries";
import { getLiveLapCaptureSnapshot } from "@raceiq/backend-core/db/live-capture-queries";
import { getLapReplaySource, type LapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { resolveLapCaptureArtifact, resolveLiveLapCaptureArtifact } from "@raceiq/backend-core/session-capture/source-loader";

export function semanticReplayIds(gameId: GameId): string[] {
  // Replay bounces the body by metric suspension travel and places the car and track on recorded height,
  // even where Analyse only reads normalized travel and the XZ map.
  const ids = new Set([...analyseSemanticIds(getGame(gameId)), "suspension.suspension-travel-m", "motion.position-y", "timing.last-lap"]);
  if (gameId === "ac-evo") ids.add("fuel.battery-charge-fraction");
  return [...ids];
}

/** Every channel a replay of a player lap can ask for. */
export function playerReplayIds(gameId: GameId): string[] {
  return gameId === "lmu" ? [...new Set([...semanticReplayIds(gameId), ...liveSemanticIds("lmu")])] : semanticReplayIds(gameId);
}

export function processingFailure(processing: ProcessingMetadata) {
  if (processing.state === "queued" || processing.state === "processing") {
    return { code: "RECORDING_PROCESSING", error: "Recording is queued or processing", status: 409 as const };
  }
  if (processing.state === "failed") {
    return { code: "RECORDING_PROCESSING_FAILED", error: processing.error, status: 422 as const };
  }
  return null;
}

export type ReplayArtifact = Awaited<ReturnType<typeof resolveLapCaptureArtifact>> | ReturnType<typeof resolveLiveLapCaptureArtifact>;

/** A lap of the requested game that can be replayed now, and where its recording is. Null when there is no such lap. */
export async function findReplayLap(id: number, gameId: GameId) {
  const meta = await getLapMetaById(id);
  if (!meta || meta.gameId !== gameId) return null;
  const source = await getLapReplaySource(id);
  if (!source) return null;
  const live = source.captureLayoutVersion === 3 ? await getLiveLapCaptureSnapshot(source.sessionId, id) : null;
  const readable = (source.captureLayoutVersion === 3 && !live) || meta.processing.stage === "opponent-index";
  return {
    meta, source,
    blocked: readable ? null : processingFailure(meta.processing),
    resolveArtifact: async (): Promise<ReplayArtifact | undefined> => {
      if (source.captureLayoutVersion === 3) return live ? resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot) : undefined;
      return (source.captureLayoutVersion === 1 || source.captureLayoutVersion === 2) && source.captureManifestFile && source.captureChunkId
        ? resolveLapCaptureArtifact(source.captureManifestFile, source.captureChunkId, id, source)
        : undefined;
    },
  };
}

export function withOwnedWindow(source: LapReplaySource, artifact: ReplayArtifact | undefined): LapReplaySource {
  return artifact ? { ...source, rawByteOffset: artifact.chunk.ownedFrameByteOffset!, rawFrameCount: artifact.chunk.ownedFrameCount! } : source;
}
