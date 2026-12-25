import { extractSavedMarkerLap, type MarkerLapJob } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import type { MarkerReferenceLap } from "@raceiq/backend-core/live-strategy/input-markers";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { markerLapToken } from "./lap-job-tokens";

export const markerLapJob: WorkerJob<MarkerLapJob, MarkerReferenceLap | null> = {
  token: markerLapToken,
  prepareLap: true,
  run: extractSavedMarkerLap,
};
