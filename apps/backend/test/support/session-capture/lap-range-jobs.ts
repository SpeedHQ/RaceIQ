import { defineLapRangeJob, runLapRangeJob, type LapOutcome, type LapRangeBatch } from "@raceiq/backend-core/db/lap-range-fan-out";
import { defineWorkerJob, type AnyWorkerJob, type WorkerJob } from "@raceiq/worker-pool/job";

interface ProbeParams {
  readonly failsOnLap?: number;
  readonly killsWorkerOnLap?: number;
}

/** Speeds of the range, moved to the caller as a typed array. */
export const speedProbeJob = defineLapRangeJob<ProbeParams, Float64Array<ArrayBuffer>>(
  "speed-probe",
  ({ lap, packets }, { failsOnLap, killsWorkerOnLap }) => {
    if (lap.id === failsOnLap) throw new Error("probe refused this lap");
    if (lap.id === killsWorkerOnLap) process.exit(1);
    return Float64Array.from(packets, ({ Speed }) => Speed);
  },
  { transferValue: (speeds) => [speeds.buffer] },
);

export const nestedProbe = defineWorkerJob<LapRangeBatch<ProbeParams>, LapOutcome<Float64Array<ArrayBuffer>>[]>("nested-probe", "lap-evidence");

export const lapRangeTestJobs: readonly AnyWorkerJob[] = [
  speedProbeJob,
  { token: nestedProbe, prepareLap: false, run: (batch) => runLapRangeJob(speedProbeJob, batch) } satisfies WorkerJob<LapRangeBatch<ProbeParams>, LapOutcome<Float64Array<ArrayBuffer>>[]>,
];
