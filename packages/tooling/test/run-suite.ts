import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, relative, resolve } from "node:path";
import { createFixtureNeeds } from "@raceiq/test-support/data/fixture-needs";
import { pullRemoteFixtures } from "@raceiq/test-support/data/remote-fixtures";
import { checkTestShards } from "./check-shards";
import type { OwnerSelection, SelectionPlan } from "./import-graph";
import { discoverTestOwners, hasSuite, readSuiteFiles, SUITES, type Suite } from "./owners";
import { integrationLeg } from "./suite-legs";
const args = process.argv.slice(2);
const requested = args[0];
let packageName: string | undefined;
if (args.length === 3 && args[1] === "--package") packageName = args[2];
else if (args.length !== 1) usage();
if (!requested || ![...SUITES, "all"].includes(requested as Suite | "all")) usage();

function usage(): never {
  console.error("Usage: bun packages/tooling/test/run-suite.ts <unit|integration|recording|all> [--package <name>]");
  process.exit(2);
}

const root = resolve(import.meta.dir, "../../..");
const UNIT_GUARD = resolve(import.meta.dir, "unit-guard.ts");
const owners = discoverTestOwners(root);
const selectedOwners = packageName ? owners.filter((owner) => owner.name === packageName) : owners;
if (packageName && selectedOwners.length === 0) {
  console.error(`Unknown test owner: ${packageName}`);
  process.exit(2);
}
checkTestShards(root);

const runPairs: Array<{ owner: (typeof owners)[number]; suite: Suite }> = [];
const requestedSuites = requested === "all" ? SUITES : [requested as Suite];
const ownersWithSuites = new Set<string>();
for (const suite of requestedSuites) {
  for (const owner of selectedOwners) {
    if (!hasSuite(root, owner, suite)) {
      if (requested !== "all" && packageName) throw new Error(`${owner.name}: no ${suite} tests`);
      continue;
    }
    readSuiteFiles(root, owner, suite);
    ownersWithSuites.add(owner.name);
    runPairs.push({ owner, suite });
  }
}
if (requested === "all" && packageName) {
  for (const owner of selectedOwners) {
    if (!ownersWithSuites.has(owner.name)) throw new Error(`${owner.name}: owner has no test suites`);
  }
}
if (runPairs.length === 0) throw new Error("No test suites selected");

/**
 * Resolve a `raceiq.testPreloads` entry. Entries are either `./` paths inside the
 * owner package or specifiers of a package the owner declares as a dependency,
 * so every preload is part of the owner's dependency graph.
 */
function resolvePreload(owner: (typeof owners)[number], specifier: string): string {
  const ownerDir = resolve(root, owner.root);
  if (specifier.startsWith("./")) return resolve(ownerDir, specifier);
  const segments = specifier.split("/");
  const packageName = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0]!;
  if (!owner.declaredDependencies.includes(packageName)) {
    throw new Error(`${owner.name}: raceiq.testPreloads entry ${specifier} requires ${packageName} in dependencies or devDependencies`);
  }
  return Bun.resolveSync(specifier, ownerDir);
}

async function prefixLines(stream: ReadableStream<Uint8Array>, target: NodeJS.WriteStream, label: string): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop()!;
    if (lines.length > 0) target.write(lines.map((line) => `${label} ${line}\n`).join(""));
  }
  pending += decoder.decode();
  if (pending) target.write(`${label} ${pending}\n`);
}

function loadSelectionPlan(): SelectionPlan | undefined {
  const path = process.env.RACEIQ_TEST_SELECTION;
  if (!path) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as SelectionPlan;
  } catch {
    console.error(`RACEIQ_TEST_SELECTION unreadable (${path}); running full suites.`);
    return undefined;
  }
}

const selectionPlan = loadSelectionPlan();
const fixtureNeeds = createFixtureNeeds(root);

function selectionFor(owner: (typeof owners)[number], suite: Suite): OwnerSelection | undefined {
  if (!selectionPlan) return undefined;
  if (selectionPlan.disabled) return undefined;
  const selections = selectionPlan.owners[owner.name];
  if (!selections) return undefined;
  return selections[suite];
}

function selectionReason(selection: OwnerSelection | undefined): string {
  if (!selection) return "no selection for owner";
  if (selection.mode !== "all") return "no selection for owner";
  return selection.reason;
}

function fullSelectionReason(selection: OwnerSelection | undefined): string {
  if (!selectionPlan) return "no selection for owner";
  if (selectionPlan.disabled) return selectionPlan.disabled;
  return selectionReason(selection);
}

function filterSuiteFiles(files: string[], wantedFiles: string[]): string[] {
  const wanted = new Set(wantedFiles);
  return files.filter((file) => wanted.has(file));
}

function selectFiles(owner: (typeof owners)[number], suite: Suite, files: string[]): string[] {
  if (!selectionPlan) return files;
  const label = `[${owner.name}] ${suite}`;
  const selection = selectionFor(owner, suite);
  if (selection && selection.mode === "files") {
    const selected = filterSuiteFiles(files, selection.files);
    console.log(`${label}: selected ${selected.length}/${files.length} files (import closure)`);
    return selected;
  }
  console.log(`${label}: selected ${files.length}/${files.length} files (${fullSelectionReason(selection)})`);
  return files;
}

const legName = process.env.RACEIQ_TEST_LEG;
const leg = legName ? integrationLeg(root, legName) : undefined;

