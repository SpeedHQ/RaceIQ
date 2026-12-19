import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve } from "node:path";
import { discoverTestOwners, ownerTestRoot, readSuiteFiles, SUITES, type Suite, type TestOwner } from "./owners";

interface ImportGraph {
  /** repo-relative posix path -> resolved repo-relative posix import targets (runtime imports only) */
  edges: Map<string, string[]>;
  /** repo-relative posix path -> specifiers that could not be resolved */
  unresolved: Map<string, string[]>;
  /** repo-relative posix path -> bare npm package names imported (workspace packages and builtins excluded) */
  packages: Map<string, string[]>;
}

export type OwnerSelection = { mode: "all"; reason: string } | { mode: "files"; files: string[] };

export interface SelectionPlan {
  /** absent owner/suite => run nothing from file-level perspective is NOT allowed; absent means "all" */
  owners: Record<string, Partial<Record<"unit" | "tooling" | "integration" | "e2e", OwnerSelection>>>;
  /** set when file-level selection is disabled globally; consumers must run full owners */
  disabled?: string;
}

interface Workspace {
  name: string;
  dir: string;
  exports: unknown;
}

const SOURCE_EXTENSIONS = /\.(ts|tsx|mts)$/;
const REFERENCE_SOURCE_EXTENSIONS = /\.(ts|tsx|js|mjs)$/;
const FILE_EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".json", "/index.ts", "/index.tsx"];
const CONDITIONS = ["bun", "import", "default", "types"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist"]);
const PARAGLIDE = /(^|\/)paraglide(\/|$)/;
const CLIENT_SOURCE = "apps/client/src";

const BUILTIN_MODULES = new Set(builtinModules);
const BUN_PACKAGES = new Set(["bun", "bun-types", "@types/bun"]);
const NPM_SPECIFIER = /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+(\/|$)/i;

const TEST_RUNNER_INPUTS = new Set(
  ["run-suite", "run-turbo", "owners", "check-shards", "turbo-inputs", "import-graph"].map((name) => `packages/tooling/test/${name}.ts`),
);
const GLOBAL_INPUTS = new Set(["tsconfig.base.json", ...TEST_RUNNER_INPUTS]);

function isFile(root: string, path: string): boolean {
  try {
    return statSync(resolve(root, path)).isFile();
  } catch {
    return false;
  }
}

function resolveFile(root: string, base: string): string | undefined {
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

function loadWorkspaces(root: string): Workspace[] {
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
function resolveWorkspaceSpecifier(root: string, workspaces: Workspace[], specifier: string): string | null | undefined {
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

interface FileImports {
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

export function buildImportGraph(root: string): ImportGraph {
  const workspaces = loadWorkspaces(root);
  const scripts = scriptResolver(root, workspaces);
  const files: string[] = [];
  for (const top of ["apps", "packages"]) walk(root, top, files);
  const tsx = new Bun.Transpiler({ loader: "tsx" });
  const ts = new Bun.Transpiler({ loader: "ts" });
  const edges = new Map<string, string[]>();
  const unresolved = new Map<string, string[]>();
  const packages = new Map<string, string[]>();
  for (const file of files) {
    const source = stripShebang(readFileSync(resolve(root, file), "utf8"));
    const imports = scanFileImports(file, source, tsx, ts);
    if (!imports) {
      unresolved.set(file, ["<unparseable source>"]);
      edges.set(file, []);
      continue;
    }
    const result = analyzeFileImports(root, workspaces, scripts, file, source, imports);
    edges.set(file, [...result.targets]);
    if (result.packages.size > 0) packages.set(file, [...result.packages]);
    if (result.missing.length > 0) unresolved.set(file, result.missing);
  }
  return { edges, unresolved, packages };
}

function closureOf(graph: ImportGraph, roots: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...roots];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    for (const target of graph.edges.get(next) ?? []) if (!seen.has(target)) stack.push(target);
  }
  return seen;
}

function suiteBunfig(path: string): Suite | undefined {
  return SUITES.find((suite) => path === `bunfig.${suite}.toml`);
}

function isGlobalInput(path: string): boolean {
  if (suiteBunfig(path)) return false;
  return GLOBAL_INPUTS.has(path) || /(^|\/)bunfig[^/]*\.toml$/.test(path);
}

function readDisk(root: string, path: string): string | undefined {
  try {
    return readFileSync(resolve(root, path), "utf8");
  } catch {
    return undefined;
  }
}

function readQuotedSegment(text: string, start: number, out: string[]): number {
  out.push(text[start]!);
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index]!;
    out.push(char);
    if (char === "\\") {
      out.push(text[++index] ?? "");
      continue;
    }
    if (char === "\"") return index + 1;
  }
  return text.length;
}

function skipLineComment(text: string, start: number): number {
  let index = start + 2;
  while (index < text.length && text[index] !== "\n") index++;
  return index;
}

function skipBlockComment(text: string, start: number): number {
  const end = text.indexOf("*/", start + 2);
  return end < 0 ? text.length : end + 2;
}

function stripJsonComments(text: string): string {
  const out: string[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "\"") {
      index = readQuotedSegment(text, index, out);
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      index = skipLineComment(text, index);
      out.push("\n");
      index++;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index = skipBlockComment(text, index);
      continue;
    }
    out.push(char);
    index++;
  }
  return out.join("").replace(/,(\s*[}\]])/g, "$1");
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(stripJsonComments(text)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const TURBO_GLOBAL_KEYS = ["globalEnv", "globalPassThroughEnv", "globalDependencies", "envMode", "extends"];
const TURBO_TEST_TASK = /^(.*#)?test/;
const TURBO_INERT_TASK_KEYS = new Set(["inputs", "outputs", "cache", "outputLogs", "persistent", "interactive"]);

function behaviorRelevant(task: unknown): unknown {
  if (!task || typeof task !== "object" || Array.isArray(task)) return task;
  return Object.fromEntries(Object.entries(task).filter(([key]) => !TURBO_INERT_TASK_KEYS.has(key)));
}

function turboGlobalsDiffer(a: Record<string, unknown>, b: Record<string, unknown>, includeGlobals: boolean): boolean {
  return includeGlobals && TURBO_GLOBAL_KEYS.some((key) => !sameJson(a[key], b[key]));
}

function turboTestSectionsDiffer(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  for (const section of ["tasks", "pipeline"]) {
    const x = (a[section] ?? {}) as Record<string, unknown>;
    const y = (b[section] ?? {}) as Record<string, unknown>;
    for (const task of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (TURBO_TEST_TASK.test(task) && !sameJson(behaviorRelevant(x[task]), behaviorRelevant(y[task]))) return true;
    }
  }
  return false;
}

function turboTestConfigChanged(before: string | undefined, after: string | undefined, includeGlobals: boolean): boolean {
  if (before === undefined || after === undefined) return true;
  const a = parseJsonObject(before);
  const b = parseJsonObject(after);
  if (!a || !b) return true;
  if (turboGlobalsDiffer(a, b, includeGlobals)) return true;
  return turboTestSectionsDiffer(a, b);
}

/** `undefined`: unparseable. */
function changedEnvKeys(before: string, after: string): Set<string> | undefined {
  const parse = (text: string): Map<string, string> | undefined => {
    const entries = new Map<string, string>();
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim().replace(/^export\s+/, "");
      if (!line || line.startsWith("#")) continue;
      const equals = line.indexOf("=");
      if (equals <= 0) return undefined;
      entries.set(line.slice(0, equals).trim(), line.slice(equals + 1).trim());
    }
    return entries;
  };
  const a = parse(before);
  const b = parse(after);
  if (!a || !b) return undefined;
  const keys = new Set<string>();
  for (const key of new Set([...a.keys(), ...b.keys()])) if (a.get(key) !== b.get(key)) keys.add(key);
  return keys;
}

interface ManifestSelection {
  workspaces: Set<string>;
  packages: Set<string>;
  /** repo files whose dependents must rerun (export targets) */
  files: Set<string>;
  exportsChanged: boolean;
}

type ManifestImpact = "all" | ManifestSelection;

function exportMap(exports: unknown): Record<string, unknown> {
  const isMap = exports && typeof exports === "object" && !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."));
  return isMap ? (exports as Record<string, unknown>) : { ".": exports };
}

function exportTargets(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const entry of value) exportTargets(entry, out);
  else if (value && typeof value === "object") for (const entry of Object.values(value)) exportTargets(entry, out);
}

