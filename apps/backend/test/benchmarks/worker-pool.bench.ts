import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Cause, Data, Effect, Exit } from "effect";
import { medianSorted } from "@raceiq/experiments/statistics";
import type { ChildConfig, LatencyReport, MemoryReport, PathMeasurement } from "./worker-pool-child";
import type { SceneMeasurement } from "./worker-pool-scene";

const ROOT = resolve(import.meta.dir, "../../../..");
const CHILD = resolve(import.meta.dir, "worker-pool-child.ts");
const STALL_GATE_MS = 50;
const DEFAULT_RUNS = 5;
const CHILD_TIMEOUT_MS = 30 * 60_000;
const ERROR_LINES = 40;
const MIB = 1024 ** 2;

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

const runChild = (directory: string, config: ChildConfig) => Effect.acquireUseRelease(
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
      throw new Error(`The ${config.mode} measurement exited with code ${exitCode}\n${tail}`);
    },
    catch: failed,
  }).pipe(Effect.timeoutOrElse({
    duration: CHILD_TIMEOUT_MS,
    orElse: () => Effect.fail(new BenchmarkFailed({ message: `The ${config.mode} measurement timed out after ${CHILD_TIMEOUT_MS} ms` })),
  })),
  (child) => Effect.promise(async () => {
    child.kill();
    await child.exited;
  }),
);

const readReport = <T>(directory: string, name: string) => Effect.tryPromise({
  try: () => Bun.file(join(directory, name)).json() as Promise<T>,
  catch: failed,
});

const measure = ({ runs, smoke }: Options) => Effect.acquireUseRelease(
  Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "raceiq-worker-pool-bench-")), catch: failed }),
  (directory) => Effect.gen(function* () {
    const shared = { runs, idleMs: smoke ? 300 : 2_000, sceneAssetsPerKind: smoke ? 32 : 200, stallGateMs: STALL_GATE_MS };
    console.log("Preparing two sessions and measuring latency...");
    yield* runChild(directory, { ...shared, mode: "latency" });
    console.log("Measuring peak memory...");
    yield* runChild(directory, { ...shared, mode: "memory" });
    return {
      latency: yield* readReport<LatencyReport>(directory, "latency.json"),
      memory: yield* readReport<MemoryReport>(directory, "memory.json"),
    };
  }),
  // Windows releases the database and recording handles shortly after the child exits.
  (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    .catch((error: unknown) => console.warn(`Could not remove ${directory}: ${String(error)}`))),
);

const median = (values: readonly number[]) => medianSorted(values.toSorted((a, b) => a - b));
const ms = (value: number) => value.toFixed(value < 10 ? 2 : 0);

function summarizePath({ path, layout, state, lapsRead, samples }: PathMeasurement) {
  const stallMs = Math.max(...samples.map((sample) => sample.stallMs));
  return {
    path, layout, state, lapsRead,
    totalMs: median(samples.map((sample) => sample.totalMs)),
    decodeMs: median(samples.map((sample) => sample.decodeMs)),
    analysisMs: median(samples.map((sample) => sample.analysisMs)),
    cloneMs: median(samples.map((sample) => sample.cloneMs)),
    stallMs,
    gate: stallMs > STALL_GATE_MS ? "FAIL" : "PASS",
  };
}

function printTable(rows: readonly (readonly string[])[]): void {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd());
}

function describeScene(scene: SceneMeasurement): string {
  if (scene.status === "not-measured") return `not measured (${scene.reason})`;
  const failures = scene.failedAssets > 0 ? `, ${scene.failedAssets} failed` : "";
  return `${scene.gameId}: load ${ms(scene.venueMs)} ms, asset median ${ms(scene.medianMs)} ms, p95 ${ms(scene.p95Ms)} ms (${scene.assets} assets${failures})`;
}

function printReport(options: Options, { latency, memory }: { latency: LatencyReport; memory: MemoryReport }, paths: ReturnType<typeof summarizePath>[]): void {
  const { sessions, idle } = latency;
  console.log(`\nF1 25, ${sessions[0]!.lapIds.length} laps and ${sessions[0]!.frames} frames per session; ${options.runs} run(s)`);
  console.log(`Idle timer gap: median ${ms(idle.medianGapMs)} ms, longest ${ms(idle.longestGapMs)} ms. Times are medians in ms; stall is the longest over all runs, less the median idle gap.`);
  console.log("Decode is timed separately on the main thread; analysis is total less decode.\n");
  printTable([
    ["Path", "Recording", "Cache", "Laps", "Total", "Decode", "Analysis", "Clone", "Stall", `Gate ${STALL_GATE_MS} ms`],
    ...paths.map((row) => [row.path, row.layout, row.state, String(row.lapsRead), ms(row.totalMs), ms(row.decodeMs), ms(row.analysisMs), ms(row.cloneMs), ms(row.stallMs), row.gate]),
  ]);
  console.log();
  for (const { layout, samplesMs } of latency.alignedLapSet) console.log(`Aligned lap set (${layout}): ${ms(median(samplesMs))} ms`);
  console.log(`Driver profile (${latency.driverProfile.laps} laps): ${ms(median(latency.driverProfile.samplesMs))} ms`);
  console.log(`Scene assets: ${describeScene(latency.scene)}`);
  const memoryScope = memory.scene.status === "measured" ? "all paths and scene assets together" : "all paths together, without scene assets";
  console.log(`Peak memory, ${memoryScope}: ${ms(memory.peakBytes / MIB)} MiB (${ms(memory.baselineBytes / MIB)} MiB before)`);
}

const program = Effect.gen(function* () {
  const options = yield* Effect.try({ try: parseOptions, catch: failed });
  const reports = yield* measure(options);
  const paths = reports.latency.paths.map(summarizePath);
  printReport(options, reports, paths);
  if (options.json) {
    const machine = { platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? null, parallelism: availableParallelism(), bun: Bun.version };
    const content = JSON.stringify({ measuredAt: new Date().toISOString(), machine, runs: options.runs, smoke: options.smoke, stallGateMs: STALL_GATE_MS, paths, ...reports }, null, 2);
    yield* Effect.tryPromise({ try: () => Bun.write(options.json!, `${content}\n`), catch: failed });
  }
});

const exit = await Effect.runPromiseExit(program);
if (Exit.isFailure(exit)) {
  const error = Cause.squash(exit.cause);
  console.error(`Benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
