import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { resolve } from "node:path";
import { assertEveryTestHasSuite } from "./check-shards";
import { buildImportGraph, planTestSelection } from "./import-graph";
import { discoverTestOwners } from "./owners";
import { integrationFilesDigest } from "./suite-legs";
import { unitTimeReport } from "./unit-times";

const root = resolve(import.meta.dir, "../../..");
let args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.length === 0) {
  console.error("Usage: bun packages/tooling/test/run-turbo.ts <task...> [Turbo run options]");
  process.exit(2);
}

const env: Record<string, string | undefined> = {
  ...process.env,
  RACEIQ_TEST_PLATFORM: process.platform,
  RACEIQ_TEST_ARCH: process.arch,
  RACEIQ_TEST_BUN_VERSION: Bun.version,
};
if (env.RACEIQ_TEST_LEG) env.RACEIQ_TEST_LEG_FILES_DIGEST = integrationFilesDigest(root);

// Recording owners isolate DATA_DIR/temp dirs and bind OS-assigned ports; the only fixed
// ports (apps/backend udp-recording) stay inside one owner, which runs its files serially.
// Each owner spawns backend processes, so bound parallelism by CPU count and CI memory.
if (args[0] === "test:recording" && !args.some((arg) => arg === "--concurrency" || arg.startsWith("--concurrency="))) {
  const configured = process.env.RACEIQ_E2E_RECORDINGS_CONCURRENCY;
  if (configured !== undefined && !/^[1-9]\d*$/.test(configured)) {
    console.error("RACEIQ_E2E_RECORDINGS_CONCURRENCY must be a positive integer");
    process.exit(2);
  }
  const fallback = process.env.CI ? 2 : Math.min(4, Math.max(1, Math.floor(availableParallelism() / 4)));
  args.push(`--concurrency=${configured ?? fallback}`);
}
let affectedRange: { base: string; head: string; headExplicit: boolean } | undefined;
if (args.includes("--affected")) {
  const refs = [env.TURBO_SCM_BASE, env.TURBO_SCM_HEAD];
  const explicit = refs.some((ref) => ref !== undefined);
  const resolved = [refs[0] ?? "main", refs[1] ?? "HEAD"].map((ref) => {
    if (ref === "") return undefined;
    const result = Bun.spawnSync(
      ["git", "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
      { cwd: root, stdout: "pipe", stderr: "ignore" },
    );
    return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
  });
  const [base, head] = resolved;
  const shallow = Bun.spawnSync(
    ["git", "rev-parse", "--is-shallow-repository"],
    { cwd: root, stdout: "pipe", stderr: "ignore" },
  );
  const commonHistory = base && head && Bun.spawnSync(
    ["git", "merge-base", base, head],
    { cwd: root, stdout: "ignore", stderr: "ignore" },
  ).exitCode === 0;
  if (shallow.exitCode !== 0 || shallow.stdout.toString().trim() !== "false" || !commonHistory) {
    console.error("Affected SCM range unavailable; running full task selection.");
    args = args.filter((arg) => arg !== "--affected");
    delete env.TURBO_SCM_BASE;
    delete env.TURBO_SCM_HEAD;
  } else {
    const sameCommit = explicit && base === head;
    if (sameCommit) delete env.TURBO_SCM_HEAD;
    affectedRange = { base: base!, head: head!, headExplicit: refs[1] !== undefined && !sameCommit };
  }
}

function gitLines(...gitArgs: string[]): string[] | undefined {
  const result = Bun.spawnSync(["git", ...gitArgs], { cwd: root, stdout: "pipe", stderr: "ignore" });
  if (result.exitCode !== 0) return undefined;
  return result.stdout.toString().split(/\r?\n/).filter(Boolean);
}

function uncommittedSources(): Array<string[] | undefined> {
  return [
    gitLines("diff", "--name-only", "--no-renames", "HEAD"),
    gitLines("ls-files", "--others", "--exclude-standard"),
  ];
}

function normalizeChangedSources(sources: Array<string[] | undefined>): string[] | undefined {
  if (sources.some((source) => source === undefined)) return undefined;
  return [...new Set(sources.flatMap((source) => source!).map((file) => file.replaceAll("\\", "/")))];
}

function changedFilesForRange(range: { base: string; head: string; headExplicit: boolean }): string[] | undefined {
  const mergeBase = gitLines("merge-base", range.base, range.head)?.[0];
  if (!mergeBase) return undefined;
  const sources = [gitLines("diff", "--name-only", "--no-renames", mergeBase, range.head)];
  if (!range.headExplicit) sources.push(...uncommittedSources());
  return normalizeChangedSources(sources);
}

const firstOption = args.findIndex((arg) => arg.startsWith("-"));
const tasks = args.slice(0, firstOption < 0 ? args.length : firstOption);
const SUITE_TASKS = ["test", "test:unit", "test:integration", "test:recording"];
const runsSuites = tasks.length > 0 && tasks.every((task) => SUITE_TASKS.includes(task));
const dryRun = args.some((arg) => arg === "--dry" || arg.startsWith("--dry="));
// CI saves results for later runs, and a saved pass must stand for every file in the package.
const selectsFiles = runsSuites && affectedRange !== undefined && !process.env.CI;
if (process.env.CI) {
  delete env.RACEIQ_TEST_SELECTION;
  delete env.RACEIQ_TEST_SELECTION_DIGEST;
}
let changedFiles: string[] | undefined;
if (runsSuites && affectedRange) {
  changedFiles = changedFilesForRange(affectedRange);
  if (changedFiles?.length === 0 && !dryRun) {
    console.error("No changed files in affected range; running zero test files.");
    process.exit(0);
  }
}
if (tasks.length > 0 && tasks.every((task) => task === "test" || task.startsWith("test:")) &&
    !args.some((arg) => arg === "--filter" || arg.startsWith("--filter="))) {
  for (const owner of discoverTestOwners(root, { includeDisabled: true })) {
    if (owner.disabled) args.push(`--filter=!${owner.name}`);
  }
}

interface TurboRunSummary {
  tasks: Array<{ task: string; command: string; hash: string; cache?: { status?: string; timeSaved?: number } }>;
}

function readLatestRunSummary(): TurboRunSummary {
  const runs = resolve(root, ".turbo/runs");
  const files = existsSync(runs)
    ? readdirSync(runs)
      .filter((file) => file.endsWith(".json"))
      .map((file) => resolve(runs, file))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    : [];
  if (files[0] === undefined) throw new Error("Turbo wrote no run summary");
  return JSON.parse(readFileSync(files[0], "utf8")) as TurboRunSummary;
}

function reportReuse(summary: TurboRunSummary, path: string): void {
  const suites = summary.tasks.filter(({ task, command }) => SUITE_TASKS.includes(task) && command !== "<NONEXISTENT>");
  const cached = suites.filter(({ cache }) => cache?.status === "HIT");
  const minutes = cached.reduce((total, { cache }) => total + (cache?.timeSaved ?? 0), 0) / 60_000;
  appendFileSync(path, `**${tasks.join(", ")}**: ${cached.length} cached, ${suites.length - cached.length} executed, ${minutes.toFixed(1)} minutes of test time saved.\n\n`);
}

/** Without this, every saved cache would also carry all entries of the runs before it. */
function dropUnusedCacheEntries(summary: TurboRunSummary): void {
  const cache = resolve(root, ".turbo/cache");
  if (!existsSync(cache)) return;
  const used = new Set(summary.tasks.map(({ hash }) => hash));
  for (const file of readdirSync(cache)) {
    if (!used.has(file.split(/[-.]/)[0]!)) rmSync(resolve(cache, file), { recursive: true, force: true });
  }
}

function finishCiRun(path: string, passed: boolean): void {
  try {
    const summary = readLatestRunSummary();
    reportReuse(summary, path);
    const reports = process.env.RACEIQ_TEST_REPORT_DIR;
    if (reports && tasks.includes("test:unit")) appendFileSync(path, unitTimeReport(resolve(root, reports)));
    // After a failure Turbo stops early, so the unused entries may belong to packages it never reached.
    if (passed) dropUnusedCacheEntries(summary);
  } catch (error) {
    console.error(`Test reuse summary unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const stepSummary = runsSuites && !dryRun ? process.env.GITHUB_STEP_SUMMARY : undefined;
let selectionDir: string | undefined;
try {
  if (runsSuites) assertEveryTestHasSuite(root);
  if (selectsFiles) {
    selectionDir = mkdtempSync(resolve(tmpdir(), "raceiq-test-selection-"));
    try {
      const changed = changedFiles;
      const range = affectedRange!;
      if (changed) {
        const mergeBase = gitLines("merge-base", range.base, range.head)?.[0];
        const show = (ref: string, path: string): string | undefined => {
          const shown = Bun.spawnSync(["git", "show", `${ref}:${path}`], { cwd: root, stdout: "pipe", stderr: "ignore" });
          return shown.exitCode === 0 ? shown.stdout.toString() : undefined;
        };
        const serialized = JSON.stringify(planTestSelection(
          root,
          changed,
          buildImportGraph(root),
          (path) => (mergeBase ? show(mergeBase, path) : undefined),
          (path) => {
            if (range.headExplicit) return show(range.head, path);
            try {
              return readFileSync(resolve(root, path), "utf8");
            } catch {
              return undefined;
            }
          },
        ));
        const selectionPath = resolve(selectionDir, "test-selection.json");
        writeFileSync(selectionPath, serialized);
        env.RACEIQ_TEST_SELECTION = selectionPath;
        env.RACEIQ_TEST_SELECTION_DIGEST = new Bun.CryptoHasher("sha256").update(serialized).digest("hex");
      }
    } catch (error) {
      console.error(`File-level test selection unavailable; running full owners. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Turbo hashes the fixture pin, not files taken from a local raceiq-fixtures checkout.
  if (process.env.RACEIQ_FIXTURES_DIR) {
    args = args.filter((arg) => arg !== "--force" && arg !== "--no-cache");
    args.push("--force", "--no-cache");
  }
  if (stepSummary && !args.includes("--summarize")) args.push("--summarize");
  const proc = Bun.spawn(
    [process.execPath, resolve(root, "node_modules/turbo/bin/turbo"), "run", ...args],
    { cwd: root, env, stdout: "inherit", stderr: "inherit" },
  );
  process.exitCode = await proc.exited;
  if (stepSummary) finishCiRun(stepSummary, process.exitCode === 0);
} finally {
  if (selectionDir) rmSync(selectionDir, { recursive: true, force: true });
}
