#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pairedReports, pipelineRounds, rounds, type Round } from "./bench-rounds";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const root = resolve(dirname(import.meta.path), "../../..");
const currentDir = resolve(option("--current") ?? root);
const baseDir = resolve(option("--base") ?? join(root, "../RaceIQ-base"));
const reportsDir = resolve(option("--reports") ?? join(root, "reports"));
const bun = process.execPath;
// Keep CI within runner memory/time limits while retaining paired comparisons.
// Each child reloads a large replay fixture, so excessive retained-heap samples
// multiply setup cost without improving the median enough to justify it.
const common = [
  "--processes=2",
  "--retained-processes=5",
  "--retained-warmups=1",
  "--warmup-ms=1000",
  "--measurement-ms=2000",
  "--min-samples=10",
  "--max-samples=100",
];
// The FM recording opens with menus: 5,000 frames give no accepted packet, 6,000 do.
const pipelineOptions = ["--frames=6000", "--trials=3", "--memory=on"];
// Four rounds at this limit plus the replay rounds stay under the 30 minute job timeout.
const PIPELINE_ROUND_TIMEOUT_MS = 270_000;
const harnessFiles = [
  "apps/backend/test/benchmarks/benchmark-metrics.ts",
  "apps/backend/test/benchmarks/pipeline-stages.bench.ts",
  "apps/backend/test/benchmarks/pipeline-stages-memory.ts",
  "apps/backend/test/benchmarks/pipeline-stages-memory-sampler.ts",
  "apps/backend/test/benchmarks/pipeline-stages-metrics.ts",
  "apps/backend/scripts/quality/process-bench.ts",
  "apps/backend/test/benchmarks/process-bench-contracts.ts",
  "apps/backend/test/benchmarks/process-bench-runtime.ts",
  "apps/backend/test/benchmarks/process-bench-child.ts",
  "apps/backend/test/benchmarks/replay-process-bench.ts",
  "apps/backend/test/benchmarks/mitata-harness.ts",
] as const;
const checkoutDir = (round: Round): string => round.checkout === "base" ? baseDir : currentDir;
const replayReport = (round: Round): string => join(reportsDir, `${round.revision}.json`);
const pipelineReport = (round: Round): string => join(reportsDir, `pipeline-${round.revision}.json`);

