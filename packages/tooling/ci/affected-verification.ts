import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import {
  featureProjects, independentProjects, knownProjects, seededAreaProjects, seededProjects, selectableProjects, webgpuProject,
} from "./e2e-project-inventory";
import { splitFeature, type SpecTimings } from "./e2e-runner-plan";

const root = resolve(import.meta.dir, "../../..");
const features: readonly string[] = featureProjects;
const seeded: readonly string[] = seededProjects;
const independent = independentProjects.map(({ project, serverSet }) => [project, serverSet] as const);
const known: readonly string[] = knownProjects;
const timingsPath = "packages/tooling/ci/e2e-project-timings.json";
const specTimingsPath = "packages/tooling/ci/e2e-spec-timings.json";
type Timings = { targetSecondsPerShard: number; maxShards: number; seconds: Record<string, number> };
function readTimings(cwd = root): Timings {
  const timings: unknown = JSON.parse(readFileSync(join(cwd, timingsPath), "utf8"));
  const { targetSecondsPerShard, maxShards, seconds } = (timings ?? {}) as Partial<Timings>;
  if (!Number.isInteger(maxShards) || maxShards! < 1 || !(targetSecondsPerShard! > 0) || !seconds || typeof seconds !== "object" ||
      !Object.values(seconds).every((value) => typeof value === "number" && value > 0)) {
    throw new Error(`Invalid ${timingsPath}`);
  }
  const missing = seeded.filter((project) => !(project in seconds));
  const unknown = Object.keys(seconds).filter((project) => !seeded.includes(project));
  if (missing.length || unknown.length) {
    throw new Error(`${timingsPath} out of date: missing ${missing.join(", ") || "none"}; unknown ${unknown.join(", ") || "none"}`);
  }
  return { targetSecondsPerShard: targetSecondsPerShard!, maxShards: maxShards!, seconds };
}
// Playwright workers per seeded shard (PW_WORKERS in CI). Each worker owns a seeded server lane.
export const CI_E2E_WORKERS_PER_SHARD = 1;
// Shards follow summed measured seconds divided by workers per shard, so a small selection does not pay for a full fan-out.
function seededShardCount(projects: string[], { targetSecondsPerShard, maxShards, seconds }: Timings) {
  const total = projects.reduce((sum, project) => sum + seconds[project]!, 0);
  return Math.min(maxShards, Math.max(1, Math.ceil(total / CI_E2E_WORKERS_PER_SHARD / targetSecondsPerShard)));
}
const utilities = {
  shards: "ci:check-shards",
  locales: "ci:check-locales",
  dbUpgrade: "ci:check-db-upgrade",
  telemetry: "ci:check-telemetry",
  raceEngineer: "ci:check-race-engineer",
} as const;
const browserTask = (name: string) => `raceiq-e2e#${name}`;
const jobs = {
  build: browserTask("verify:build:impact"),
  desktop: browserTask("verify:desktop:impact"),
  responsive: browserTask("visual:responsive:impact"),
  storybook: browserTask("visual:storybook:impact"),
} as const;
const projectTasks = new Map<string, string>([
  ...features.map((name) => [name, `@raceiq/${name}#e2e:impact`] as const),
  ...[
    ...independent.map(([project, server]) => [project, `browser:${server}:impact`] as const),
    ...[...seededAreaProjects, "seeded-routes", "seeded-imports"].map((name) => [name, `browser:${name}:impact`] as const),
    [webgpuProject, "browser:webgpu:impact"] as const,
  ].map(([project, task]) => [project, browserTask(task)] as const),
]);
const benchmarkTask = "@raceiq/backend#bench:replay";
const strategyImpact = "@raceiq/race-strategy#e2e:impact";
const mapped = new Set([...projectTasks.values(), ...Object.values(jobs), ...Object.values(utilities).map(browserTask), benchmarkTask]);
const taskNames = [...new Set([...mapped].map((id) => id.split("#")[1]!))];
const ordinaryTasks = ["test:unit", "test:tooling", "test:integration", "test:e2e:recordings", "lint", "typecheck"];
type Row = {
  name: string;
  serverSet: string;
  projects: string[];
  /** Repository paths of the only spec files this row runs; empty runs the whole projects. */
  files: string[];
  shard: string;
  workers: number;
};
type Scope = "all" | "pr" | "non-pr";
function validateProjects(cwd = root) {
  readTimings(cwd);
  // Revisions before the e2e-support extraction keep the runtime next to the project definitions.
  const runtimeModule = existsSync(join(cwd, "packages/e2e-support/src/config/runtime.ts"))
    ? "./packages/e2e-support/src/config/runtime"
    : "./playwright/config/runtime";
  // Archived and copied trees have no workspace links; map the packages the project definitions import to the files they hold.
  const overrides = mkdtempSync(join(tmpdir(), "raceiq-verification-paths-"));
  const tsconfig = join(overrides, "tsconfig.json");
  writeFileSync(tsconfig, JSON.stringify({
    compilerOptions: { baseUrl: cwd, paths: { "@raceiq/tooling/*": ["./packages/tooling/*"], "@raceiq/e2e-support/*": ["./packages/e2e-support/src/*"] } },
  }));
  let available: unknown;
  try {
    available = JSON.parse(command([
      process.execPath,
      "--tsconfig-override", tsconfig,
      "-e",
      `import { createProjects } from "./apps/e2e/config/projects";
import { runtime } from "${runtimeModule}";
console.log(JSON.stringify(createProjects(runtime).map((project) => project.name)));`,
    ], cwd));
  } finally {
    rmSync(overrides, { recursive: true, force: true });
  }
  if (!Array.isArray(available) || !available.every((name): name is string => typeof name === "string") ||
      available.length !== known.length || new Set(available).size !== known.length || known.some((name) => !available.includes(name))) {
    throw new Error("Playwright project inventory does not match selector");
  }
}
/** One row per part of a feature package, or a single row for the whole project when one part is enough. */
function featureRows(project: string, serverSet: string): Row[] {
  const { targetSecondsPerRunner, featureOverheadSeconds, seconds } = JSON.parse(readFileSync(join(root, specTimingsPath), "utf8")) as SpecTimings;
  const directory = `packages/${project}/test/e2e`;
  const cwd = join(root, directory);
  const specs = existsSync(cwd) ? [...new Bun.Glob("**/*.{spec,test}.{ts,tsx}").scanSync({ cwd })].map((file) => file.replaceAll("\\", "/")) : [];
  const parts = splitFeature(specs, seconds, targetSecondsPerRunner - featureOverheadSeconds, project);
  const row: Row = { name: project, serverSet, projects: [project], files: [], shard: "", workers: 1 };
  if (parts.length < 2) return [row];
  return parts.map(({ files }, index) => ({
    ...row, name: `${project}-${index + 1}-of-${parts.length}`, files: files.map((file) => `${directory}/${file}`),
  }));
}
function browserRows(includes: (project: string) => boolean): Row[] {
  const rows = independent.filter(([project]) => includes(project)).flatMap(([project, serverSet]): Row[] =>
    project === "race-strategy" ? featureRows(project, serverSet)
      : [{ name: serverSet, serverSet, projects: [project], files: [], shard: "", workers: 1 }]);
  const selectedSeeded = seeded.filter(includes);
  if (!selectedSeeded.length) return rows;
  const shards = seededShardCount(selectedSeeded, readTimings());
  for (let i = 1; i <= shards; i++) {
    rows.push({
      name: `seeded-shard-${i}`, serverSet: "seeded", projects: selectedSeeded, files: [], shard: shards === 1 ? "" : `${i}/${shards}`,
      workers: CI_E2E_WORKERS_PER_SHARD,
    });
  }
  return rows;
}
// Browser rows, previews, the replay benchmark and the seeded upgrade check run only for pull request and full scopes.
// The macOS WebGPU row runs only for full scope: pull requests test on Linux, and macOS desktop covers Tauri changes.
function scopedJobs(selected: Set<string>, scope: Scope) {
  const pr = scope !== "non-pr";
  const includes = (project: string) => selected.has(projectTasks.get(project)!);
  return {
    browserMatrix: pr ? browserRows(includes) : [],
    nativeWebgpu: scope === "all" && includes(webgpuProject),
    responsive: pr && selected.has(jobs.responsive),
    storybook: pr && selected.has(jobs.storybook),
    benchmark: pr && selected.has(benchmarkTask),
    checks: Object.fromEntries(Object.entries(utilities).map(([key, task]) => [
      key, (key !== "dbUpgrade" || pr) && selected.has(browserTask(task)),
    ])),
  };
}
function plan(mode: "full" | "affected", reason: string, selected: Set<string>, scope: Scope, head: string, base = "", desktop = selected.has(jobs.desktop)) {
  const { browserMatrix, nativeWebgpu, responsive, storybook, benchmark, checks } = scopedJobs(selected, scope);
  const seedDatabase = nativeWebgpu || browserMatrix.some((row) => row.serverSet === "seeded" || row.serverSet === "tunes");
  // CI builds dist once in the build job; browser rows download it, so any selected browser row needs that job.
  const build = selected.has(jobs.build) || browserMatrix.length > 0 || nativeWebgpu;
  const expected = {
    build,
    "macos-desktop": desktop,
    "windows-desktop": desktop,
    test: true,
    "test-fast": true,
    "test-integration": true,
    "test-recordings": scope !== "pr",
    "seed-database": seedDatabase,
    changelog: scope === "pr",
    fallow: scope === "pr",
    "playwright-e2e": browserMatrix.length > 0 || nativeWebgpu,
    "visual-regression": responsive || storybook,
  };
  const browser = { matrix: browserMatrix, seedDatabase, nativeWebgpu };
  return {
    mode, reason, head, base, build, desktop, browserMatrix, seedDatabase, nativeWebgpu, benchmark,
    responsive, storybook, checks, expected, browser,
    artifacts: {
      seed: seedDatabase ? "playwright-seeded-database" : "",
      paraglide: build && scope === "pr" ? "raceiq-paraglide" : "",
      previews: [responsive && "responsive", storybook && "storybook"].filter(Boolean),
    },
  };
}

