import type { LapStyleSummary } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import type { LapAnalysis } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { defineWorkerJob } from "@raceiq/worker-pool/job";

export interface DriverLapWork {
  lapId: number;
  /** `insights` adds the detector scan; `metrics` adds the scan and the full metrics row. */
  work: "style" | "insights" | "metrics";
}

/** Laps of one unsplit recording travel together so the file is decoded in a single pass. */
export interface DriverLapRequest {
  laps: readonly DriverLapWork[];
}

export interface DriverLapResult {
  lapId: number;
  frameCount: number;
  parseError: string | null;
  /** Null when the lap failed to decode or has too few frames to profile. */
  style: LapStyleSummary | null;
  /** Insight text is in stored units; the main thread localizes it. */
  analysis: LapAnalysis | null;
}

/** Laps that no longer exist have no entry in the result. */
export const driverLapsJob = defineWorkerJob<DriverLapRequest, DriverLapResult[]>("driver-profile-laps", "driver-profile");
