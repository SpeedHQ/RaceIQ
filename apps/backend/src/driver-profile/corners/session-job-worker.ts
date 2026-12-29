import type { WorkerJob } from "@raceiq/worker-pool/job";
import { resolveCuratedLapCorners, resolveLapSegments } from "../../tracks/corner-resolution";
import { MIN_TELEMETRY_FRAMES, withDecodedLaps } from "../decode-laps";
import { cornerFrameBuffers, cornerFrameColumns, type CornerFrameColumns, type CornerFrameLap } from "./frames";
import { cornerSessionJob, type CornerSessionRequest } from "./session-job";

function decodeSessionLaps({ gameId, trackId, lapIds }: CornerSessionRequest): Promise<CornerFrameColumns | null> {
  return withDecodedLaps(lapIds, async (loaded) => {
    const segments = await resolveLapSegments(trackId, gameId);
    const laps: CornerFrameLap[] = [];
    for (const lap of loaded) {
      if (lap.parseError || lap.telemetry.length < MIN_TELEMETRY_FRAMES) continue;
      const corners = await resolveCuratedLapCorners(trackId, gameId, lap.telemetry, { segments });
      laps.push({ id: lap.id, telemetry: lap.telemetry, sectorTimes: lap.sectorTimes, corners });
    }
    return laps.length > 0 ? cornerFrameColumns(laps, gameId) : null;
  });
}

export const cornerSessionWorkerJob: WorkerJob<CornerSessionRequest, CornerFrameColumns | null> = {
  token: cornerSessionJob,
  prepareLap: true,
  run: decodeSessionLaps,
  transfer: (columns) => (columns ? cornerFrameBuffers(columns) : []),
};