function collectExportFiles(
  root: string,
  dir: string,
  value: unknown,
  isNew: boolean,
  files: Set<string>,
): boolean {
  const targets: string[] = [];
  exportTargets(value, targets);
  for (const target of targets) {
    if (!target.startsWith("./")) return false;
    const found = resolveFile(root, posix.normalize(posix.join(dir, target)));
    if (found) files.add(found);
    else if (isNew) return false;
  }
  return true;
}

/** `undefined`: cannot be attributed to specific files. Deleted old targets are left to the unresolved-import rule. */
function exportsImpact(root: string, dir: string, before: unknown, after: unknown): Set<string> | undefined {
  if (before === undefined || after === undefined) return undefined;
  const a = exportMap(before);
  const b = exportMap(after);
  const files = new Set<string>();
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (sameJson(a[key], b[key])) continue;
    if (key.includes("*")) return undefined;
    if (!collectExportFiles(root, dir, a[key], false, files)) return undefined;
    if (!collectExportFiles(root, dir, b[key], true, files)) return undefined;
  }
  return files;
}

const MANIFEST_DEPENDENCY_GROUPS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const INERT_MANIFEST_FIELDS = new Set(["scripts", "description", "private", "version", "keywords", "license", "author", "repository", "homepage", "bugs"]);

interface ParsedManifests {
  a: Record<string, unknown>;
  b: Record<string, unknown>;
}

function parseManifests(before: string | undefined, after: string | undefined): ParsedManifests | undefined {
  if (before === undefined || after === undefined) return undefined;
  const a = parseJsonObject(before);
  const b = parseJsonObject(after);
  if (!a || !b) return undefined;
  return { a, b };
}

function manifestKeysToInspect(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => !INERT_MANIFEST_FIELDS.has(key) && !sameJson(a[key], b[key]),
  );
}

function applyDependencyChanges(
  x: unknown,
  y: unknown,
  workspaceDirs: Map<string, string>,
  workspaces: Set<string>,
  packages: Set<string>,
): boolean {
  if (typeof x !== "object" || typeof y !== "object" || Array.isArray(x) || Array.isArray(y)) return false;
  const beforeDeps = x as Record<string, unknown>;
  const afterDeps = y as Record<string, unknown>;
  for (const name of new Set([...Object.keys(beforeDeps), ...Object.keys(afterDeps)])) {
    if (beforeDeps[name] === afterDeps[name]) continue;
    if (BUN_PACKAGES.has(name)) return false;
    const dir = workspaceDirs.get(name);
    if (dir) workspaces.add(dir);
    else packages.add(name);
  }
  return true;
}

interface ManifestImpactContext {
  root: string;
  dir: string;
  workspaceDirs: Map<string, string>;
  files: Set<string>;
  workspaces: Set<string>;
  packages: Set<string>;
}

interface ManifestEntryResult {
  exportsChanged: boolean;
}

function applyManifestEntry(
  key: string,
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  ctx: ManifestImpactContext,
): ManifestEntryResult | "all" {
  if (key === "exports") {
    const targets = exportsImpact(ctx.root, ctx.dir, a.exports, b.exports);
    if (!targets) return "all";
    for (const file of targets) ctx.files.add(file);
    return { exportsChanged: true };
  }
  if (!MANIFEST_DEPENDENCY_GROUPS.includes(key)) return "all";
  const supported = applyDependencyChanges(
    a[key] ?? {},
    b[key] ?? {},
    ctx.workspaceDirs,
    ctx.workspaces,
    ctx.packages,
  );
  return supported ? { exportsChanged: false } : "all";
}

