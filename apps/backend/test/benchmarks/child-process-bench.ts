import { rm } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Cause, Data, Effect, Exit } from "effect";
import { medianSorted } from "@raceiq/experiments/statistics";

const ROOT = resolve(import.meta.dir, "../../../..");
const DEFAULT_RUNS = 5;
const CHILD_TIMEOUT_MS = 30 * 60_000;
const ERROR_LINES = 40;

class BenchmarkFailed extends Data.TaggedError("BenchmarkFailed")<{ readonly message: string; readonly cause?: unknown }> {}

export interface BenchOptions {
  runs: number;
  smoke: boolean;
  json?: string;
}

export function parseOptions(): BenchOptions {
  const { values } = parseArgs({
    options: { runs: { type: "string" }, smoke: { type: "boolean", default: false }, json: { type: "string" } },
  });
  const runs = values.smoke ? 1 : Number(values.runs ?? DEFAULT_RUNS);
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
  return { runs, smoke: values.smoke, json: values.json };
}

export const failed = (cause: unknown) => new BenchmarkFailed({ message: cause instanceof Error ? cause.message : String(cause), cause });

export const runChild = (childScript: string, directory: string, config: object, label: string) => Effect.acquireUseRelease(
  Effect.try({
    try: () => Bun.spawn([process.execPath, childScript, directory, JSON.stringify(config)], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: join(directory, "data"), DB_IN_MEMORY: undefined, RACEIQ_DISABLE_DATABASE: undefined, RACEIQ_TEST_MODE: undefined },
      stdout: "pipe",
      stderr: "pipe",
    }),
    catch: failed,
  }),
  (child) => Effect.tryPromise({
    try: async () => {
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (exitCode === 0) return;
      const tail = (stderr.trim() || stdout.trim()).split("\n").slice(-ERROR_LINES).join("\n");
      throw new Error(`${label} exited with code ${exitCode}\n${tail}`);
    },
    catch: failed,
  }).pipe(Effect.timeoutOrElse({
    duration: CHILD_TIMEOUT_MS,
    orElse: () => Effect.fail(new BenchmarkFailed({ message: `${label} timed out after ${CHILD_TIMEOUT_MS} ms` })),
  })),
  (child) => Effect.promise(async () => {
    child.kill();
    await child.exited;
  }),
);

// Windows releases the database and recording handles shortly after the child exits.
export const removeBenchDirectory = (directory: string) => Effect.promise(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  .catch((error: unknown) => console.warn(`Could not remove ${directory}: ${String(error)}`)));

export const median = (values: readonly number[]) => medianSorted(values.toSorted((a, b) => a - b));
export const ms = (value: number) => value.toFixed(value < 10 ? 2 : 0);

export function printTable(rows: readonly (readonly string[])[]): void {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd());
}

export function writeJsonReport(path: string, options: BenchOptions, body: object) {
  const machine = { platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? null, parallelism: availableParallelism(), bun: Bun.version };
  const content = JSON.stringify({ measuredAt: new Date().toISOString(), machine, runs: options.runs, smoke: options.smoke, ...body }, null, 2);
  return Effect.tryPromise({ try: () => Bun.write(path, `${content}\n`), catch: failed });
}

export async function runBenchmark(program: Effect.Effect<void, BenchmarkFailed>): Promise<void> {
  const exit = await Effect.runPromiseExit(program);
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause);
    console.error(`Benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
