import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Cause, Data, Effect, Exit } from "effect";
import { medianSorted } from "@raceiq/experiments/statistics";
import type { LapRangeConfig, LapRangeMeasurement, LapRangeReport } from "./lap-range-child";

const ROOT = resolve(import.meta.dir, "../../../..");
const CHILD = resolve(import.meta.dir, "lap-range-child.ts");
const LAPS = 100;
const SMOKE_LAPS = 6;
const DEFAULT_RUNS = 5;
const CHILD_TIMEOUT_MS = 30 * 60_000;
const ERROR_LINES = 40;

class BenchmarkFailed extends Data.TaggedError("BenchmarkFailed")<{ readonly message: string; readonly cause?: unknown }> {}

interface Options {
  runs: number;
  smoke: boolean;
  json?: string;
}

function parseOptions(): Options {
  const { values } = parseArgs({
    options: { runs: { type: "string" }, smoke: { type: "boolean", default: false }, json: { type: "string" } },
  });
  const runs = values.smoke ? 1 : Number(values.runs ?? DEFAULT_RUNS);
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
  return { runs, smoke: values.smoke, json: values.json };
}

const failed = (cause: unknown) => new BenchmarkFailed({ message: cause instanceof Error ? cause.message : String(cause), cause });

const runChild = (directory: string, config: LapRangeConfig) => Effect.acquireUseRelease(
  Effect.try({
    try: () => Bun.spawn([process.execPath, CHILD, directory, JSON.stringify(config)], {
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
      throw new Error(`The measurement exited with code ${exitCode}\n${tail}`);
    },
    catch: failed,
  }).pipe(Effect.timeoutOrElse({
    duration: CHILD_TIMEOUT_MS,
    orElse: () => Effect.fail(new BenchmarkFailed({ message: `The measurement timed out after ${CHILD_TIMEOUT_MS} ms` })),
  })),
  (child) => Effect.promise(async () => {
    child.kill();
    await child.exited;
  }),
);

const measure = ({ runs, smoke }: Options) => Effect.acquireUseRelease(
  Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "raceiq-lap-range-bench-")), catch: failed }),
  (directory) => Effect.gen(function* () {
    console.log("Recording three F1 laps and measuring...");
    yield* runChild(directory, { runs, laps: smoke ? SMOKE_LAPS : LAPS });
    return yield* Effect.tryPromise({ try: () => Bun.file(join(directory, "report.json")).json() as Promise<LapRangeReport>, catch: failed });
  }),
  // Windows releases the database and recording handles shortly after the child exits.
  (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    .catch((error: unknown) => console.warn(`Could not remove ${directory}: ${String(error)}`))),
);

const median = (values: readonly number[]) => medianSorted(values.toSorted((a, b) => a - b));
const ms = (value: number) => value.toFixed(value < 10 ? 2 : 0);

function printTable(rows: readonly (readonly string[])[]): void {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd());
}

function printReport({ runs, smoke }: Options, { recordedLaps, packetsPerLap, measurements }: LapRangeReport): void {
  console.log(`\nF1 25, ${smoke ? SMOKE_LAPS : LAPS} laps made from ${recordedLaps} recorded ones (${packetsPerLap.join(", ")} packets); ${runs} run(s)`);
  console.log("Medians in ms. No measured lap is in an app cache; the recording is in the operating system's file cache.\n");
  const medianOf = (row: LapRangeMeasurement) => median(row.samplesMs);
  printTable([
    ["Path", "Workers", "Reading", "Total", "Slowest", "Speed-up"],
    ...measurements.map((row) => {
      const before = measurements.find(({ path, workers, reading }) => path === row.path && workers === row.workers && reading === "whole laps")!;
      return [row.path, String(row.workers), row.reading, ms(medianOf(row)), ms(Math.max(...row.samplesMs)), row === before ? "" : `${(medianOf(before) / medianOf(row)).toFixed(1)}x`];
    }),
  ]);
}

const program = Effect.gen(function* () {
  const options = yield* Effect.try({ try: parseOptions, catch: failed });
  const report = yield* measure(options);
  printReport(options, report);
  if (options.json) {
    const machine = { platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? null, parallelism: availableParallelism(), bun: Bun.version };
    const content = JSON.stringify({ measuredAt: new Date().toISOString(), machine, runs: options.runs, smoke: options.smoke, ...report }, null, 2);
    yield* Effect.tryPromise({ try: () => Bun.write(options.json!, `${content}\n`), catch: failed });
  }
});

const exit = await Effect.runPromiseExit(program);
if (Exit.isFailure(exit)) {
  const error = Cause.squash(exit.cause);
  console.error(`Benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