function requireDirectory(path: string, label: string): void {
  if (!existsSync(path)) throw new Error(`${label} directory does not exist: ${path}`);
}
function requireOptionValue(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is required`);
  return value;
}
const legacyBase = !existsSync(join(baseDir, "apps/backend/src/games/init.ts"));
const framingImport = existsSync(join(baseDir, "packages/capture-formats/src/session/framing.ts"))
  ? "@raceiq/capture-formats/session/framing"
  : legacyBase
    ? "../../server/session-capture/framing"
    : "@raceiq/backend-core/session-capture/framing";
// Harness modules that moved into their own packages after the base revision: import them from
// where the base still keeps them. Legacy bases then rewrite those to relative server paths below.
const packageFallbacks = [
  { specifier: "@raceiq/runtime-config/paths", packageDir: "packages/runtime-config", fallback: "@raceiq/backend-core/runtime/config/paths" },
  { specifier: "@raceiq/game-sdk/games/registry", packageDir: "packages/game-sdk", fallback: "@raceiq/game-sdk/games/registry" },
].filter(({ packageDir }) => !existsSync(join(baseDir, packageDir)));
const legacyImportRewrites: Record<string, string> = {
  "@raceiq/backend-core/runtime/config/paths": "../../server/runtime/config/paths",
  "@raceiq/backend-core/db/telemetry-replay-storage": "../../server/db/telemetry-replay-storage",
  "@raceiq/backend-core/telemetry/replay": "../../server/telemetry/replay",
  "@raceiq/game-sdk/games/registry": "../../server/games/registry",
  "@raceiq/game-sdk/telemetry/pipeline-ports": "../../server/telemetry/pipeline-ports",
  "@raceiq/shared/telemetry/types": "../../shared/telemetry/types",
  "@raceiq/game-catalogs/games/init": "../../shared/games/init",
  "@raceiq/shared/games/ids": "../../shared/games/ids",
  "../../src/games/init": "../../server/games/init",
};
function harnessTarget(relativePath: typeof harnessFiles[number]): string {
  if (!legacyBase) return join(baseDir, relativePath);
  if (relativePath === "apps/backend/scripts/quality/process-bench.ts") return join(baseDir, "scripts/quality/process-bench.ts");
  return join(baseDir, relativePath.replace("apps/backend/", ""));
}
async function syncHarness(): Promise<void> {
  for (const relativePath of harnessFiles) {
    const source = join(currentDir, relativePath);
    const target = harnessTarget(relativePath);
    if (!existsSync(source)) throw new Error(`Current checkout missing ${relativePath}`);
    mkdirSync(dirname(target), { recursive: true });
    let contents = await Bun.file(source).text();
    for (const { specifier, fallback } of packageFallbacks) contents = contents.replaceAll(`"${specifier}"`, `"${fallback}"`);
    // Bases before the packages/test-fixtures move keep recordings under test/artifacts.
    if (!existsSync(join(baseDir, "packages/test-fixtures/artifacts"))) contents = contents.replaceAll('"packages/test-fixtures/artifacts/', '"test/artifacts/');
    if (legacyBase) {
      for (const [specifier, replacement] of Object.entries(legacyImportRewrites)) {
        contents = contents.replaceAll(`"${specifier}"`, `"${replacement}"`);
      }
    }
    contents = contents.replaceAll(
      '"@raceiq/capture-formats/session/framing"',
      `"${framingImport}"`,
    );
    await Bun.write(target, contents);
  }
}
async function run(command: string[], cwd: string): Promise<void> {
  const child = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
  const exitCode = await child.exited;
  if (exitCode !== 0) throw new Error(`Command failed (${exitCode}): ${command.join(" ")}`);
}
/** Stops a round together with its memory profiler, which would otherwise keep running into the next round. */
function killProcessTree(pid: number): void {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else process.kill(-pid, "SIGKILL");
}
/** A failed or timed-out round leaves its metrics out of the report, and the comparator names them. */
async function runPipelineRound(round: Round): Promise<void> {
  const reportPath = pipelineReport(round);
  rmSync(reportPath, { force: true });
  const checkout = checkoutDir(round);
  const script = legacyBase && round.checkout === "base" ? "test/benchmarks/pipeline-stages.bench.ts" : "apps/backend/test/benchmarks/pipeline-stages.bench.ts";
  const child = spawn(bun, ["run", script, ...pipelineOptions, `--output=${reportPath}`], {
    cwd: checkout,
    stdio: "inherit",
    // Makes the round its own process group, so killProcessTree can signal all of it.
    detached: process.platform !== "win32",
  });
  const deadline = setTimeout(() => { if (child.pid) killProcessTree(child.pid); }, PIPELINE_ROUND_TIMEOUT_MS);
  const [exitCode] = await once(child, "close").finally(() => clearTimeout(deadline));
  if (exitCode !== 0) console.warn(`Pipeline round ${round.revision} exited with ${exitCode}`);
}

requireOptionValue("--base", option("--base"));
requireOptionValue("--current", option("--current"));
requireDirectory(baseDir, "Base checkout");
requireDirectory(currentDir, "Current checkout");
mkdirSync(reportsDir, { recursive: true });
await syncHarness();

for (const round of rounds) {
  const checkout = checkoutDir(round);
  const benchmarkScript = existsSync(join(checkout, "apps/backend/src/games/init.ts"))
    ? "apps/backend/scripts/quality/process-bench.ts"
    : "scripts/quality/process-bench.ts";
  await run([
    bun,
    "run",
    benchmarkScript,
    "--suite=replay",
    `--revision=${round.revision}`,
    ...common,
    `--case-order=${round.caseOrder}`,
    `--output=${replayReport(round)}`,
  ], checkout);
}
for (const round of pipelineRounds) await runPipelineRound(round);

const comparisonPath = join(reportsDir, "comparison.md");
const comparator = join(currentDir, "apps/backend/scripts/quality/bench-compare.ts");
const comparisonArgs = [
  bun,
  "run",
  comparator,
  ...pairedReports(rounds, replayReport),
  ...pairedReports(pipelineRounds, pipelineReport),
  "--expect-suites=replay,pipeline",
  "--median-threshold=10",
  "--retained-heap-threshold=10",
  "--max-cpu-error=10",
  "--max-retained-heap-error=5",
  "--bootstrap-samples=10000",
];
const comparatorChild = Bun.spawn(comparisonArgs, { cwd: currentDir, stdout: "pipe", stderr: "inherit" });
const [comparatorExit, output] = await Promise.all([
  comparatorChild.exited,
  new Response(comparatorChild.stdout).text(),
]);
if (comparatorExit !== 0) throw new Error(`Comparator failed (${comparatorExit})`);
await Bun.write(comparisonPath, output);
if (process.env.GITHUB_STEP_SUMMARY) await Bun.write(process.env.GITHUB_STEP_SUMMARY, output);
if (output.trim()) process.stdout.write(output);
if (!output.includes("| Result |")) throw new Error("Comparator emitted no benchmark table");
console.log(`Benchmark reports written to ${reportsDir}`);