function manifestImpact(
  before: string | undefined,
  after: string | undefined,
  workspaceDirs: Map<string, string>,
  root: string,
  dir: string,
): ManifestImpact {
  const parsed = parseManifests(before, after);
  if (!parsed) return "all";
  const ctx: ManifestImpactContext = {
    root,
    dir,
    workspaceDirs,
    files: new Set<string>(),
    workspaces: new Set<string>(),
    packages: new Set<string>(),
  };
  let exportsChanged = false;
  for (const key of manifestKeysToInspect(parsed.a, parsed.b)) {
    const result = applyManifestEntry(key, parsed.a, parsed.b, ctx);
    if (result === "all") return "all";
    exportsChanged = exportsChanged || result.exportsChanged;
  }
  return { workspaces: ctx.workspaces, packages: ctx.packages, files: ctx.files, exportsChanged };
}

function isNonSource(path: string): boolean {
  return !SOURCE_EXTENSIONS.test(path) && !path.endsWith(".md");
}

function preloadRoots(root: string, workspaces: Workspace[], owner: TestOwner, suite: Suite): string[] | undefined {
  const roots: string[] = [];
  for (const specifier of [...owner.preloads.all, ...(suite === "unit" ? [] : owner.preloads.nonUnit)]) {
    if (specifier.startsWith("./")) {
      const found = resolveFile(root, posix.normalize(posix.join(owner.root, specifier)));
      if (!found) return undefined;
      roots.push(found);
    } else {
      const found = resolveWorkspaceSpecifier(root, workspaces, specifier);
      if (found === null) return undefined;
      if (found !== undefined) roots.push(found);
    }
  }
  return roots;
}

function workspaceOf(workspaces: Workspace[], path: string): string | undefined {
  let best: string | undefined;
  for (const { dir } of workspaces) {
    if (path.startsWith(`${dir}/`) && (!best || dir.length > best.length)) best = dir;
  }
  return best;
}

const DIRECTORY_SCAN = /readdirSync|readdir\(|new Bun\.Glob|Glob\(/;
const STRUCTURAL = /(^|\/)(package\.json|tsconfig[^/]*\.json|bunfig[^/]*\.toml)$/;

function manifestEntries(text: string): Set<string> {
  const entries = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith("#")) entries.add(line.replaceAll("\\", "/"));
  }
  return entries;
}

type LockImpact = { disabled: string } | { workspaces: Map<string, "all" | Set<string>>; packages: Set<string> };

interface LockFile {
  workspaces?: Record<string, Partial<Record<string, Record<string, string>>>>;
  packages?: Record<string, unknown[]>;
}

const LOCK_DEPENDENCY_GROUPS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const LOCK_PACKAGE_GROUPS = ["dependencies", "optionalDependencies", "peerDependencies"];

function parseLock(text: string): LockFile | undefined {
  try {
    return JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as LockFile;
  } catch {
    return undefined;
  }
}

function lockPackageName(key: string, entry: unknown[] | undefined): string {
  const id = entry?.[0];
  if (typeof id === "string") {
    const at = id.lastIndexOf("@");
    if (at > 0) return id.slice(0, at);
  }
  return key;
}

const LOCK_NPM_FAIL = "global input changed: bun.lock (npm packages)";

function lockPackagesSection(text: string): string {
  const start = text.search(/^  "packages": \{/m);
  return start < 0 ? text : text.slice(start).replaceAll("\r\n", "\n");
}

function addPackageDependents(
  name: string,
  deps: Record<string, unknown>,
  dependents: Map<string, Set<string>>,
): void {
  for (const group of LOCK_PACKAGE_GROUPS) {
    const records = (deps[group] ?? {}) as Record<string, unknown>;
    for (const dependency of Object.keys(records)) {
      const set = dependents.get(dependency) ?? new Set<string>();
      set.add(name);
      dependents.set(dependency, set);
    }
  }
}

function addLockDependents(lock: LockFile, dependents: Map<string, Set<string>>): void {
  for (const [key, entry] of Object.entries(lock.packages!)) {
    const deps = entry[2];
    if (!deps || typeof deps !== "object") continue;
    addPackageDependents(lockPackageName(key, entry), deps as Record<string, unknown>, dependents);
  }
}

function changedLockPackageNames(before: LockFile, after: LockFile): Set<string> {
  const changedNames = new Set<string>();
  const keys = new Set([...Object.keys(before.packages!), ...Object.keys(after.packages!)]);
  for (const key of keys) {
    if (JSON.stringify(before.packages![key]) !== JSON.stringify(after.packages![key])) {
      changedNames.add(lockPackageName(key, after.packages![key] ?? before.packages![key]));
    }
  }
  return changedNames;
}

function expandAffectedPackages(changedNames: Set<string>, dependents: Map<string, Set<string>>): Set<string> {
  const affected = new Set(changedNames);
  const queue = [...changedNames];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const parent of dependents.get(next) ?? []) {
      if (affected.has(parent)) continue;
      affected.add(parent);
      queue.push(parent);
    }
  }
  return affected;
}

function lockEntryDeclarations(entry: unknown): { record: Record<string, unknown>; rest: Record<string, unknown> } {
  const record = entry as Record<string, unknown>;
  const rest = Object.fromEntries(Object.entries(record).filter(([key]) => !LOCK_DEPENDENCY_GROUPS.includes(key)));
  return { record, rest };
}

function changedLockDependencyNames(
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
  affected: Set<string>,
): Set<string> {
  const names = new Set<string>();
  for (const group of LOCK_DEPENDENCY_GROUPS) {
    const x = (previous[group] ?? {}) as Record<string, unknown>;
    const y = (current[group] ?? {}) as Record<string, unknown>;
    for (const name of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (x[name] !== y[name] || affected.has(name)) names.add(name);
    }
  }
  return names;
}

function applyRootLockChange(
  names: Set<string>,
  affected: Set<string>,
  packages: Set<string>,
  touchesBun: boolean,
): string | undefined {
  if (touchesBun) return "global input changed: bun.lock (bun runtime or types)";
  if (names.size > 0) for (const name of affected) packages.add(name);
  for (const name of names) packages.add(name);
  return undefined;
}

