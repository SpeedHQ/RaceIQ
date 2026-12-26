import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve } from "node:path";
import { remoteFixturePaths } from "./remote-fixtures";

// Loaded by the root test preload and by the pre-install seed key: Bun and Node built-ins only.

export interface ImportGraph {
  /** repo-relative posix path -> resolved repo-relative posix import targets (runtime imports only) */
  edges: Map<string, string[]>;
  /** repo-relative posix path -> specifiers that could not be resolved */
  unresolved: Map<string, string[]>;
  /** repo-relative posix path -> bare npm package names imported (workspace packages and builtins excluded) */
  packages: Map<string, string[]>;
}

export interface Workspace {
  name: string;
  dir: string;
  exports: unknown;
}

export const SOURCE_EXTENSIONS = /\.(ts|tsx|mts)$/;
const REFERENCE_SOURCE_EXTENSIONS = /\.(ts|tsx|js|mjs)$/;
const FILE_EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".json", "/index.ts", "/index.tsx"];
const CONDITIONS = ["bun", "import", "default", "types"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist"]);
const PARAGLIDE = /(^|\/)paraglide(\/|$)/;
const CLIENT_SOURCE = "apps/client/src";

const BUILTIN_MODULES = new Set(builtinModules);
export const BUN_PACKAGES = new Set(["bun", "bun-types", "@types/bun"]);
const NPM_SPECIFIER = /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+(\/|$)/i;

function isFile(root: string, path: string): boolean {
  try {
    return statSync(resolve(root, path)).isFile();
  } catch {
    return false;
  }
}

export function resolveFile(root: string, base: string): string | undefined {
  if (base === ".." || base.startsWith("../")) return undefined;
  const candidates = FILE_EXTENSIONS.map((extension) => `${base}${extension}`);
  const jsMatch = /\.(m?js|jsx)$/.exec(base);
  if (jsMatch) {
    const stem = base.slice(0, -jsMatch[0].length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`);
  }
  return candidates.find((candidate) => isFile(root, candidate));
}

const STRING_LITERAL = /(["'`])([^"'`\r\n]{1,300})\1/g;

function existingSourceReference(root: string, candidate: string): string | undefined {
  const normalized = posix.normalize(candidate);
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) return undefined;
  if (!REFERENCE_SOURCE_EXTENSIONS.test(normalized)) return undefined;
  return isFile(root, normalized) ? normalized : undefined;
}

function isReferenceCandidate(bare: string): boolean {
  return Boolean(bare) && !bare.includes("\\") && !bare.includes("${") && !/\s/.test(bare);
}

function addRelativeReference(root: string, file: string, bare: string, targets: Set<string>): void {
  const relative = existingSourceReference(root, posix.join(posix.dirname(file), bare));
  if (relative) targets.add(relative);
  if (!bare.startsWith("./")) return;
  const repoRelative = bare.slice(2);
  if (!repoRelative.startsWith("apps/") && !repoRelative.startsWith("packages/")) return;
  const fromRoot = existingSourceReference(root, repoRelative);
  if (fromRoot) targets.add(fromRoot);
}

function addRootReference(root: string, bare: string, targets: Set<string>): void {
  const fromRoot = existingSourceReference(root, bare);
  if (fromRoot) targets.add(fromRoot);
}

function addReferenceTargets(root: string, file: string, raw: string, targets: Set<string>): void {
  const bare = raw.split(/[?#]/)[0]!.trim();
  if (!isReferenceCandidate(bare)) return;
  if (bare.startsWith("./") || bare.startsWith("../")) {
    addRelativeReference(root, file, bare, targets);
    return;
  }
  if (bare.startsWith("apps/") || bare.startsWith("packages/")) addRootReference(root, bare, targets);
}

export function loadWorkspaces(root: string): Workspace[] {
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    workspaces?: string[] | { packages?: string[] };
  };
  const patterns = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages ?? [];
  const workspaces = new Map<string, Workspace>();
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) continue;
    for (const manifestPath of new Bun.Glob(`${pattern.replaceAll("\\", "/")}/package.json`).scanSync({ cwd: root, onlyFiles: true })) {
      const normalized = manifestPath.replaceAll("\\", "/");
      const dir = normalized.slice(0, -"/package.json".length);
      const parsed = JSON.parse(readFileSync(resolve(root, normalized), "utf8")) as { name?: string; exports?: unknown };
      if (parsed.name) workspaces.set(dir, { name: parsed.name, dir, exports: parsed.exports });
    }
  }
  return [...workspaces.values()];
}

function resolveExportTarget(target: unknown, captured: string | undefined): string | undefined {
  if (typeof target === "string") return replaceExportStar(target, captured);
  if (Array.isArray(target)) return firstResolvedExport(target, captured);
  if (target && typeof target === "object") return resolveConditionalExport(target as Record<string, unknown>, captured);
  return undefined;
}

function replaceExportStar(target: string, captured: string | undefined): string {
  return captured === undefined ? target : target.replaceAll("*", captured);
}

function firstResolvedExport(targets: unknown[], captured: string | undefined): string | undefined {
  for (const entry of targets) {
    const found = resolveExportTarget(entry, captured);
    if (found) return found;
  }
  return undefined;
}

function resolveConditionalExport(conditions: Record<string, unknown>, captured: string | undefined): string | undefined {
  for (const condition of CONDITIONS) {
    if (!(condition in conditions)) continue;
    const found = resolveExportTarget(conditions[condition], captured);
    if (found) return found;
  }
  return undefined;
}

interface StarExportMatch {
  prefix: number;
  captured: string;
  target: unknown;
}

function matchStarExport(key: string, target: unknown, subpath: string): StarExportMatch | undefined {
  const star = key.indexOf("*");
  if (star < 0) return undefined;
  const prefix = key.slice(0, star);
  const suffix = key.slice(star + 1);
  if (subpath.length < key.length - 1 || !subpath.startsWith(prefix) || !subpath.endsWith(suffix)) return undefined;
  return { prefix: prefix.length, captured: subpath.slice(prefix.length, subpath.length - suffix.length), target };
}

export function exportMap(exports: unknown): Record<string, unknown> {
  const isMap = exports && typeof exports === "object" && !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."));
  return isMap ? (exports as Record<string, unknown>) : { ".": exports };
}

function resolveExports(exports: unknown, subpath: string): string | undefined {
  const map = exportMap(exports);
  if (subpath in map) return resolveExportTarget(map[subpath], undefined);
  let best: StarExportMatch | undefined;
  for (const [key, target] of Object.entries(map)) {
    const match = matchStarExport(key, target, subpath);
    if (match && (!best || match.prefix > best.prefix)) best = match;
  }
  return best ? resolveExportTarget(best.target, best.captured) : undefined;
}

function packageNameOf(specifier: string): string {
  const segments = specifier.split("/");
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0]!;
}

/** `undefined`: not a workspace package (ignore); `null`: workspace package but unresolvable. */
export function resolveWorkspaceSpecifier(root: string, workspaces: Workspace[], specifier: string): string | null | undefined {
  const name = packageNameOf(specifier);
  const workspace = workspaces.find((candidate) => candidate.name === name);
  if (!workspace) return undefined;
  const subpath = specifier.length === name.length ? "." : `.${specifier.slice(name.length)}`;
  const target = workspace.exports === undefined
    ? subpath
    : resolveExports(workspace.exports, subpath);
  if (target === undefined) return null;
  const base = posix.normalize(posix.join(workspace.dir, target));
  return resolveFile(root, base) ?? null;
}

function walk(root: string, directory: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(resolve(root, directory), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) walk(root, `${directory}/${entry.name}`, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name) && !/\.d\.m?ts$/.test(entry.name)) {
      out.push(`${directory}/${entry.name}`);
    }
  }
}

