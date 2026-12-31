import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { type BenchOptions, failed, median, ms, parseOptions, printTable, removeBenchDirectory, runBenchmark, runChild, writeJsonReport } from "./child-process-bench";
import type { LapRangeConfig, LapRangeMeasurement, LapRangeReport } from "./lap-range-child";

const CHILD = resolve(import.meta.dir, "lap-range-child.ts");
const LAPS = 100;
const SMOKE_LAPS = 6;

const measure = ({ runs, smoke }: BenchOptions) => Effect.acquireUseRelease(
  Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "raceiq-lap-range-bench-")), catch: failed }),
  (directory) => Effect.gen(function* () {
    console.log("Recording three F1 laps and measuring...");
    const config: LapRangeConfig = { runs, laps: smoke ? SMOKE_LAPS : LAPS };
    yield* runChild(CHILD, directory, config, "The measurement");
    return yield* Effect.tryPromise({ try: () => Bun.file(join(directory, "report.json")).json() as Promise<LapRangeReport>, catch: failed });
  }),
  removeBenchDirectory,
);

function printReport({ runs, smoke }: BenchOptions, { recordedLaps, packetsPerLap, measurements }: LapRangeReport): void {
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
  if (options.json) yield* writeJsonReport(options.json, options, report);
});

await runBenchmark(program);
