/**
 * Replays recent commits and compares how many test files owner-level
 * `turbo --affected` selects versus file-level import-closure selection.
 *
 * Caveat: this measures the CURRENT import graph and suite manifests against
 * historical diffs. Paths that no longer exist count as non-TS changes.
 */
import { resolve } from "node:path";
import { buildImportGraph, planTestSelection } from "./import-graph";
import { discoverTestOwners, readSuiteFiles, SUITES, type Suite } from "./owners";

const USAGE = `usage: bun packages/tooling/test/affected-replay.ts [--commits <n>] [--ref <rev>] [--suite <${SUITES.join("|")}>] [--json]`;

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

let commits = 50;
let ref = "main";
let suite: Suite = "unit";
let json = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  const value = (): string => argv[++i] ?? fail(`missing value for ${arg}`);
  if (arg === "--commits") {
    const n = Number(value());
    if (!Number.isInteger(n) || n < 1) fail("--commits must be a positive integer");
    commits = n;
  } else if (arg === "--ref") ref = value();
  else if (arg === "--suite") {
    const s = value();
    if (!(SUITES as readonly string[]).includes(s)) fail(`invalid suite: ${s}`);
    suite = s as Suite;
  } else if (arg === "--json") json = true;
  else fail(`unknown argument: ${arg}`);
}

const root = resolve(import.meta.dir, "../../..");

function run(cmd: string[], env: Record<string, string> = {}): string {
  const proc = Bun.spawnSync(cmd, { cwd: root, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    console.error(`command failed (${proc.exitCode}): ${cmd.join(" ")}\n${proc.stderr.toString()}`);
    process.exit(1);
  }
  return proc.stdout.toString();
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).filter(Boolean);
}

function parseJson(stdout: string): { tasks?: Array<{ task?: string; package?: string; command?: string }> } {
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("no JSON in dry-run output");
  return JSON.parse(stdout.slice(start));
}

interface Stats {
  total: number;
  mean: number;
  median: number;
  p90: number;
}

function stats(values: number[]): Stats {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : 0);
  const total = values.reduce((a, b) => a + b, 0);
  const mid = sorted.length >> 1;
  const median = sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { total, mean: values.length ? total / values.length : 0, median, p90: pick(0.9) };
}

const owners = discoverTestOwners(root);
const ownerByName = new Map(owners.map((o) => [o.name, o]));
const fullCount = new Map<string, number>();
const countFor = (name: string): number => {
  let n = fullCount.get(name);
  if (n === undefined) {
    const owner = ownerByName.get(name);
    n = owner ? readSuiteFiles(root, owner, suite).length : 0;
    fullCount.set(name, n);
  }
  return n;
};

const graph = buildImportGraph(root);
const hashes = lines(run(["git", "log", "--first-parent", "--format=%H", "-n", String(commits), ref]));

interface Row {
  sha: string;
  changed: number;
  ownerLevel: number;
  fileLevel: number;
}
const rows: Row[] = [];

for (const hash of hashes) {
  const parentProc = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `${hash}^`], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (parentProc.exitCode !== 0) continue;
  const parent = parentProc.stdout.toString().trim();

  const dry = parseJson(
    run(["bun", "packages/tooling/test/run-turbo.ts", `test:${suite}`, "--affected", "--dry=json"], {
      TURBO_SCM_BASE: parent,
      TURBO_SCM_HEAD: hash,
    }),
  );
  const selected = [
    ...new Set(
      (dry.tasks ?? [])
        .filter((t) => t.task === `test:${suite}` && t.command !== "<NONEXISTENT>" && t.package)
        .map((t) => t.package as string),
    ),
  ];

  const changedFiles = lines(run(["git", "diff", "--name-only", parent, hash]));
  const plan = planTestSelection(root, changedFiles, graph, (path) => {
    const shown = Bun.spawnSync(["git", "show", `${parent}:${path}`], { cwd: root, stdout: "pipe", stderr: "ignore" });
    return shown.exitCode === 0 ? shown.stdout.toString() : undefined;
  }, (path) => {
    const shown = Bun.spawnSync(["git", "show", `${hash}:${path}`], { cwd: root, stdout: "pipe", stderr: "ignore" });
    return shown.exitCode === 0 ? shown.stdout.toString() : undefined;
  });

  let ownerLevel = 0;
  let fileLevel = 0;
  for (const name of selected) {
    const full = countFor(name);
    ownerLevel += full;
    const selection = plan.disabled ? undefined : plan.owners[name]?.[suite];
    fileLevel += selection?.mode === "files" ? selection.files.length : full;
  }
  rows.push({ sha: hash.slice(0, 8), changed: changedFiles.length, ownerLevel, fileLevel });
}

const summary = {
  suite,
  ref,
  commits: rows.length,
  ownerLevel: stats(rows.map((r) => r.ownerLevel)),
  fileLevel: stats(rows.map((r) => r.fileLevel)),
};

if (json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`${"commit".padEnd(10)}${"changed".padStart(9)}${"owner-level".padStart(13)}${"file-level".padStart(12)}`);
  for (const r of rows) {
    console.log(`${r.sha.padEnd(10)}${String(r.changed).padStart(9)}${String(r.ownerLevel).padStart(13)}${String(r.fileLevel).padStart(12)}`);
  }
  const fmt = (s: Stats) => `total=${s.total} mean=${s.mean.toFixed(1)} median=${s.median} p90=${s.p90}`;
  console.log(`\nsuite=${suite} ref=${ref} commits=${rows.length}`);
  console.log(`owner-level: ${fmt(summary.ownerLevel)}`);
  console.log(`file-level:  ${fmt(summary.fileLevel)}`);
}