function command(args: string[], cwd = root) {
  const child = Bun.spawnSync(args, { cwd, stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`${args[0]} failed: ${child.stderr.toString().trim()}`);
  return child.stdout.toString();
}

const nestedTurboFile = /^(?:apps|packages)\/[^/]+\/turbo\.json$/;
type TurboConfig = { tasks?: Record<string, unknown> } & Record<string, unknown>;
// Turbo counts a package's turbo.json as an input of every task in it; only tasks whose own definition changed are really affected.
function changedTaskDefinitions(base: string, head: string | undefined, path: string): string[] {
  const read = (source: () => string): TurboConfig => {
    try {
      return JSON.parse(source());
    } catch {
      return {};
    }
  };
  const before = read(() => command(["git", "show", `${base}:${path}`]));
  const after = read(() => head ? command(["git", "show", `${head}:${path}`]) : readFileSync(join(root, path), "utf8"));
  const manifest: { name: string } = JSON.parse(readFileSync(join(root, dirname(path), "package.json"), "utf8"));
  const { tasks: beforeTasks = {}, ...beforeRest } = before;
  const { tasks: afterTasks = {}, ...afterRest } = after;
  if (JSON.stringify(beforeRest) !== JSON.stringify(afterRest)) return [`${manifest.name}#*`];
  return [...new Set([...Object.keys(beforeTasks), ...Object.keys(afterTasks)])]
    .filter((key) => JSON.stringify(beforeTasks[key]) !== JSON.stringify(afterTasks[key]))
    .map((key) => `${manifest.name}#${key}`);
}
function revisionInventory(cwd: string, base: string, head: string | undefined, paths: string[], hashes?: Map<string, string>) {
  const turbo = (args: string[]) => command(["bunx", "--no-install", "turbo", ...args], cwd);
  const configured = JSON.parse(readFileSync(join(cwd, "apps/e2e/turbo.json"), "utf8")).tasks;
  const backendTasks = JSON.parse(readFileSync(join(cwd, "apps/backend/turbo.json"), "utf8")).tasks;
  for (const id of mapped) {
    const [owner, task] = id.split("#") as [string, string];
    if (owner === "raceiq-e2e" && !configured[task]) throw new Error(`missing task configuration: ${id}`);
    if (id === benchmarkTask && !backendTasks[task]) throw new Error(`missing task configuration: ${id}`);
    if (id !== benchmarkTask && owner !== "raceiq-e2e" && !existsSync(join(cwd, "packages", owner.slice("@raceiq/".length), "turbo.json"))) {
      throw new Error(`missing feature task configuration: ${id}`);
    }
  }
  const dry = JSON.parse(turbo(["run", ...taskNames, ...ordinaryTasks, "--dry=json"]));
  if (!Array.isArray(dry.tasks)) throw new Error("malformed Turbo task inventory");
  const inventory = new Map<string, { executable: boolean; dependencies: string[]; changed: string[] }>();
  const definitionChanged = new Set<string>();
  const effectivePaths = paths.filter((path) => {
    if (!nestedTurboFile.test(path)) return true;
    for (const id of changedTaskDefinitions(base, head, path)) definitionChanged.add(id);
    return false;
  });
  const changedPaths = new Set(effectivePaths);
  for (const task of dry.tasks) {
    if (!task || typeof task.taskId !== "string" || inventory.has(task.taskId) ||
        typeof task.directory !== "string" || !task.inputs || typeof task.inputs !== "object" || Array.isArray(task.inputs) ||
        !Object.values(task.inputs).every((value) => typeof value === "string") ||
        !Array.isArray(task.dependencies) || !task.dependencies.every((value: unknown) => typeof value === "string")) {
      throw new Error("malformed Turbo task inventory");
    }
    const changed = [];
    for (const file of Object.keys(task.inputs)) {
      const path = relative(cwd, resolve(cwd, task.directory, file)).replaceAll("\\", "/");
      if (changedPaths.has(path)) changed.push(path);
    }
    inventory.set(task.taskId, { executable: typeof task.command === "string" && task.command !== "<NONEXISTENT>", dependencies: task.dependencies, changed });
    if (hashes && typeof task.hash === "string") hashes.set(task.taskId, task.hash);
  }
  const inputsFor = (roots: Iterable<string>) => {
    const inputs = new Set<string>();
    const pending = [...roots];
    const visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const task = inventory.get(id);
      if (!task) throw new Error(`missing Turbo task inventory: ${id}`);
      for (const path of task.changed) inputs.add(path);
      pending.push(...task.dependencies);
    }
    return inputs;
  };
  const reaches = (start: string, test: (id: string) => boolean) => {
    const pending = [start];
    const visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      if (test(id)) return true;
      pending.push(...(inventory.get(id)?.dependencies ?? []));
    }
    return false;
  };
  const ciInputs = inputsFor(mapped);
  const ordinaryInputs = inputsFor([...inventory].filter(([id, task]) => task.executable && ordinaryTasks.includes(id.split("#")[1]!)).map(([id]) => id));
  for (const path of effectivePaths) {
    if (!ciInputs.has(path) && !ordinaryInputs.has(path)) throw new Error(`no verification task covers changed input: ${path}`);
  }
  const response = JSON.parse(turbo(["query", "affected", "--tasks", ...taskNames, "--base", base, ...(head ? ["--head", head] : [])]));
  const data = response?.data?.affectedTasks;
  if (response.errors?.length || !data || !Array.isArray(data.items) || data.length !== data.items.length) {
    throw new Error("malformed Turbo query response");
  }
  const selected = new Set<string>();
  const seen = new Set<string>();
  for (const item of data.items) {
    if (!item || typeof item.name !== "string" || typeof item.package?.name !== "string" ||
        item.fullName !== `${item.package.name}#${item.name}` || !inventory.has(item.fullName) || seen.has(item.fullName)) {
      throw new Error(`unknown Turbo task: ${item?.fullName}`);
    }
    seen.add(item.fullName);
    if (item.fullName === strategyImpact) selected.add(projectTasks.get("race-strategy")!);
    else if (mapped.has(item.fullName)) selected.add(item.fullName);
    else if (taskNames.includes(item.name) && inventory.get(item.fullName)?.executable) {
      throw new Error(`unknown impact task owner: ${item.fullName}`);
    }
  }
  const definitionTouches = (id: string) => definitionChanged.size > 0 && reaches(id, (task) =>
    [...definitionChanged].some((changed) => changed.endsWith("#*") ? task.startsWith(changed.slice(0, -1)) : task === changed));
  for (const id of mapped) {
    // Desktop inputs live outside the raceiq-e2e package, so Turbo's package-level query cannot vouch for them.
    if (id === jobs.desktop) {
      if (inputsFor([id]).size) selected.add(id);
      else selected.delete(id);
      continue;
    }
    if (!inputsFor([id]).size && !definitionTouches(id)) selected.delete(id);
    else if (!selected.has(id)) throw new Error(`Turbo omitted an affected input consumer: ${id}`);
  }
  return selected;
}

