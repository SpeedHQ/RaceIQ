import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { type BenchOptions, failed, median, ms, parseOptions, printTable, removeBenchDirectory, runBenchmark, runChild, writeJsonReport } from "./child-process-bench";
import type { ChildConfig, LatencyReport, MemoryReport, PathMeasurement } from "./worker-pool-child";
import type { SceneMeasurement } from "./worker-pool-scene";

const CHILD = resolve(import.meta.dir, "worker-pool-child.ts");
const STALL_GATE_MS = 50;
const MIB = 1024 ** 2;

const readReport = <T>(directory: string, name: string) => Effect.tryPromise({
  try: () => Bun.file(join(directory, name)).json() as Promise<T>,
  catch: failed,
});

const measure = ({ runs, smoke }: BenchOptions) => Effect.acquireUseRelease(
  Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "raceiq-worker-pool-bench-")), catch: failed }),
  (directory) => Effect.gen(function* () {
    const shared = { runs, idleMs: smoke ? 300 : 2_000, sceneAssetsPerKind: smoke ? 32 : 200, stallGateMs: STALL_GATE_MS };
    console.log("Preparing two sessions and measuring latency...");
    const latencyConfig: ChildConfig = { ...shared, mode: "latency" };
    yield* runChild(CHILD, directory, latencyConfig, "The latency measurement");
    console.log("Measuring peak memory...");
    const memoryConfig: ChildConfig = { ...shared, mode: "memory" };
    yield* runChild(CHILD, directory, memoryConfig, "The memory measurement");
    return {
      latency: yield* readReport<LatencyReport>(directory, "latency.json"),
      memory: yield* readReport<MemoryReport>(directory, "memory.json"),
    };
  }),
  removeBenchDirectory,
);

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

function describeScene(scene: SceneMeasurement): string {
  if (scene.status === "not-measured") return `not measured (${scene.reason})`;
  const failures = scene.failedAssets > 0 ? `, ${scene.failedAssets} failed` : "";
  return `${scene.gameId}: load ${ms(scene.venueMs)} ms, asset median ${ms(scene.medianMs)} ms, p95 ${ms(scene.p95Ms)} ms (${scene.assets} assets${failures})`;
}

function printReport(options: BenchOptions, { latency, memory }: { latency: LatencyReport; memory: MemoryReport }, paths: ReturnType<typeof summarizePath>[]): void {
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
  if (options.json) yield* writeJsonReport(options.json, options, { stallGateMs: STALL_GATE_MS, paths, ...reports });
});

await runBenchmark(program);
