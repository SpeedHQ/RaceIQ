import type { LapCauseTrees } from "@raceiq/shared/racing/tuning/causes";
import { defineWorkerJob } from "@raceiq/worker-pool/job";

export interface LapStint {
  /** Laps between the pit stops around the focused lap, in driving order. */
  readonly lapIds: readonly number[];
  /** Laps to compare with; null when the stint is too short. */
  readonly compared: { readonly earlyId: number; readonly lateId: number } | null;
}

export interface LapCausesInput {
  readonly lapId: number;
  readonly stint: LapStint;
}

export interface LapCausesResult {
  readonly causes: LapCauseTrees;
  /** False when a lap was missing or its telemetry could not be read. */
  readonly allDecoded: boolean;
}

export const lapCauses = defineWorkerJob<LapCausesInput, LapCausesResult>("lap-causes", "lap-evidence");