function applyWorkspaceLockChange(
  dir: string,
  previousEntry: unknown,
  currentEntry: unknown,
  affected: Set<string>,
  packages: Set<string>,
  workspaces: Map<string, "all" | Set<string>>,
): string | undefined {
  if (!previousEntry || !currentEntry) {
    if (dir === "") return LOCK_NPM_FAIL;
    workspaces.set(dir, "all");
    return undefined;
  }
  const previous = lockEntryDeclarations(previousEntry);
  const current = lockEntryDeclarations(currentEntry);
  const names = changedLockDependencyNames(previous.record, current.record, affected);
  const touchesBun = [...names].some((name) => BUN_PACKAGES.has(name));
  if (dir === "") return applyRootLockChange(names, affected, packages, touchesBun);
  if (!sameJson(previous.rest, current.rest) || touchesBun) workspaces.set(dir, "all");
  else if (names.size > 0) workspaces.set(dir, names);
  return undefined;
}

type CompleteLock = LockFile & {
  workspaces: Record<string, Partial<Record<string, Record<string, string>>>>;
  packages: Record<string, unknown[]>;
};

function isCompleteLock(lock: LockFile | undefined): lock is CompleteLock {
  if (!lock) return false;
  return Boolean(lock.packages && lock.workspaces);
}

function lockImpact(beforeText: string, afterText: string): LockImpact {
  if (lockPackagesSection(beforeText) === lockPackagesSection(afterText)) {
    return { workspaces: new Map(), packages: new Set() };
  }
  const before = parseLock(beforeText);
  const after = parseLock(afterText);
  if (!isCompleteLock(before)) return { disabled: LOCK_NPM_FAIL };
  if (!isCompleteLock(after)) return { disabled: LOCK_NPM_FAIL };
  const dependents = new Map<string, Set<string>>();
  addLockDependents(before, dependents);
  addLockDependents(after, dependents);
  const affected = expandAffectedPackages(changedLockPackageNames(before, after), dependents);
  const workspaces = new Map<string, "all" | Set<string>>();
  const packages = new Set<string>();
  const dirs = new Set([...Object.keys(before.workspaces), ...Object.keys(after.workspaces)]);
  for (const dir of dirs) {
    const disabled = applyWorkspaceLockChange(
      dir,
      before.workspaces[dir],
      after.workspaces[dir],
      affected,
      packages,
      workspaces,
    );
    if (disabled) return { disabled };
  }
  return { workspaces, packages };
}

type OwnerSelections = Partial<Record<Suite, OwnerSelection>>;

interface SelectionContext {
  root: string;
  graph: ImportGraph;
  previousText?: (repoPath: string) => string | undefined;
  afterText: (repoPath: string) => string | undefined;
  workspaces: Workspace[];
  workspaceDirs: Map<string, string>;
  sourceFiles: string[];
  workspaceCache: Map<string, string | undefined>;
  texts: Map<string, string>;
  importersByPackage?: Map<string, string[]>;
  manifestCache: Map<string, ManifestImpact>;
  turboCache: Map<string, boolean>;
  referrerCache: Map<string, Set<string>>;
}

function workspaceFor(ctx: SelectionContext, file: string): string | undefined {
  if (!ctx.workspaceCache.has(file)) ctx.workspaceCache.set(file, workspaceOf(ctx.workspaces, file));
  return ctx.workspaceCache.get(file);
}

function readText(root: string, file: string): string {
  try {
    return readFileSync(resolve(root, file), "utf8");
  } catch {
    return "";
  }
}

function textOf(ctx: SelectionContext, file: string): string {
  let text = ctx.texts.get(file);
  if (text === undefined) {
    text = readText(ctx.root, file);
    ctx.texts.set(file, text);
  }
  return text;
}

function importersOf(ctx: SelectionContext, names: Iterable<string>): Set<string> {
  if (!ctx.importersByPackage) {
    const index = new Map<string, string[]>();
    for (const [file, imported] of ctx.graph.packages) {
      for (const name of imported) {
        const list = index.get(name);
        if (list) list.push(file);
        else index.set(name, [file]);
      }
    }
    ctx.importersByPackage = index;
  }
  const hits = new Set<string>();
  for (const name of names) {
    for (const file of ctx.importersByPackage.get(name) ?? []) hits.add(file);
  }
  return hits;
}

function manifestImpactOf(ctx: SelectionContext, file: string): ManifestImpact {
  let impact = ctx.manifestCache.get(file);
  if (!impact) {
    impact = manifestImpact(ctx.previousText?.(file), ctx.afterText(file), ctx.workspaceDirs, ctx.root, posix.dirname(file));
    ctx.manifestCache.set(file, impact);
  }
  return impact;
}

function packageTurboChanged(ctx: SelectionContext, file: string): boolean {
  let result = ctx.turboCache.get(file);
  if (result === undefined) {
    result = turboTestConfigChanged(ctx.previousText?.(file), ctx.afterText(file), true);
    ctx.turboCache.set(file, result);
  }
  return result;
}

function referrersOf(ctx: SelectionContext, file: string): Set<string> {
  const cached = ctx.referrerCache.get(file);
  if (cached) return cached;
  const hits = new Set<string>();
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const separator = `["'\`]?\\s*[,/\\\\]\\s*["'\`]?`;
  const basename = escape(posix.basename(file));
  const base = new RegExp(`(?<![\\w.-])${basename}(?![\\w-])`);
  const workspace = workspaceFor(ctx, file);
  const segments = posix.dirname(file).split("/").filter((segment) => segment !== ".");
  const from = workspace ? workspace.split("/").length : 0;
  // The workspace folder counts only as a path ("packages/x", "packages", "x"), never inside a scoped package name.
  const workspacePath = workspace ? `(?<![\\w@-])${workspace.split("/").map(escape).join(separator)}` : undefined;
  const ancestors = workspacePath ? [new RegExp(`${workspacePath}(?![\\w-])`)] : [];
  for (const name of segments.slice(from)) ancestors.push(new RegExp(`["'\`/\\\\]${escape(name)}["'\`/\\\\]`));
  const deeper = segments.slice(from).at(-1);
  const parentPath = deeper ? `(?<![\\w.-])${escape(deeper)}` : workspacePath;
  // Generic basenames (settings.json, index.ts) elsewhere usually name a different file; outside the
  // file's own workspace a basename only counts when joined to its own directory's name.
  const pathEnd = parentPath ? new RegExp(`${parentPath}${separator}${basename}(?![\\w-])`) : base;
  for (const source of ctx.sourceFiles) {
    const text = textOf(ctx, source);
    const named = (workspaceFor(ctx, source) === workspace ? base : pathEnd).test(text);
    if (named || (DIRECTORY_SCAN.test(text) && ancestors.some((pattern) => pattern.test(text)))) hits.add(source);
  }
  ctx.referrerCache.set(file, hits);
  return hits;
}