function filesInLeg(owner: (typeof owners)[number], files: string[]): string[] {
  const kept = files.filter((file) => leg!.files.has(file));
  const label = `[${owner.name}] integration leg ${legName}`;
  const untimed = files.filter((file) => leg!.untimed.has(file));
  if (untimed.length > 0) console.log(`${label}: no recorded time, counted as the median: ${untimed.join(", ")}`);
  console.log(kept.length > 0 ? `${label}: ${kept.length}/${files.length} files` : `${label}: no files to run`);
  return kept;
}

async function run(owner: (typeof owners)[number], suite: Suite): Promise<number> {
  const selected = selectFiles(owner, suite, readSuiteFiles(root, owner, suite));
  const inLeg = leg !== undefined && suite === "integration";
  const paths = inLeg ? filesInLeg(owner, selected) : selected;
  if (paths.length === 0) return 0;
  const { needed } = fixtureNeeds(paths);
  if (needed.size > 0) await pullRemoteFixtures([...needed], { root });
  const shardCount = suite === "integration" ? Math.min(owner.integrationShards, paths.length) : 1;
  // A leg runs one file per process, so that a killed process names its file.
  if (shardCount === 1 && !inLeg) return runFiles(owner, suite, paths);
  // A shared queue balances shards without knowing file durations; a few files take most of the time.
  const queue = [...paths];
  let status = 0;
  await Promise.all(Array.from({ length: shardCount }, async (_, shard) => {
    for (let path = queue.shift(); path; path = queue.shift()) {
      const label = shardCount > 1 ? `[shard ${shard + 1}/${shardCount}]` : undefined;
      const fileStatus = await runFiles(owner, suite, [path], label);
      if (status === 0) status = fileStatus;
    }
  }));
  return status;
}

function reportArgs(suite: Suite, name: string): string[] {
  const directory = process.env.RACEIQ_TEST_REPORT_DIR;
  if (!directory || suite === "recording") return [];
  mkdirSync(resolve(root, directory), { recursive: true });
  return ["--reporter=junit", `--reporter-outfile=${resolve(root, directory, `${name}.xml`)}`];
}

function reportFailure(status: number, signal: string | number | null | undefined, paths: string[]): void {
  if (status === 0 || paths.length > 1) return;
  console.error(`Test process failed (${signal ?? `exit ${status}`}) while running ${paths[0]}`);
}

async function runFiles(owner: (typeof owners)[number], suite: Suite, paths: string[], label?: string): Promise<number> {
  const unit = suite === "unit";
  const isolatedDir = await mkdtemp(resolve(tmpdir(), `raceiq-${owner.name.replace(/[^a-zA-Z0-9-]/g, "-")}-${suite}-`));
  try {
    const configPath = resolve(isolatedDir, "bunfig.toml");
    const tomlPath = isolatedDir.replaceAll("\\", "/");
    const ownPreloads = [...owner.preloads.all, ...(unit ? [] : owner.preloads.nonUnit)].map((specifier) => resolvePreload(owner, specifier));
    // The guard comes first, so the package's own preloads and fakes run on top of it.
    const preloads = unit ? [UNIT_GUARD, ...ownPreloads] : ownPreloads;
    const preloadToml = preloads.length
      ? `preload = [${preloads.map((path) => `"${path.replaceAll("\\", "/")}"`).join(", ")}]\n`
      : "";
    writeFileSync(configPath, `[test]\nroot = "${tomlPath}"\n${preloadToml}timeout = 40000\n${unit ? "" : "maxConcurrency = 1\n"}`);
    const workers = process.env.BUN_TEST_WORKERS ?? "4";
    if (unit && (!/^\d+$/.test(workers) || Number(workers) < 1)) throw new Error("BUN_TEST_WORKERS must be a positive integer");
    // Windows limits a command line to 32767 characters, so files are named from the repository root.
    const files = paths.map((path) => `./${path}`);
    const bunArgs = unit
      ? ["test", `--config=${configPath}`, "--timeout=20000", `--parallel=${workers}`, ...reportArgs(suite, basename(isolatedDir)), ...files]
      : ["test", `--config=${configPath}`, "--timeout=20000", "--max-concurrency=1", ...reportArgs(suite, basename(isolatedDir)), ...files];
    const env: Record<string, string | undefined> = {
      ...process.env,
      DATA_DIR: isolatedDir,
      RACEIQ_TEST_DATA_DIR: isolatedDir,
    };
    // Without this file the first settings read writes one, which the unit guard forbids.
    if (unit) writeFileSync(resolve(isolatedDir, "settings.json"), "{}\n");
    if (unit) Object.assign(env, { RACEIQ_UNIT_TESTS: "1", RACEIQ_DISABLE_DATABASE: "1" });
    else delete env.RACEIQ_UNIT_TESTS;
    const output = label ? "pipe" : "inherit";
    const proc = Bun.spawn([process.execPath, ...bunArgs], { cwd: root, env, stdout: output, stderr: output });
    if (label) {
      await Promise.all([
        prefixLines(proc.stdout as ReadableStream<Uint8Array>, process.stdout, label),
        prefixLines(proc.stderr as ReadableStream<Uint8Array>, process.stderr, label),
      ]);
    }
    const status = await proc.exited;
    reportFailure(status, proc.signalCode, paths);
    return status;
  } finally {
    await rm(isolatedDir, { recursive: true, force: true });
  }
}

for (const { owner, suite } of runPairs) {
  const status = await run(owner, suite);
  if (status !== 0) process.exit(status);
}
