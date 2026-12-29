import type { MarkerLapRunner } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { markerLapToken } from "./lap-job-tokens";

export const loadMarkerLapOnPool: MarkerLapRunner = (job) => runWorkerJob(markerLapToken, job);