function createSelectionContext(
  root: string,
  graph: ImportGraph,
  previousText: ((repoPath: string) => string | undefined) | undefined,
  afterText: (repoPath: string) => string | undefined,
): SelectionContext {
  const workspaces = loadWorkspaces(root);
  return {
    root,
    graph,
    previousText,
    afterText,
    workspaces,
    workspaceDirs: new Map(workspaces.map((workspace) => [workspace.name, workspace.dir])),
    sourceFiles: [...graph.edges.keys()],
    workspaceCache: new Map(),
    texts: new Map(),
    manifestCache: new Map(),
    turboCache: new Map(),
    referrerCache: new Map(),
  };
}

function isToolingOrDocPath(path: string): boolean {
  return path.startsWith("packages/tooling/") || path.endsWith(".md") || path === "package.json" || path === "turbo.json";
}

function isToolingOnlyChange(changed: Set<string>): boolean {
  return [...changed].every(isToolingOrDocPath);
}

function globalInputDisabled(changed: Set<string>, toolingOnly: boolean): string | undefined {
  for (const file of changed) {
    if (!isGlobalInput(file)) continue;
    if (toolingOnly && TEST_RUNNER_INPUTS.has(file)) continue;
    return `global input changed: ${file}`;
  }
  return undefined;
}

function turboGlobalChanged(
  changed: Set<string>,
  previousText: ((repoPath: string) => string | undefined) | undefined,
  afterText: (repoPath: string) => string | undefined,
): boolean {
  if (!changed.has("turbo.json")) return false;
  return turboTestConfigChanged(previousText?.("turbo.json"), afterText("turbo.json"), true);
}

function changedBunfigSuites(changed: Set<string>): Set<Suite> {
  const suites = new Set<Suite>();
  for (const file of changed) {
    const suite = suiteBunfig(file);
    if (suite) suites.add(suite);
  }
  return suites;
}

interface EnvInput {
  disabled?: string;
  keys: Set<string>;
}

function envInput(
  changed: Set<string>,
  previousText: ((repoPath: string) => string | undefined) | undefined,
  afterText: (repoPath: string) => string | undefined,
): EnvInput {
  if (!changed.has(".env.development")) return { keys: new Set() };
  const before = previousText?.(".env.development");
  const after = afterText(".env.development");
  const keys = before === undefined || after === undefined ? undefined : changedEnvKeys(before, after);
  if (!keys) return { disabled: "global input changed: .env.development", keys: new Set() };
  return { keys };
}

interface LockInput {
  disabled?: string;
  workspaces: Map<string, "all" | Set<string>>;
  packages: Set<string>;
}

function lockInput(
  changed: Set<string>,
  previousText: ((repoPath: string) => string | undefined) | undefined,
  afterText: (repoPath: string) => string | undefined,
): LockInput {
  if (!changed.has("bun.lock")) return { workspaces: new Map(), packages: new Set() };
  const before = previousText?.("bun.lock");
  const after = afterText("bun.lock");
  if (before === undefined || after === undefined) {
    return { disabled: "global input changed: bun.lock", workspaces: new Map(), packages: new Set() };
  }
  const impact = lockImpact(before, after);
  if ("disabled" in impact) return { disabled: impact.disabled, workspaces: new Map(), packages: new Set() };
  return { workspaces: impact.workspaces, packages: impact.packages };
}

interface GlobalInputState {
  bunfigSuites: Set<Suite>;
  envKeys: Set<string>;
  lockWorkspaces: Map<string, "all" | Set<string>>;
  lockPackages: Set<string>;
}

function globalInputState(
  changed: Set<string>,
  toolingOnly: boolean,
  previousText: ((repoPath: string) => string | undefined) | undefined,
  afterText: (repoPath: string) => string | undefined,
): GlobalInputState | { disabled: string } {
  const globalFile = globalInputDisabled(changed, toolingOnly);
  if (globalFile) return { disabled: globalFile };
  if (turboGlobalChanged(changed, previousText, afterText)) return { disabled: "global input changed: turbo.json" };
  const env = envInput(changed, previousText, afterText);
  if (env.disabled) return { disabled: env.disabled };
  const lock = lockInput(changed, previousText, afterText);
  if (lock.disabled) return { disabled: lock.disabled };
  return {
    bunfigSuites: changedBunfigSuites(changed),
    envKeys: env.keys,
    lockWorkspaces: lock.workspaces,
    lockPackages: lock.packages,
  };
}

interface GraphEdges {
  importedTargets: Set<string>;
  dependentsOf: Map<string, string[]>;
}

function invertEdges(graph: ImportGraph): GraphEdges {
  const importedTargets = new Set<string>();
  const dependentsOf = new Map<string, string[]>();
  for (const [source, targets] of graph.edges) {
    for (const target of targets) {
      importedTargets.add(target);
      const list = dependentsOf.get(target);
      if (list) list.push(source);
      else dependentsOf.set(target, [source]);
    }
  }
  return { importedTargets, dependentsOf };
}

function transitiveDependents(changed: Set<string>, dependentsOf: Map<string, string[]>): Set<string> {
  const affected = new Set<string>();
  const pending = [...changed];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (affected.has(next)) continue;
    affected.add(next);
    for (const dependent of dependentsOf.get(next) ?? []) {
      if (!affected.has(dependent)) pending.push(dependent);
    }
  }
  return affected;
}

interface LockEntry {
  dir: string;
  all: boolean;
  workspaces: string[];
  importers: Set<string>;
}