function baseInventory(base: string, head: string | undefined, paths: string[]) {
  const temp = mkdtempSync(join(tmpdir(), "raceiq-verification-base-"));
  try {
    const cwd = join(temp, "tree");
    command(["git", "init", "--quiet", cwd]);
    const objects = command(["git", "rev-parse", "--path-format=absolute", "--git-path", "objects"]).trim();
    const checkoutPaths = command(["git", "ls-tree", "-r", "--name-only", "-z", base]).split("\0");
    const changed = new Set(paths);
    const needed = checkoutPaths.filter((path) => changed.has(path) ||
      /(?:^|\/)(?:package\.json|turbo\.json|\.gitignore|\.gitattributes)$/.test(path) ||
      path === "bun.lock" || path === "apps/e2e/config/projects.ts" || path === "apps/e2e/config/runtime.ts" || path === "packages/e2e-support/src/config/runtime.ts" ||
      path === "packages/tooling/ci/e2e-project-inventory.ts" || path === timingsPath);
    writeFileSync(join(cwd, ".git", "objects", "info", "alternates"), `${objects}\n`);
    const archive = join(temp, "tree.tar");
    command(["git", "archive", `--output=${archive}`, base, "--", ...needed]);
    symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "junction");
    command(["tar", "-xf", relative(cwd, archive).replaceAll("\\", "/")], cwd);
    command(["git", "reset", "--mixed", base], cwd);
    validateProjects(cwd);
    return revisionInventory(cwd, base, head, paths);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function desktopPackagingChanged(paths: string[], base: string, head: string) {
  const config = JSON.parse(readFileSync(join(root, "apps/e2e/turbo.json"), "utf8"));
  const inputs: string[] = config.tasks["verify:desktop:impact"].inputs;
  if (inputs.some(input => {
    if (!input.startsWith("$TURBO_ROOT$/")) throw new Error(`Unsupported desktop input: ${input}`);
    const glob = new Bun.Glob(input.slice("$TURBO_ROOT$/".length));
    return paths.some(path => glob.match(path));
  })) return true;
  const packagingScripts = (ref: string, path: string) => {
    const scripts: Record<string, string> = JSON.parse(command(["git", "show", `${ref}:${path}`])).scripts ?? {};
    return JSON.stringify(Object.entries(scripts).filter(([name]) => !/^(?:test|typecheck)(?::|$)/.test(name)));
  };
  return paths.some(path => /(?:^|\/)package\.json$/.test(path) && packagingScripts(base, path) !== packagingScripts(head, path));
}

type LockPackage = [string, string?, Record<string, Record<string, string> | undefined>?, string?];
type Lockfile = { workspaces?: Record<string, Record<string, unknown>>; packages?: Record<string, LockPackage> } & Record<string, unknown>;
const dependencyFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function lockKeySegments(key: string) {
  const parts = key.split("/");
  const segments: string[] = [];
  for (let i = 0; i < parts.length; i++) segments.push(parts[i]!.startsWith("@") ? `${parts[i]}/${parts[++i]}` : parts[i]!);
  return segments;
}

// Bun nests a non-hoisted copy under its parent's key ("libsql/detect-libc"); resolution walks up to the hoisted entry.
function resolveLockKey(packages: Record<string, LockPackage>, parent: string, name: string) {
  for (let scope = lockKeySegments(parent); scope.length; scope = scope.slice(0, -1)) {
    const key = `${scope.join("/")}/${name}`;
    if (key in packages) return key;
  }
  return name in packages ? name : undefined;
}

// Installed packages reachable from the given workspaces, stopping at workspace links: a linked workspace's own
// dependencies belong to that workspace.
function lockClosure(lock: Lockfile, workspaces: string[]) {
  const packages = lock.packages ?? {};
  const seen = new Set<string>();
  const stack: Array<[string, Record<string, unknown> | undefined]> = [];
  for (const path of workspaces) {
    const entry = lock.workspaces?.[path];
    if (entry) stack.push([String(entry.name ?? path), entry]);
  }
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [parent, declaration] = next;
    for (const field of dependencyFields) {
      for (const name of Object.keys((declaration?.[field] ?? {}) as Record<string, string>)) {
        const key = resolveLockKey(packages, parent, name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const entry = packages[key]!;
        if (!entry[0].includes("@workspace:")) stack.push([key, entry[2]]);
      }
    }
  }
  return seen;
}

// A lockfile edit is covered by the manifests that caused it when every rewritten workspace entry has a changed
// package.json and every added, changed or removed package is installed only for those workspaces. Turbo then
// selects them and their dependents from the manifest edits. Anything reachable from the root workspace (shared
// tooling) or from a workspace whose manifest did not change still selects the full inventory.
function lockfileCoveredByManifests(paths: string[], base: string, head: string) {
  const [before, after] = [base, head].map((ref) => Bun.JSONC.parse(command(["git", "show", `${ref}:bun.lock`])) as Lockfile);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key !== "workspaces" && key !== "packages" && !same(before[key], after[key])) return false;
  }
  const manifests = new Set(paths.filter((path) => /(?:^|\/)package\.json$/.test(path)));
  const [oldWorkspaces, newWorkspaces] = [before.workspaces ?? {}, after.workspaces ?? {}];
  const workspaces = [...new Set([...Object.keys(oldWorkspaces), ...Object.keys(newWorkspaces)])];
  const covered = (workspace: string) => workspace !== "" && manifests.has(`${workspace}/package.json`);
  if (!workspaces.every((workspace) => same(oldWorkspaces[workspace], newWorkspaces[workspace]) || covered(workspace) ||
    (workspace === "" && manifests.has("package.json")))) return false;
  const [oldPackages, newPackages] = [before.packages ?? {}, after.packages ?? {}];
  const changed = [...new Set([...Object.keys(oldPackages), ...Object.keys(newPackages)])]
    .filter((key) => !same(oldPackages[key], newPackages[key]));
  if (changed.length === 0) return true;
  const guarded = workspaces.filter((workspace) => !covered(workspace));
  const [oldGuarded, newGuarded] = [lockClosure(before, guarded), lockClosure(after, guarded)];
  return changed.every((key) => !oldGuarded.has(key) && !newGuarded.has(key));
}

