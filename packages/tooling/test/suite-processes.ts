import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface IntegrationTimings {
  /** Files whose replay needs several GB. */
  wholeRecordingReplays: string[];
  seconds: Record<string, number>;
}

export function readTimings(root: string): IntegrationTimings {
  return JSON.parse(readFileSync(resolve(root, "packages/tooling/test/integration-timings.json"), "utf8")) as IntegrationTimings;
}

const GIB = 2 ** 30;
const FILE_MEMORY = 1.25 * GIB;
const REPLAY_EXTRA_MEMORY = 3 * GIB;
const THREADS_PER_FILE = 4;
const SECONDS_PER_PROCESS = 30;

/** Longest first, so that no long file starts last. Files without a recorded time come before the others. */
export function longestFirst(files: string[], { seconds }: IntegrationTimings): string[] {
  return [...files].sort((a, b) => (seconds[b] ?? Infinity) - (seconds[a] ?? Infinity) || (a < b ? -1 : 1));
}

/** How many files a developer machine can run at once, without starting processes for packages that finish quickly anyway. */
export function processesFor(files: string[], timings: IntegrationTimings, machine: { threads: number; freeBytes: number }): number {
  const total = files.reduce((sum, file) => sum + (timings.seconds[file] ?? 0), 0);
  const replays = files.filter((file) => timings.wholeRecordingReplays.includes(file)).length;
  const useful = Math.round(total / SECONDS_PER_PROCESS);
  const byThreads = Math.floor(machine.threads / THREADS_PER_FILE);
  const byMemory = Math.floor((machine.freeBytes - GIB - Math.min(replays, 2) * REPLAY_EXTRA_MEMORY) / FILE_MEMORY);
  return Math.max(1, Math.min(files.length, useful, byThreads, byMemory));
}