type SpecifierResult =
  | { kind: "ignored" }
  | { kind: "file"; target: string }
  | { kind: "package"; name: string | undefined }
  | { kind: "missing"; specifier: string };

function stripShebang(text: string): string {
  if (!text.startsWith("#!")) return text;
  const newline = text.indexOf("\n");
  return newline < 0 ? "" : text.slice(newline + 1);
}

function isIgnoredSpecifier(specifier: string): boolean {
  return specifier.startsWith("node:") || specifier.startsWith("bun:") || specifier.startsWith("#");
}

function resolveSpecifierTarget(
  root: string,
  workspaces: Workspace[],
  file: string,
  specifier: string,
  bare: string,
): string | null | undefined {
  if (specifier.startsWith(".")) return resolveFile(root, posix.normalize(posix.join(posix.dirname(file), bare))) ?? null;
  if (specifier.startsWith("@/")) return resolveFile(root, `${CLIENT_SOURCE}/${bare.slice(2)}`) ?? null;
  return resolveWorkspaceSpecifier(root, workspaces, specifier);
}

function resolveSpecifier(root: string, workspaces: Workspace[], file: string, specifier: string): SpecifierResult {
  if (isIgnoredSpecifier(specifier)) return { kind: "ignored" };
  const bare = specifier.split("?")[0]!;
  const target = resolveSpecifierTarget(root, workspaces, file, specifier, bare);
  if (typeof target === "string") return { kind: "file", target };
  if (target === null) return PARAGLIDE.test(specifier) ? { kind: "ignored" } : { kind: "missing", specifier };
  const name = packageNameOf(bare);
  const isPackage = NPM_SPECIFIER.test(bare) && !BUILTIN_MODULES.has(name) && !BUN_PACKAGES.has(name);
  return { kind: "package", name: isPackage ? name : undefined };
}