// Workflows that run or consume the affected plan on pull requests, plus every local workflow and action they call.
// Other .github files (issue templates, notices, release-only workflows) cannot change what verification runs.
const verificationWorkflowRoots = [".github/workflows/build-test.yml", ".github/workflows/bench.yml"];

function verificationContractFiles(refs: string[]) {
  const files = new Set<string>();
  const prefixes: string[] = [];
  for (const ref of refs) {
    const stack = [...verificationWorkflowRoots];
    const seen = new Set<string>();
    for (let path = stack.pop(); path; path = stack.pop()) {
      if (seen.has(path)) continue;
      seen.add(path);
      files.add(path);
      const shown = Bun.spawnSync(["git", "show", `${ref}:${path}`], { cwd: root, stdout: "pipe", stderr: "ignore" });
      if (shown.exitCode !== 0) continue;
      for (const [, target] of shown.stdout.toString().matchAll(/uses:\s*["']?\.\/(\.github\/[^\s"'@#]+)/g)) {
        const local = target!.replace(/\/+$/, "");
        if (/\.ya?ml$/.test(local)) stack.push(local);
        else prefixes.push(`${local}/`);
      }
    }
  }
  return (path: string) => files.has(path) || prefixes.some((prefix) => path.startsWith(prefix));
}

function select(base: string | undefined, head: string | undefined, checkout: string, scope: Scope) {
  try {
    if (command(["git", "rev-parse", "--is-shallow-repository"]).trim() !== "false") throw new Error("shallow repository");
    if (!base || !head) throw new Error("affected mode requires both refs");
    const commit = (ref: string) => command(["git", "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
    const baseCommit = commit(base);
    const headCommit = commit(head);
    if (baseCommit === headCommit) throw new Error("equal refs");
    if (checkout !== headCommit) throw new Error("verification head does not match checkout");
    if (command(["git", "status", "--porcelain", "--untracked-files=no"]).trim()) throw new Error("checkout has tracked changes");
    const mergeBases = command(["git", "merge-base", "--all", baseCommit, headCommit]).trim().split("\n");
    if (mergeBases.length !== 1 || !mergeBases[0] || mergeBases[0] === headCommit) throw new Error("unusable merge base");
    const mergeBase = mergeBases[0];
    const diff = command(["git", "diff", "--name-status", "--no-renames", "-z", mergeBase, headCommit]).split("\0");
    const diffPaths = diff.filter((_, i) => i % 2 === 1);
    const desktop = desktopPackagingChanged(diffPaths, mergeBase, headCommit);
    const current: string[] = [];
    const previous: string[] = [];
    let inContract: ((path: string) => boolean) | undefined;
    for (let i = 0; i < diff.length - 1; i += 2) {
      const [status, path] = [diff[i], diff[i + 1]];
      if (!path || !status || !["A", "D", "M", "T"].includes(status)) throw new Error("invalid Git change inventory");
      if (path === "UNRELEASED.md" || path === "AGENTS.md" || ((path.startsWith("docs/") || path.startsWith("user-docs/")) && path.endsWith(".md"))) continue;
      if (path === "bun.lock" && status === "M" && lockfileCoveredByManifests(diffPaths, mergeBase, headCommit)) continue;
      if (path.startsWith(".github/") && !(inContract ??= verificationContractFiles([mergeBase, headCommit]))(path)) continue;
      if (path.startsWith(".github/") || path.startsWith("packages/tooling/ci/affected-verification") ||
          path === "turbo.json" || path === "bun.lock") throw new Error(`verification contract changed: ${path}`);
      if (status !== "D") current.push(path);
      if (status === "D" || status === "T" || (status === "M" && /(?:^|\/)(?:package|turbo)\.json$/.test(path))) previous.push(path);
    }
    const selected = current.length || previous.length ? revisionInventory(root, mergeBase, headCommit, current) : new Set<string>();
    if (previous.length) for (const id of baseInventory(mergeBase, headCommit, previous)) selected.add(id);
    return plan("affected", "validated affected task query", selected, scope, headCommit, baseCommit, desktop || selected.has(jobs.desktop));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`Affected verification: ${reason}; selecting full inventory`);
    return plan("full", reason, mapped, scope, checkout, "", scope !== "pr");
  }
}

function defaultBranch() {
  for (const ref of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/heads/main"]) {
    const found = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: root, stdout: "pipe", stderr: "pipe" });
    if (found.exitCode === 0) return found.stdout.toString().trim();
  }
  throw new Error("cannot resolve the default branch; pass --base <ref>");
}

const localSkipped = (path: string) => path === "UNRELEASED.md" || path === "AGENTS.md" || (path.startsWith("docs/") && path.endsWith(".md"));
const graphFile = /(?:^|\/)(?:package|turbo)\.json$/;
// Deleted, retyped and package/turbo edits are replayed against the merge base (as in CI); new graph files still select everything.
function workingTreeChanges(mergeBase: string) {
  const diff = command(["git", "diff", "--name-status", "--no-renames", "-z", mergeBase]).split("\0");
  const untracked = command(["git", "ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  const current = untracked.filter((path) => !localSkipped(path));
  const previous: string[] = [];
  const structural = untracked.some((path) => graphFile.test(path));
  for (let i = 0; i < diff.length - 1; i += 2) {
    const [status, path] = [diff[i], diff[i + 1]];
    if (!path || !status || !["A", "D", "M", "T"].includes(status)) throw new Error("invalid Git change inventory");
    if (localSkipped(path)) continue;
    if (status !== "D") current.push(path);
    if (status === "D" || status === "T" || (status === "M" && graphFile.test(path))) previous.push(path);
  }
  return { current, previous, structural };
}
function localTasks(mergeBase: string, current: string[], previous: string[], structural: boolean, hashes: Map<string, string>) {
  try {
    if (structural) throw new Error("new workspace-graph files need the full inventory");
    const selected = current.length ? revisionInventory(root, mergeBase, undefined, current, hashes) : new Set<string>();
    if (previous.length) for (const id of baseInventory(mergeBase, undefined, previous)) selected.add(id);
    return { selected, reason: "validated affected task query" };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`Local affected selection: ${reason}; selecting every project`);
    return { selected: new Set(projectTasks.values()), reason };
  }
}
// Local selection compares the working tree (tracked edits and untracked files) with the merge base.
// Only new package/turbo files select everything. The CI path in select() keeps refusing dirty checkouts.
function localSelection(baseRef: string | undefined) {
  const baseCommit = baseRef ? command(["git", "rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`]).trim() : defaultBranch();
  const mergeBase = command(["git", "merge-base", baseCommit, "HEAD"]).trim();
  const { current, previous, structural } = workingTreeChanges(mergeBase);
  const hashes = new Map<string, string>();
  const { selected, reason } = localTasks(mergeBase, current, previous, structural, hashes);
  if (!hashes.size && selected.size) {
    const dry = JSON.parse(command(["bunx", "--no-install", "turbo", "run", ...taskNames, "--dry=json"]));
    for (const task of dry.tasks) if (typeof task.taskId === "string" && typeof task.hash === "string") hashes.set(task.taskId, task.hash);
  }
  const projects = selectableProjects.filter((project) => selected.has(projectTasks.get(project)!)).map((project) => {
    const task = projectTasks.get(project)!;
    const hash = hashes.get(task);
    if (!hash) throw new Error(`missing Turbo task hash: ${task}`);
    return { project, task, hash };
  });
  return { mode: "local" as const, reason, base: baseCommit, mergeBase, changed: current.length, projects };
}

try {
  validateProjects();
  const args = process.argv.slice(2);
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i]?.startsWith("--") || args[i + 1] === undefined || args[i + 1]?.startsWith("--") || options.has(args[i])) throw new Error("Expected --mode <full|affected|local> [--base <ref> --head <ref>]");
    options.set(args[i]!, args[i + 1]!);
  }
  if ([...options.keys()].some((key) => !["--mode", "--base", "--head", "--scope"].includes(key))) throw new Error("Unknown selector option");
  const mode = options.get("--mode");
  if (mode !== "full" && mode !== "affected" && mode !== "local") throw new Error("Invalid selector mode");
  const scope = options.get("--scope") ?? "all";
  if (scope !== "all" && scope !== "pr" && scope !== "non-pr") throw new Error("Invalid verification scope");
  const checkout = command(["git", "rev-parse", "--verify", "HEAD"]).trim();
  if (mode === "local") {
    if (options.has("--head") || options.has("--scope")) throw new Error("Local mode compares the working tree and takes only --base");
    console.log(JSON.stringify(localSelection(options.get("--base"))));
    process.exit(0);
  }
  const result = mode === "full" ? plan("full", "full mode requested", mapped, scope, checkout) :
    select(options.get("--base"), options.get("--head"), checkout, scope);
  const output = process.env.GITHUB_OUTPUT;
  if (output) writeFileSync(output, `plan=${JSON.stringify(result)}\n`, { flag: "a" });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
