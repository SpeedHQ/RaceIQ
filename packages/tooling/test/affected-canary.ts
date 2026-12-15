/**
 * Fault-injection check for file-level test selection (AC-A4.2).
 *
 * For recent commits, computes the tests file-level selection skips but owner-level
 * selection would run. Then corrupts the commit's changed files in the CURRENT tree
 * and runs only the skipped tests. A skipped test that breaks under corruption
 * loads a changed file the selection missed.
 */
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildImportGraph, planTestSelection, type SelectionPlan } from "./import-graph";
import { discoverTestOwners, readSuiteFiles, SUITES, type Suite } from "./owners";

const USAGE = `usage: bun packages/tooling/test/affected-canary.ts [--commits <n>=20] [--ref <rev>=main] [--suite <${SUITES.join("|")}>] [--sample <k>] [--json]\nDefault suites: unit, integration, tooling.`;

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

let commits = 20;
let ref = "main";
let sample: number | undefined;
let json = false;
let suites: Suite[] = ["unit", "integration", "tooling"];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  const value = (): string => argv[++i] ?? fail(`missing value for ${arg}`);
  const positive = (): number => {
    const n = Number(value());
    if (!Number.isInteger(n) || n < 1) fail(`${arg} must be a positive integer`);
    return n;
  };
  if (arg === "--commits") commits = positive();
  else if (arg === "--sample") sample = positive();
  else if (arg === "--ref") ref = value();
  else if (arg === "--suite") {
    const s = value();
    if (!(SUITES as readonly string[]).includes(s)) fail(`invalid suite: ${s}`);
    suites = [s as Suite];
  } else if (arg === "--json") json = true;
  else fail(`unknown argument: ${arg}`);
}

const root = resolve(import.meta.dir, "../../..");
const log = (message: string): void => {
  if (!json) console.error(message);
};

function git(args: string[]): string | undefined {
  const proc = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore" });
  return proc.exitCode === 0 ? proc.stdout.toString() : undefined;
}

const lines = (text: string): string[] => text.split(/\r?\n/).filter(Boolean);
const posix = (path: string): string => path.replaceAll("\\", "/");

function turboOwners(suite: Suite, parent: string, hash: string): string[] {
  const proc = Bun.spawnSync(["bun", "packages/tooling/test/run-turbo.ts", `test:${suite}`, "--affected", "--dry=json"], {
    cwd: root,
    env: { ...process.env, TURBO_SCM_BASE: parent, TURBO_SCM_HEAD: hash },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(`turbo dry run failed for ${hash}: ${proc.stderr.toString()}`);
  const stdout = proc.stdout.toString();
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("no JSON in dry-run output");
  const dry = JSON.parse(stdout.slice(start)) as { tasks?: Array<{ task?: string; package?: string; command?: string }> };
  return [
    ...new Set(
      (dry.tasks ?? [])
        .filter((t) => t.task === `test:${suite}` && t.command !== "<NONEXISTENT>" && t.package)
        .map((t) => t.package as string),
    ),
  ];
}

const UNGOVERNED = [
  /(^|\/)package\.json$/,
  /(^|\/)bun\.lock$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)bunfig[^/]*\.toml$/,
  /(^|\/)turbo\.json$/,
  /-files\.txt$/,
  /(^|\/)\.env[^/]*$/,
  /(^|\/)node_modules\//,
];
const SOURCE = /\.(ts|tsx|js|mjs)$/;

const originals = new Map<string, Buffer>();

function restoreAll(): void {
  for (const [path, bytes] of originals) writeFileSync(path, bytes);
  originals.clear();
}

function corrupt(targets: string[]): void {
  for (const target of targets) {
    const abs = resolve(root, target);
    const bytes = readFileSync(abs);
    originals.set(abs, bytes);
    writeFileSync(abs, SOURCE.test(target) ? Buffer.concat([Buffer.from('throw new Error("affected-canary");\n'), bytes]) : "affected-canary\n");
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    restoreAll();
    process.exit(130);
  });
}

const scratch = mkdtempSync(join(tmpdir(), "raceiq-canary-"));
let selectionCounter = 0;

