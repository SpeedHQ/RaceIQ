import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { resolve } from "node:path";
import { buildImportGraph, planTestSelection } from "./import-graph";
import { discoverTestOwners } from "./owners";
import { generateTurboInputs } from "./turbo-inputs";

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

// Recording E2E owners isolate DATA_DIR/temp dirs and bind OS-assigned ports; the only fixed
// ports (apps/backend udp-recording) stay inside one owner, which runs its files serially.
// Each owner spawns backend processes, so bound parallelism by CPU count and CI memory.
if (args[0] === "test:e2e:recordings" && !args.some((arg) => arg === "--concurrency" || arg.startsWith("--concurrency="))) {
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
const SUITE_TASKS = ["test", "test:unit", "test:tooling", "test:integration", "test:e2e:recordings"];
const selectsFiles = affectedRange !== undefined && tasks.length > 0 && tasks.every((task) => SUITE_TASKS.includes(task));
let changedFiles: string[] | undefined;
if (selectsFiles) {
  changedFiles = changedFilesForRange(affectedRange!);
  if (changedFiles?.length === 0 && !args.some((arg) => arg === "--dry" || arg.startsWith("--dry="))) {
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

const needsSuiteInputs = tasks.some((task) => SUITE_TASKS.includes(task) && task !== "test");
let generatedDir: string | undefined;
try {
  if (needsSuiteInputs || affectedRange) generatedDir = mkdtempSync(resolve(tmpdir(), "raceiq-turbo-inputs-"));
  if (selectsFiles && generatedDir) {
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
        const selectionPath = resolve(generatedDir, "test-selection.json");
        writeFileSync(selectionPath, serialized);
        env.RACEIQ_TEST_SELECTION = selectionPath;
        env.RACEIQ_TEST_SELECTION_DIGEST = new Bun.CryptoHasher("sha256").update(serialized).digest("hex");
      }
    } catch (error) {
      console.error(`File-level test selection unavailable; running full owners. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (needsSuiteInputs && generatedDir) {
    const config = generateTurboInputs(root);
    const path = resolve(generatedDir, "turbo.json");
    writeFileSync(path, config);
    args.push(`--root-turbo-json=${path}`);
  }
  // Turbo hashes the fixture pin, not files taken from a local raceiq-fixtures checkout.
  if (process.env.RACEIQ_FIXTURES_DIR) args.push("--force", "--no-cache");
  const proc = Bun.spawn(
    [process.execPath, resolve(root, "node_modules/turbo/bin/turbo"), "run", ...args],
    { cwd: root, env, stdout: "inherit", stderr: "inherit" },
  );
  process.exitCode = await proc.exited;
} finally {
  if (generatedDir) rmSync(generatedDir, { recursive: true, force: true });
}