function lockEntryFor(ctx: SelectionContext, dir: string, impact: "all" | Set<string>): LockEntry {
  if (impact === "all") return { dir, all: true, workspaces: [], importers: new Set() };
  const dependencyWorkspaces = [...impact].flatMap((name) => ctx.workspaceDirs.get(name) ?? []);
  const npm = [...impact].filter((name) => !ctx.workspaceDirs.has(name));
  return { dir, all: false, workspaces: dependencyWorkspaces, importers: importersOf(ctx, npm) };
}

function buildLockEntries(ctx: SelectionContext, lockWorkspaces: Map<string, "all" | Set<string>>): LockEntry[] {
  const entries: LockEntry[] = [];
  for (const [dir, impact] of lockWorkspaces) entries.push(lockEntryFor(ctx, dir, impact));
  return entries;
}

function isPackageTurbo(file: string): boolean {
  return file.endsWith("/turbo.json");
}

function isSuiteManifest(file: string): boolean {
  return SUITES.some((suite) => file.endsWith(`/${suite}-files.txt`));
}

function isCandidateNonSource(file: string): boolean {
  return isNonSource(file) || file.endsWith(".md");
}

function isReferencedNonSource(ctx: SelectionContext, file: string): boolean {
  return STRUCTURAL.test(file) || isPackageTurbo(file) || referrersOf(ctx, file).size > 0;
}

function changedNonSourceFiles(
  ctx: SelectionContext,
  changed: Set<string>,
  importedTargets: Set<string>,
): string[] {
  const result: string[] = [];
  for (const file of changed) {
    if (!isCandidateNonSource(file)) continue;
    if (importedTargets.has(file) || isSuiteManifest(file)) continue;
    if (isReferencedNonSource(ctx, file)) result.push(file);
  }
  return result;
}

function deletedTestStems(ctx: SelectionContext, changed: Set<string>): string[] {
  const stems: string[] = [];
  for (const file of changed) {
    if (!SOURCE_EXTENSIONS.test(file) || ctx.graph.edges.has(file) || existsSync(resolve(ctx.root, file))) continue;
    const stem = posix.basename(file).replace(SOURCE_EXTENSIONS, "");
    stems.push(stem === "index" ? posix.basename(posix.dirname(file)) : stem);
  }
  return stems;
}

function unresolvedMatchesStem(specifiers: string[], stem: string): boolean {
  return specifiers.some((specifier) => specifier === stem || specifier.endsWith(`/${stem}`) || specifier.includes(`/${stem}.`));
}

function deletedImportersOf(graph: ImportGraph, unresolvedFiles: string[], deletedStems: string[]): Set<string> {
  const hits = unresolvedFiles.filter((file) => {
    const specifiers = graph.unresolved.get(file)!;
    return deletedStems.some((stem) => unresolvedMatchesStem(specifiers, stem));
  });
  return new Set(hits);
}

function readOwnerSuites(root: string, owner: TestOwner): Array<{ suite: Suite; tests: string[] }> {
  const suites: Array<{ suite: Suite; tests: string[] }> = [];
  for (const suite of SUITES) {
    if (!existsSync(resolve(root, ownerTestRoot(owner), `${suite}-files.txt`))) continue;
    suites.push({ suite, tests: readSuiteFiles(root, owner, suite) });
  }
  return suites;
}

interface PreloadResult {
  preloads: Map<Suite, string[]>;
  failure?: string;
}

function ownerPreloads(
  root: string,
  workspaces: Workspace[],
  owner: TestOwner,
  suites: Array<{ suite: Suite; tests: string[] }>,
): PreloadResult {
  const preloads = new Map<Suite, string[]>();
  for (const { suite } of suites) {
    const roots = preloadRoots(root, workspaces, owner, suite);
    if (!roots) return { preloads, failure: `${owner.name}: preload could not be resolved` };
    preloads.set(suite, roots);
  }
  return { preloads };
}

interface OwnerSharedInputs {
  changed: Set<string>;
  affectedFiles: Set<string>;
  importedTargets: Set<string>;
  unresolvedFiles: string[];
  changedNonSource: string[];
  deletedImporters: Set<string>;
  lockEntries: LockEntry[];
  lockImporters: Set<string>;
  global: GlobalInputState;
  envReferrers?: Set<string>;
}

class OwnerPlanner {
  private readonly closureCache = new Map<string, Set<string>>();
  private readonly workspaceClosureCache = new Map<string, Set<string>>();
  private readonly affectedBySuite = new Map<Suite, string[]>();
  private readonly referenced = new Map<Suite, Set<string>>();
  private readonly manifestAll = new Map<Suite, string>();
  private readonly addedBySuite = new Map<Suite, string[]>();
  private ownerReason: string | undefined;
  private touchedWorkspaces: Set<string> | undefined;
  private fixtureTouched: boolean | undefined;
  private fixtureReferrers: string[] | undefined;

  constructor(
    private readonly ctx: SelectionContext,
    private readonly owner: TestOwner,
    private readonly inputs: OwnerSharedInputs,
    private readonly suites: Array<{ suite: Suite; tests: string[] }>,
    private readonly preloads: Map<Suite, string[]>,
  ) {}

  run(suiteSelection: OwnerSelections): void {
    this.initializeAffected();
    this.applyLockImpacts();
    this.applyNonSourceChanges();
    this.applyManifestChanges();
    const anyAffected = this.mergeAffected();
    for (const { suite, tests } of this.suites) this.finalizeSuite(suite, tests, anyAffected, suiteSelection);
  }

  private initializeAffected(): void {
    for (const { suite, tests } of this.suites) {
      const preloadFiles = this.preloads.get(suite) ?? [];
      const preloadHit = preloadFiles.some((file) => this.inputs.affectedFiles.has(file));
      this.affectedBySuite.set(suite, tests.filter((test) => preloadHit || this.inputs.affectedFiles.has(test)));
    }
  }

  private closureFor(suite: Suite, test: string): Set<string> {
    const key = `${suite}:${test}`;
    let closure = this.closureCache.get(key);
    if (!closure) {
      closure = closureOf(this.ctx.graph, [test, ...(this.preloads.get(suite) ?? [])]);
      this.closureCache.set(key, closure);
    }
    return closure;
  }

