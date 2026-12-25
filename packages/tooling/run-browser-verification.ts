import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { independentProjects, selectableProjects, seededKindProjects, seededProjects, smokeProject, webgpuProject } from "./ci/e2e-project-inventory";
import { type ProjectHash, partitionByReceipts, receiptDirectory, recordReceipts } from "./test/e2e-receipts";
import { pullSpecFixtures, seededDatabase } from "./test/seeded-database";

const [kind, ...rawArgs] = Bun.argv.slice(2);
// `--affected` and `--force` belong to this runner; everything else goes to Playwright.
const affected = rawArgs.includes("--affected");
// Receipts are keyed by the fixture pin, which does not cover files from a local raceiq-fixtures checkout.
const fixtureOverride = Boolean(process.env.RACEIQ_FIXTURES_DIR);
const force = rawArgs.includes("--force");
const args = rawArgs.filter((arg) => arg !== "--affected" && arg !== "--force");
const ci = Boolean(process.env.CI);
const requestedProjects = args.filter((arg) => arg.startsWith("--project=")).map((arg) => arg.slice("--project=".length));
const requestedWorkers = args.find((arg) => arg.startsWith("--workers="))?.slice("--workers=".length);
if (affected && kind !== "e2e") throw new Error("--affected applies only to the e2e kind");
if (force && !affected) throw new Error("--force applies only with --affected");
const root = fileURLToPath(new URL("../..", import.meta.url));
const projectArgs = (names: readonly string[]) => names.map((name) => `--project=${name}`);
const projects: Record<string, string[]> = {
  e2e: projectArgs(selectableProjects),
  smoke: [...projectArgs([smokeProject]), "--max-failures=1"],
  fresh: [...projectArgs(["fresh-install"]), "--max-failures=1"],
  tunes: [...projectArgs(["tunes"]), "--max-failures=1"],
  seeded: [...projectArgs(seededKindProjects), "--max-failures=1"],
};
if (kind !== "screenshots" && (!kind || !projects[kind])) throw new Error(`Unknown browser verification kind: ${kind}`);

const run = (command: string[], env: Record<string, string>) =>
  Bun.spawnSync(command, { cwd: root, env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" }).exitCode ?? 1;
// Smoke and fresh-install servers are unseeded; every other kind starts a seeded server.
const seed = kind === "fresh" || kind === "smoke" ? undefined : seededDatabase();

// Selection comes from the same Turbo impact tasks CI uses, compared with the working tree.
function selectAffected() {
  const planned = Bun.spawnSync(["bun", "packages/tooling/ci/affected-verification.ts", "--mode", "local"], { cwd: root, stdout: "pipe", stderr: "inherit" });
  if (planned.exitCode !== 0) throw new Error("Local affected selection failed");
  const selection = JSON.parse(planned.stdout.toString()) as { mergeBase: string; projects: ProjectHash[] };
  const { run: pending, reused } = partitionByReceipts(root, selection.projects, { force: force || fixtureOverride, ci });
  const names = (entries: ProjectHash[]) => entries.map((entry) => entry.project).join(", ") || "none";
  console.log(`Affected since ${selection.mergeBase.slice(0, 9)}: run ${names(pending)}; reuse earlier pass for ${names(reused)}`);
  return { run: pending };
}

async function prepare(): Promise<number> {
  if (kind !== "smoke") await pullSpecFixtures(kind === "fresh" ? ["apps/e2e/tests/fresh-install"] : undefined);
  const exitCode = run(["bun", "run", "build:browser"], {});
  return exitCode !== 0 || !seed ? exitCode : seed.prepare();
}

function runScreenshots(): number {
  return run(["bunx", "playwright", "test", "--config=apps/e2e/responsive-screenshots.config.ts", ...args], {
    E2E_SERVER_MODE: "compiled", PW_SERVER_SET: "seeded", PW_SCREENSHOT_ONLY: "1", PW_SEED_SCREENSHOTS: "1", ...seed?.env,
  });
}

function serverSetFor(names: readonly string[]): string {
  if (names.every((name) => (seededProjects as readonly string[]).includes(name) || name === webgpuProject)) return "seeded";
  const independent = independentProjects.find(({ project }) => project === names[0]);
  return independent && names.every((name) => name === independent.project) ? independent.serverSet : "all";
}

function serverSet(affectedRun: { run: ProjectHash[] } | undefined): string {
  if (affectedRun) return serverSetFor(affectedRun.run.map((entry) => entry.project));
  if (requestedProjects.length > 0) return serverSetFor(requestedProjects);
  return kind === "e2e" ? "all" : kind!;
}

function runPlaywright(affectedRun: { run: ProjectHash[] } | undefined): number {
  // build:browser already ran the only build; --only keeps turbo from re-running the test task's @raceiq/tooling-build#build dependency.
  const recordingRun = affectedRun && !ci && args.length === 0 ? affectedRun : undefined;
  const resultsFile = join(receiptDirectory(root), "last-run.json");
  if (recordingRun) {
    mkdirSync(receiptDirectory(root), { recursive: true });
    rmSync(resultsFile, { force: true });
  }
  const projectFlags = affectedRun
    ? projectArgs(affectedRun.run.map((entry) => entry.project))
    : requestedProjects.length > 0 ? projects[kind!]!.filter((arg) => !arg.startsWith("--project=")) : projects[kind!]!;
  const reporter = recordingRun ? ["--reporter=list,./support/receipt-reporter.ts"] : [];
  const exitCode = run(["bunx", "turbo", "run", "test", "--filter=raceiq-e2e", "--only", "--", ...projectFlags, ...reporter, ...args], {
    E2E_SERVER_MODE: "compiled", PW_SERVER_SET: serverSet(affectedRun), ...(requestedWorkers ? { PW_WORKERS: requestedWorkers } : {}), ...(recordingRun ? { PW_RECEIPT_FILE: resultsFile } : {}), ...seed?.env,
  });
  if (recordingRun && !fixtureOverride && existsSync(resultsFile)) recordReceipts(root, recordingRun.run, JSON.parse(readFileSync(resultsFile, "utf8")));
  return exitCode;
}

async function verify(): Promise<number> {
  const affectedRun = affected ? selectAffected() : undefined;
  if (affectedRun?.run.length === 0) {
    console.log("No affected E2E projects need a run.");
    return 0;
  }
  const prepared = await prepare();
  if (prepared !== 0) return prepared;
  return kind === "screenshots" ? runScreenshots() : runPlaywright(affectedRun);
}

let exitCode = 1;
try {
  exitCode = await verify();
} finally {
  seed?.cleanup();
}
process.exit(exitCode);