function passes(owner: string, suite: Suite, files: string[]): boolean {
  if (files.length === 0) return true;
  const plan: SelectionPlan = { owners: { [owner]: { [suite]: { mode: "files", files } } } };
  const path = join(scratch, `selection-${selectionCounter++}.json`);
  writeFileSync(path, JSON.stringify(plan));
  const proc = Bun.spawnSync([process.execPath, "packages/tooling/test/run-suite.ts", suite, "--package", owner], {
    cwd: root,
    env: { ...process.env, RACEIQ_TEST_SELECTION: path },
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc.exitCode === 0;
}

function failingFiles(owner: string, suite: Suite, files: string[]): string[] {
  if (passes(owner, suite, files)) return [];
  if (files.length === 1) return files;
  return files.filter((file) => !passes(owner, suite, [file]));
}

const baselineCache = new Map<string, string[]>();
function baselineFailures(owner: string, suite: Suite, files: string[]): string[] {
  const key = `${owner}|${suite}|${files.join(",")}`;
  let result = baselineCache.get(key);
  if (!result) {
    result = failingFiles(owner, suite, files);
    baselineCache.set(key, result);
  }
  return result;
}

interface Group {
  owner: string;
  suite: Suite;
  skipped: string[];
}
interface Breakage {
  owner: string;
  suite: Suite;
  files: string[];
}
type Verdict = "PASS" | "FAIL" | "SKIP";
interface Row {
  commit: string;
  targets: string[];
  skipped: number;
  verdict: Verdict;
  reason?: string;
  preexisting: Array<{ owner: string; suite: Suite; files: string[] }>;
  broken: Breakage[];
}

const owners = discoverTestOwners(root);
const ownerByName = new Map(owners.map((o) => [o.name, o]));
const graph = buildImportGraph(root);
const hashes = lines(git(["log", "--first-parent", "--format=%H", "-n", String(commits), ref]) ?? fail(`cannot list commits on ${ref}`));

interface Candidate {
  hash: string;
  targets: string[];
  groups: Group[];
  skipped: number;
}
const candidates: Candidate[] = [];
const rows: Row[] = [];

for (const hash of hashes) {
  const parent = git(["rev-parse", "--verify", "--quiet", `${hash}^`])?.trim();
  if (!parent) continue;
  const changed = lines(git(["diff", "--name-only", parent, hash]) ?? "").map(posix);
  const targets = changed.filter((f) => !UNGOVERNED.some((re) => re.test(f)) && existsSync(resolve(root, f)));
  const short = hash.slice(0, 8);
  if (targets.length === 0) {
    rows.push({ commit: short, targets, skipped: 0, verdict: "SKIP", reason: "no canary-eligible file", preexisting: [], broken: [] });
    continue;
  }
  const show = (rev: string) => (path: string) => git(["show", `${rev}:${path}`]);
  const plan = planTestSelection(root, changed, graph, show(parent), show(hash));
  if (plan.disabled) {
    rows.push({ commit: short, targets, skipped: 0, verdict: "SKIP", reason: `selection disabled: ${plan.disabled}`, preexisting: [], broken: [] });
    continue;
  }
  const groups: Group[] = [];
  for (const suite of suites) {
    for (const name of turboOwners(suite, parent, hash)) {
      const owner = ownerByName.get(name);
      if (!owner) continue;
      const selection = plan.owners[name]?.[suite];
      if (!selection || selection.mode === "all") continue;
      const selected = new Set(selection.files);
      const skipped = readSuiteFiles(root, owner, suite).filter((file) => !selected.has(file));
      if (skipped.length > 0) groups.push({ owner: name, suite, skipped });
    }
  }
  const skipped = groups.reduce((n, g) => n + g.skipped.length, 0);
  if (groups.length === 0) {
    rows.push({ commit: short, targets, skipped: 0, verdict: "SKIP", reason: "no skipped tests", preexisting: [], broken: [] });
    continue;
  }
  candidates.push({ hash, targets, groups, skipped });
}

const picked = sample === undefined ? candidates : candidates.slice(0, sample);
const resultCache = new Map<string, { preexisting: Row["preexisting"]; broken: Breakage[] }>();

try {
  for (const candidate of picked) {
    const key = JSON.stringify([candidate.targets, candidate.groups]);
    let result = resultCache.get(key);
    if (!result) {
      log(`canary ${candidate.hash.slice(0, 8)}: ${candidate.targets.length} targets, ${candidate.skipped} skipped files`);
      const preexisting: Row["preexisting"] = [];
      const runnable: Group[] = [];
      for (const group of candidate.groups) {
        const bad = baselineFailures(group.owner, group.suite, group.skipped);
        if (bad.length > 0) preexisting.push({ owner: group.owner, suite: group.suite, files: bad });
        const good = group.skipped.filter((f) => !bad.includes(f));
        if (good.length > 0) runnable.push({ ...group, skipped: good });
      }
      const broken: Breakage[] = [];
      corrupt(candidate.targets);
      try {
        for (const group of runnable) {
          const files = failingFiles(group.owner, group.suite, group.skipped);
          if (files.length > 0) broken.push({ owner: group.owner, suite: group.suite, files });
        }
      } finally {
        restoreAll();
      }
      result = { preexisting, broken };
      resultCache.set(key, result);
    }
    rows.push({
      commit: candidate.hash.slice(0, 8),
      targets: candidate.targets,
      skipped: candidate.skipped,
      verdict: result.broken.length > 0 ? "FAIL" : "PASS",
      preexisting: result.preexisting,
      broken: result.broken,
    });
  }
} finally {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
}

const failed = rows.filter((r) => r.verdict === "FAIL");
const summary = {
  ref,
  suites,
  commits: rows.length,
  pass: rows.filter((r) => r.verdict === "PASS").length,
  fail: failed.length,
  skip: rows.filter((r) => r.verdict === "SKIP").length,
  rows,
};

if (json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`${"commit".padEnd(10)}${"targets".padStart(9)}${"skipped".padStart(9)}  verdict`);
  for (const r of rows) {
    console.log(`${r.commit.padEnd(10)}${String(r.targets.length).padStart(9)}${String(r.skipped).padStart(9)}  ${r.verdict}${r.reason ? ` (${r.reason})` : ""}`);
    for (const p of r.preexisting) console.log(`    pre-existing failure ${p.owner}/${p.suite}: ${p.files.join(", ")}`);
    for (const b of r.broken) {
      console.log(`    BROKEN ${b.owner}/${b.suite}: ${b.files.join(", ")}`);
      console.log(`      canary targets: ${r.targets.join(", ")}`);
    }
  }
  console.log(`\nref=${ref} suites=${suites.join(",")} pass=${summary.pass} fail=${summary.fail} skip=${summary.skip}`);
}

process.exit(failed.length > 0 ? 1 : 0);