  private closureWorkspaces(suite: Suite, test: string): Set<string> {
    const key = `${suite}:${test}`;
    let workspaces = this.workspaceClosureCache.get(key);
    if (!workspaces) {
      workspaces = new Set<string>();
      for (const file of this.closureFor(suite, test)) {
        const workspace = workspaceFor(this.ctx, file);
        if (workspace) workspaces.add(workspace);
      }
      this.workspaceClosureCache.set(key, workspaces);
    }
    return workspaces;
  }

  private addReferenced(suite: Suite, test: string): void {
    let tests = this.referenced.get(suite);
    if (!tests) {
      tests = new Set<string>();
      this.referenced.set(suite, tests);
    }
    tests.add(test);
  }

  private selectByWorkspace(workspace: string): void {
    for (const { suite, tests } of this.suites) {
      for (const test of tests) {
        if (this.closureWorkspaces(suite, test).has(workspace)) this.addReferenced(suite, test);
      }
    }
  }

  private selectByReferrers(hits: Set<string>): void {
    if (hits.size === 0) return;
    for (const { suite, tests } of this.suites) {
      for (const test of tests) {
        if (this.reachesAny(suite, test, hits)) this.addReferenced(suite, test);
      }
    }
  }

  private reachesAny(suite: Suite, test: string, hits: Set<string>): boolean {
    const closure = this.closureFor(suite, test);
    for (const hit of hits) {
      if (closure.has(hit)) return true;
    }
    return false;
  }

  private applyLockImpacts(): void {
    if (this.inputs.global.lockWorkspaces.get(this.owner.root) === "all") {
      this.ownerReason = `bun.lock workspace entry changed for ${this.owner.root}`;
      return;
    }
    for (const entry of this.inputs.lockEntries) this.applyLockEntry(entry);
    this.selectByReferrers(this.inputs.lockImporters);
    this.selectByReferrers(this.inputs.deletedImporters);
    this.applyEnvReferrers();
  }

  private applyLockEntry(entry: LockEntry): void {
    if (entry.all) this.selectByWorkspace(entry.dir);
    for (const workspace of entry.workspaces) this.selectByWorkspace(workspace);
    this.selectByReferrers(entry.importers);
  }

  private applyEnvReferrers(): void {
    const keys = [...this.inputs.global.envKeys];
    if (keys.length === 0) return;
    if (!this.inputs.envReferrers) {
      this.inputs.envReferrers = new Set(
        this.ctx.sourceFiles.filter((source) => keys.some((key) => textOf(this.ctx, source).includes(key))),
      );
    }
    this.selectByReferrers(this.inputs.envReferrers);
  }

  private applyNonSourceChanges(): void {
    if (this.ownerReason) return;
    const relevant = this.inputs.changedNonSource.filter((file) => this.isRelevant(file));
    for (const file of relevant) {
      this.applyRelevantFile(file);
      if (this.ownerReason) break;
    }
  }

  private isRelevant(file: string): boolean {
    if (file.startsWith(`${this.owner.root}/`)) return true;
    if (this.workspaceIsTouched(file)) return true;
    return this.fixtureRelevant(file);
  }

  private workspaceIsTouched(file: string): boolean {
    const workspace = workspaceFor(this.ctx, file);
    if (workspace === undefined) return false;
    if (!this.touchedWorkspaces) this.touchedWorkspaces = this.collectTouchedWorkspaces();
    return this.touchedWorkspaces.has(workspace);
  }

  private collectTouchedWorkspaces(): Set<string> {
    const touched = new Set<string>();
    for (const { suite, tests } of this.suites) {
      for (const test of tests) {
        for (const workspace of this.closureWorkspaces(suite, test)) touched.add(workspace);
      }
    }
    return touched;
  }

  private fixtureRelevant(file: string): boolean {
    if (!file.startsWith("packages/test-fixtures/")) {
      if (!isPackageTurbo(file)) this.selectByReferrers(referrersOf(this.ctx, file));
      return false;
    }
    if (this.fixtureTouched === undefined) this.fixtureTouched = this.computeFixtureTouched();
    return this.fixtureTouched;
  }

  private computeFixtureTouched(): boolean {
    if (!this.fixtureReferrers) {
      this.fixtureReferrers = this.ctx.sourceFiles.filter((source) => textOf(this.ctx, source).includes("test-fixtures"));
    }
    for (const { suite, tests } of this.suites) {
      for (const test of tests) {
        const closure = this.closureFor(suite, test);
        if (this.fixtureReferrers.some((referrer) => closure.has(referrer))) return true;
      }
    }
    return false;
  }

  private applyRelevantFile(file: string): void {
    if (isPackageTurbo(file) && workspaceFor(this.ctx, file) === this.owner.root && packageTurboChanged(this.ctx, file)) {
      this.ownerReason = `test task config changed: ${file}`;
      return;
    }
    if (!STRUCTURAL.test(file)) {
      this.selectByReferrers(referrersOf(this.ctx, file));
      return;
    }
    this.applyStructuralFile(file);
  }

  private applyStructuralFile(file: string): void {
    const workspace = workspaceFor(this.ctx, file);
    if (posix.basename(file) === "package.json" && workspace !== undefined) {
      this.applyPackageManifest(file, workspace);
      return;
    }
    if (workspace === undefined || workspace === this.owner.root) {
      this.ownerReason = `non-TS file changed: ${file}`;
      return;
    }
    this.selectByWorkspace(workspace);
  }

  private applyPackageManifest(file: string, workspace: string): void {
    const impact = manifestImpactOf(this.ctx, file);
    if (impact === "all") {
      if (workspace === this.owner.root) {
        this.ownerReason = `non-TS file changed: ${file}`;
        return;
      }
      this.selectByWorkspace(workspace);
      return;
    }
    for (const dependency of impact.workspaces) this.selectByWorkspace(dependency);
    this.selectByReferrers(importersOf(this.ctx, impact.packages));
    this.selectByReferrers(impact.files);
    if (impact.exportsChanged) this.applyExportChanges(workspace);
  }

