import { availableParallelism } from "node:os";

export type WorkerJobType = "scene-asset" | "lap-replay" | "replay-part" | "replay-summary" | "replay-window" | "line-spread" | "ai-coaching" | "lap-evidence" | "lap-range" | "racing-line" | "driver-profile" | "lap-slicing" | "engineer-query";

export interface WorkerJobTypeConfig {
  /** Lower numbers start first. */
  readonly priority: 0 | 1 | 2;
  readonly max: number;
  readonly whileRecording: "run" | "reject";
  /** Replaces the pool's job timeout for this type. */
  readonly timeoutMs?: number;
}

export const WORKER_JOB_TYPES: Readonly<Record<WorkerJobType, WorkerJobTypeConfig>> = {
  "engineer-query": { priority: 0, max: 1, whileRecording: "run", timeoutMs: 3_000 },
  "scene-asset": { priority: 0, max: 4, whileRecording: "run" },
  "lap-replay": { priority: 0, max: 3, whileRecording: "run" },
  "replay-part": { priority: 0, max: 3, whileRecording: "run" },
  "replay-window": { priority: 0, max: 3, whileRecording: "run" },
  "line-spread": { priority: 0, max: 3, whileRecording: "run" },
  "ai-coaching": { priority: 1, max: 2, whileRecording: "run" },
  "lap-evidence": { priority: 1, max: 2, whileRecording: "run" },
  "replay-summary": { priority: 1, max: 2, whileRecording: "run" },
  "lap-range": { priority: 1, max: 3, whileRecording: "run" },
  "racing-line": { priority: 2, max: 1, whileRecording: "run" },
  "driver-profile": { priority: 2, max: 3, whileRecording: "reject" },
  "lap-slicing": { priority: 2, max: 1, whileRecording: "reject" },
};

export const BACKGROUND_PRIORITY = 2;
export const AGING_STEP_MS = 10_000;
export const IDLE_SHUTDOWN_MS = 120_000;
export const JOB_TIMEOUT_MS = 120_000;

export function workerPoolSize(override: string | undefined, onInvalidOverride: (override: string) => void, parallelism = availableParallelism()): number {
  if (override !== undefined) {
    if (/^[1-8]$/.test(override)) return Number(override);
    onInvalidOverride(override);
  }
  return Math.min(4, Math.max(1, parallelism - 2));
}

export interface WorkerPoolLimits {
  perType(type: WorkerJobType): number;
  /** Most workers all background types may use together. */
  readonly background: number;
  /** Most workers that may run jobs while a session is recorded. */
  readonly recording: number;
}

export function workerPoolLimits(size: number, jobTypes: Readonly<Record<WorkerJobType, WorkerJobTypeConfig>>): WorkerPoolLimits {
  return {
    perType: (type) => Math.min(size, jobTypes[type].max),
    background: Math.max(1, size - 1),
    recording: Math.ceil(size / 2),
  };
}
