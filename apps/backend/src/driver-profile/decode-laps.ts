import { getLapsByIds, type LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";

/** Minimum decoded frames for a lap to be worth reducing into profile inputs. */
export const MIN_TELEMETRY_FRAMES = 30;

/** Decodes laps for one use and leaves the telemetry cache as it was. */
export async function withDecodedLaps<T>(lapIds: readonly number[], use: (laps: LapWithTelemetry[]) => Promise<T>): Promise<T> {
  const uncached = lapIds.filter((lapId) => !cacheGet(lapId));
  try {
    return await use(await getLapsByIds([...lapIds], {
      cacheTelemetry: false,
      processingByLapId: new Map(lapIds.map((lapId) => [lapId, { state: "ready", stage: null, error: null }])),
    }));
  } finally {
    // The single-lap decode fallback caches telemetry even with `cacheTelemetry: false`.
    for (const lapId of uncached) cacheDelete(lapId);
  }
}