  private unresolvedImportsPackage(file: string, name: string): boolean {
    const specifiers = this.ctx.graph.unresolved.get(file)!;
    return specifiers.some((specifier) => specifier === name || specifier.startsWith(`${name}/`));
  }

  private applyExportChanges(workspace: string): void {
    const candidate = this.ctx.workspaces.find((entry) => entry.dir === workspace);
    if (!candidate) return;
    const hits = new Set(this.inputs.unresolvedFiles.filter((file) => this.unresolvedImportsPackage(file, candidate.name)));
    this.selectByReferrers(hits);
  }

  private applyManifestChanges(): void {
    for (const { suite, tests } of this.suites) {
      const manifest = `${ownerTestRoot(this.owner).replaceAll("\\", "/")}/${suite}-files.txt`;
      if (!this.inputs.changed.has(manifest)) continue;
      const previous = this.ctx.previousText?.(manifest);
      if (previous === undefined) {
        this.manifestAll.set(suite, manifest);
        continue;
      }
      const before = manifestEntries(previous);
      this.addedBySuite.set(suite, tests.filter((test) => !before.has(test)));
    }
  }

  private mergeAffected(): boolean {
    let anyAffected = false;
    for (const { suite } of this.suites) {
      const extra = [...(this.referenced.get(suite) ?? []), ...(this.addedBySuite.get(suite) ?? [])];
      const merged = [...new Set([...(this.affectedBySuite.get(suite) ?? []), ...extra])];
      this.affectedBySuite.set(suite, merged);
      if (merged.length > 0) anyAffected = true;
    }
    return anyAffected;
  }

  private finalizeSuite(
    suite: Suite,
    tests: string[],
    anyAffected: boolean,
    suiteSelection: OwnerSelections,
  ): void {
    const manifest = this.manifestAll.get(suite);
    if (manifest) {
      suiteSelection[suite] = { mode: "all", reason: `suite manifest changed: ${manifest}` };
      return;
    }
    if (this.ownerReason) {
      suiteSelection[suite] = { mode: "all", reason: this.ownerReason };
      return;
    }
    if (this.inputs.global.bunfigSuites.has(suite)) {
      suiteSelection[suite] = { mode: "all", reason: `bunfig.${suite}.toml changed` };
      return;
    }
    const selected = this.selectedForSuite(suite, tests, anyAffected);
    const unresolvedFile = this.firstUnresolvedInSelection(suite, selected);
    if (unresolvedFile) {
      suiteSelection[suite] = {
        mode: "all",
        reason: `unresolved import in ${unresolvedFile}: ${this.ctx.graph.unresolved.get(unresolvedFile)!.join(", ")}`,
      };
      return;
    }
    suiteSelection[suite] = { mode: "files", files: tests.filter((test) => selected.has(test)) };
  }

  private selectedForSuite(suite: Suite, tests: string[], anyAffected: boolean): Set<string> {
    const affected = this.affectedBySuite.get(suite) ?? [];
    if (!anyAffected) return new Set(affected);
    const mocking = tests.filter((test) => textOf(this.ctx, test).includes("mock.module("));
    return new Set([...affected, ...mocking]);
  }

  private firstUnresolvedInSelection(suite: Suite, selected: Set<string>): string | undefined {
    for (const test of selected) {
      const closure = this.closureFor(suite, test);
      for (const file of this.inputs.unresolvedFiles) {
        if (closure.has(file)) return file;
      }
    }
    return undefined;
  }
}

function planOwner(ctx: SelectionContext, owner: TestOwner, inputs: OwnerSharedInputs): OwnerSelections {
  const suiteSelection: OwnerSelections = {};
  let suites: Array<{ suite: Suite; tests: string[] }>;
  try {
    suites = readOwnerSuites(ctx.root, owner);
  } catch (error) {
    const reason = `suite manifest unreadable: ${error instanceof Error ? error.message : String(error)}`;
    for (const suite of SUITES) suiteSelection[suite] = { mode: "all", reason };
    return suiteSelection;
  }
  const preloadResult = ownerPreloads(ctx.root, ctx.workspaces, owner, suites);
  if (preloadResult.failure) {
    for (const { suite } of suites) suiteSelection[suite] = { mode: "all", reason: preloadResult.failure };
    return suiteSelection;
  }
  new OwnerPlanner(ctx, owner, inputs, suites, preloadResult.preloads).run(suiteSelection);
  return suiteSelection;
}

export function planTestSelection(
  root: string,
  changedFiles: string[],
  graph: ImportGraph = buildImportGraph(root),
  previousText?: (repoPath: string) => string | undefined,
  currentText?: (repoPath: string) => string | undefined,
): SelectionPlan {
  const changed = new Set(changedFiles.map((file) => file.replaceAll("\\", "/")));
  const afterText = (path: string): string | undefined => (currentText ? currentText(path) : readDisk(root, path));
  const global = globalInputState(changed, isToolingOnlyChange(changed), previousText, afterText);
  if ("disabled" in global) return { owners: {}, disabled: global.disabled };

  const ctx = createSelectionContext(root, graph, previousText, afterText);
  const edges = invertEdges(graph);
  const affectedFiles = transitiveDependents(changed, edges.dependentsOf);
  const unresolvedFiles = [...graph.unresolved.keys()];
  const deletedStems = deletedTestStems(ctx, changed);
  const inputs: OwnerSharedInputs = {
    changed,
    affectedFiles,
    importedTargets: edges.importedTargets,
    unresolvedFiles,
    changedNonSource: changedNonSourceFiles(ctx, changed, edges.importedTargets),
    deletedImporters: deletedImportersOf(graph, unresolvedFiles, deletedStems),
    lockEntries: buildLockEntries(ctx, global.lockWorkspaces),
    lockImporters: global.lockPackages.size > 0 ? importersOf(ctx, global.lockPackages) : new Set(),
    global,
  };
  const plan: SelectionPlan = { owners: {} };
  for (const owner of discoverTestOwners(root)) plan.owners[owner.name] = planOwner(ctx, owner, inputs);
  return plan;
}