function addSpecifierResult(
  result: SpecifierResult,
  targets: Set<string>,
  packages: Set<string>,
  missing: string[],
): void {
  if (result.kind === "file") targets.add(result.target);
  else if (result.kind === "missing") missing.push(result.specifier);
  else if (result.kind === "package" && result.name) packages.add(result.name);
}

function scanFileImports(
  file: string,
  source: string,
  tsx: Bun.Transpiler,
  ts: Bun.Transpiler,
): Array<{ path: string; kind: string }> | undefined {
  try {
    return (file.endsWith(".tsx") ? tsx : ts).scanImports(source);
  } catch {
    return undefined;
  }
}

export interface FileImports {
  targets: Set<string>;
  packages: Set<string>;
  missing: string[];
}

// Tests that spawn `bun run <name>` depend on the script's entry files, not on any import.
const RUN_SCRIPT = /(?:^|\s)run\s+([\w:.@/-]+)/g;
const RUN_SCRIPT_ARGS = /["'`]run["'`]\s*,\s*["'`]([\w:.@/-]+)["'`]/g;

type ScriptResolver = (scope: string, name: string) => string[];

function scriptResolver(root: string, workspaces: Workspace[]): ScriptResolver {
  const scopes = new Map<string, Record<string, string>>();
  for (const dir of ["", ...workspaces.map((workspace) => workspace.dir)]) {
    const { scripts } = JSON.parse(readFileSync(resolve(root, dir, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    if (scripts) scopes.set(dir, scripts);
  }
  const cache = new Map<string, string[]>();
  const entries = (scope: string, name: string, seen: Set<string>): string[] => {
    for (const owner of scope ? [scope, ""] : [""]) {
      const command = scopes.get(owner)?.[name];
      if (command === undefined) continue;
      const key = `${owner}\0${name}`;
      const cached = cache.get(key);
      if (cached) return cached;
      if (seen.has(key)) return [];
      seen.add(key);
      const files = command.split(/\s+/).flatMap((token) => existingSourceReference(root, posix.join(owner, token)) ?? []);
      for (const [, nested] of command.matchAll(RUN_SCRIPT)) files.push(...entries(owner, nested!, seen));
      cache.set(key, files);
      return files;
    }
    return [];
  };
  return (scope, name) => entries(scope, name, new Set());
}

function analyzeFileImports(
  root: string,
  workspaces: Workspace[],
  scripts: ScriptResolver,
  file: string,
  source: string,
  imports: Array<{ path: string; kind: string }>,
): FileImports {
  const targets = new Set<string>();
  const packages = new Set<string>();
  const missing: string[] = [];
  for (const { path: specifier, kind } of imports) {
    if (kind === "import-rule" || kind === "url-token") continue;
    addSpecifierResult(resolveSpecifier(root, workspaces, file, specifier), targets, packages, missing);
  }
  const scope = workspaceOf(workspaces, file) ?? "";
  const addScript = (name: string) => {
    for (const entry of scripts(scope, name)) targets.add(entry);
  };
  for (const match of source.matchAll(STRING_LITERAL)) {
    const text = match[2]!;
    addReferenceTargets(root, file, text, targets);
    if (text.includes(":") && !/\s/.test(text)) addScript(text);
    for (const [, name] of text.matchAll(RUN_SCRIPT)) addScript(name!);
  }
  for (const [, name] of source.matchAll(RUN_SCRIPT_ARGS)) addScript(name!);
  return { targets, packages, missing };
}


export function workspaceOf(workspaces: Workspace[], path: string): string | undefined {
  let best: string | undefined;
  for (const { dir } of workspaces) {
    if (path.startsWith(`${dir}/`) && (!best || dir.length > best.length)) best = dir;
  }
  return best;
}

/** Scans one repo-relative source file; `undefined` when it cannot be parsed. */
export function createImportScanner(root: string): (file: string) => FileImports | undefined {
  const workspaces = loadWorkspaces(root);
  const scripts = scriptResolver(root, workspaces);
  const tsx = new Bun.Transpiler({ loader: "tsx" });
  const ts = new Bun.Transpiler({ loader: "ts" });
  return (file) => {
    const source = stripShebang(readFileSync(resolve(root, file), "utf8"));
    const imports = scanFileImports(file, source, tsx, ts);
    return imports && analyzeFileImports(root, workspaces, scripts, file, source, imports);
  };
}

export function buildImportGraph(root: string): ImportGraph {
  const scan = createImportScanner(root);
  const files: string[] = [];
  for (const top of ["apps", "packages"]) walk(root, top, files);
  const edges = new Map<string, string[]>();
  const unresolved = new Map<string, string[]>();
  const packages = new Map<string, string[]>();
  for (const file of files) {
    const result = scan(file);
    if (!result) {
      unresolved.set(file, ["<unparseable source>"]);
      edges.set(file, []);
      continue;
    }
    edges.set(file, [...result.targets]);
    if (result.packages.size > 0) packages.set(file, [...result.packages]);
    if (result.missing.length > 0) unresolved.set(file, result.missing);
  }
  return { edges, unresolved, packages };
}

const TEST_SIDE = /(^|\/)(test|tests|e2e|e2e-support|test-support|benchmarks)\//;
const TEST_FILE = /\.(test|spec|bench)\.tsx?$/;

/** These name recordings without reading them. */
const MENTION_ONLY = new Set([
  "packages/test-support/src/data/fixture-paths.ts",
  "packages/test-support/src/data/fixture-needs.ts",
  "packages/test-support/test/integration/tooling/remote-fixtures.test.ts",
  "packages/test-support/test/integration/tooling/recording-fixture-policy.test.ts",
  "packages/e2e-support/test/integration/tooling/seeded-capture-path.test.ts",
  "packages/tooling/test/selection/integration/affected-verification.test.ts",
  // Only callers of copyAcEvoTouristCapture read the Tourist parts; they are declared below.
  "apps/backend/test/support/seed-capture.ts",
]);

const OPPONENT_COLD_LOAD = ["lmu-2026-09-22T21-18-23-218Z"];
const TOURIST_CAPTURE = ["ac-evo-tourist-2026-10-10"];
const ENGINEER_PRESETS = [
  "fm-2023-2026-09-21T02-02-34-009Z",
  "iracing-daytona-am-vantage-gt3-pit",
  "ams2-race-pit-stop",
  "f1-2025-2026-04-09T21-34-10-190Z",
  "acc-2026-04-23T16-42-16-158Z",
  "session-ac-evo-mid-2026-04-21T20-24-34-810Z",
  "lmu-2026-09-19T20-09-44-686Z",
];
const ENGINEER_MOMENTS = [
  "car-ahead-braking-earlier-196-201",
  "car-ahead-braking-earlier-334-341",
  "car-alongside-416-426",
  "cars-battling-ahead-300-350",
  "closing-on-car-ahead-424-458",
  "crash-ahead-478-492",
  "front-damage-272-278",
  "fuel-to-finish-1300-1306",
  "fuel-to-finish-1434-1440",
  "heavy-traffic-314-318",
  "practice-lap-position-401-407",
  "practice-lap-position-411-414",
  "practice-lap-position-415-421",
  "lap-one-overtake-228-229.9",
  "lap-one-overtake-232-233",
  "lap-one-overtake-284-296",
  "multi-car-crash-ahead-868-892",
  "normal-pace-first-pass-47-53",
  "pace-on-invalid-laps-202-205",
  "pace-on-invalid-laps-292-293.6",
  "pace-on-invalid-laps-296-297",
  "pace-on-invalid-laps-364-368",
  "pace-on-invalid-laps-434-435.5",
  "pace-on-invalid-laps-438-439",
  "pace-on-invalid-laps-504-508",
  "pass-for-third-1230-1240",
  "paused-position-updates-181-187",
  "places-gained-in-garage-48-58",
  "race-finish-1347-1351",
  "race-finish-1399-1402.5",
  "race-finish-1402.7-1405",
  "race-finish-1538.5-1544.871",
  "risky-car-ahead-431-435",
  "risky-car-ahead-576-580",
  "risky-car-ahead-714-722",
  "risky-car-behind-1204-1211",
  "risky-car-behind-909-914",
  "risky-car-behind-952-957",
  "spun-car-ahead-157-163",
  "stopped-car-ahead-579-585",
  "time-up-one-more-lap-178-183",
  "time-up-one-more-lap-210-215",
  "time-up-one-more-lap-285-288.7",
  "time-up-one-more-lap-288.95-291",
  "time-up-one-more-lap-384-387",
  "time-up-one-more-lap-396-399.931",
  "track-cut-282-288",
];

/**
 * Consumers that read fixtures they never name: through a shared list, a preset
 * table or a directory scan. A new one must be added here.
 */
const DECLARED: Record<string, string[]> = {
  "apps/backend/test/integration/db/database-path.test.ts": ["ams2-race-pit-stop"],
  "apps/backend/test/integration/tooling/dev-model-routes.test.ts": ["aston_martin_vantage_gt3", "f1_2025_mclaren_mcl39"],
  "packages/game-ams2/test/recording/recordings.test.ts": ["ams2-weekend-sparse-qualifying", "ams2-qualifying", "ams2-time-trial", "ams2-race-pit-stop"],
  "apps/backend/test/integration/session-capture/historical-reconciliation.test.ts": [
    ...TOURIST_CAPTURE,
    "acc-2026-04-23T16-42-16-158Z",
    "session-ac-evo-mid-2026-04-21T20-24-34-810Z",
  ],
  "apps/backend/test/integration/session-capture/raw-binary-storage.test.ts": TOURIST_CAPTURE,
  "packages/game-lmu/test/recording/recordings/lmu-live-recording-fixture.test.ts": OPPONENT_COLD_LOAD,
  "packages/game-lmu/test/e2e/browser/compare/lmu-opponent-cold-load.spec.ts": OPPONENT_COLD_LOAD,
  "packages/game-lmu/test/support/opponent-cold-load-server.ts": OPPONENT_COLD_LOAD,
  "packages/live-engineer-replay-tests/test/integration/callout-baselines.test.ts": ENGINEER_PRESETS,
  "packages/live-engineer-replay-tests/test/integration/moments.test.ts": ENGINEER_MOMENTS,
  "packages/live-engineer-replay-tests/test/integration/race-events-independence.test.ts": ENGINEER_MOMENTS,
  "apps/backend/test/integration/routes/engineer-recording-presets.test.ts": ENGINEER_PRESETS,
  "apps/backend/test/benchmarks/race-engineer-trigger-catalog.bench.ts": ENGINEER_PRESETS,
};

const fixtureStem = (path: string): string =>
  posix.basename(path).replace(/\.(bin\.gz|capture\.gz|riqdump\.gz|ibt|zip|glb|mp4|webm)(\.part\d+)?$/, "");

export interface FixtureNeeds {
  /** Remote fixtures the files read. */
  needed: Set<string>;
  /** Subset that no file downloads by itself with `pullRemoteFixtures`. */
  external: Set<string>;
}

/**
 * Remote fixtures needed by test files: names found in the files and in the test
 * helpers they import, by full path, file name, stem or recording directory.
 */
export function createFixtureNeeds(root: string): (files: Iterable<string>) => FixtureNeeds {
  const paths = remoteFixturePaths(root);
  if (paths.length === 0) return () => ({ needed: new Set(), external: new Set() });
  const matchers = paths.map((path) => ({
    path,
    stem: fixtureStem(path),
    pattern: new RegExp(`(?<![A-Za-z0-9_])${fixtureStem(path)}(?![A-Za-z0-9_-])`),
  }));
  const scan = createImportScanner(root);
  const cache = new Map<string, { targets: string[]; named: string[]; selfPulls: boolean }>();
  const visit = (file: string) => {
    let entry = cache.get(file);
    if (entry) return entry;
    const source = readFileSync(resolve(root, file), "utf8");
    const declared = DECLARED[file] ?? [];
    const named = MENTION_ONLY.has(file) || !(TEST_SIDE.test(file) || TEST_FILE.test(file))
      ? []
      : matchers.filter(({ stem, pattern }) => declared.includes(stem) || pattern.test(source)).map(({ path }) => path);
    const targets = MENTION_ONLY.has(file) ? [] : [...(scan(file)?.targets ?? [])].filter((target) => TEST_SIDE.test(target) && !TEST_FILE.test(target) && /\.tsx?$/.test(target));
    entry = { targets, named, selfPulls: source.includes("pullRemoteFixtures(") };
    cache.set(file, entry);
    return entry;
  };
  return (files) => {
    const needed = new Set<string>();
    const external = new Set<string>();
    const queue = [...files];
    const seen = new Set(queue);
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      const { targets, named, selfPulls } = visit(file);
      for (const path of named) {
        needed.add(path);
        if (!selfPulls) external.add(path);
      }
      for (const target of targets) {
        if (seen.has(target)) continue;
        seen.add(target);
        queue.push(target);
      }
    }
    return { needed, external };
  };
}
