import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve } from "node:path";
import { discoverTestOwners, ownerTestRoot, readSuiteFiles, SUITES, type Suite, type TestOwner } from "./owners";

export interface ImportGraph {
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

function addReferenceTargets(root: string, file: string, raw: string, targets: Set<string>): void {
  const bare = raw.split(/[?#]/)[0]!.trim();
  if (!bare || bare.includes("\\") || bare.includes("${") || /\s/.test(bare)) return;
  if (bare.startsWith("./") || bare.startsWith("../")) {
    const relative = existingSourceReference(root, posix.join(posix.dirname(file), bare));
    if (relative) targets.add(relative);
    if (bare.startsWith("./")) {
      const repoRelative = bare.slice(2);
      if (repoRelative.startsWith("apps/") || repoRelative.startsWith("packages/")) {
        const fromRoot = existingSourceReference(root, repoRelative);
        if (fromRoot) targets.add(fromRoot);
      }
    }
    return;
  }
  if (bare.startsWith("apps/") || bare.startsWith("packages/")) {
    const fromRoot = existingSourceReference(root, bare);
    if (fromRoot) targets.add(fromRoot);
  }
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
  if (typeof target === "string") return captured === undefined ? target : target.replaceAll("*", captured);
  if (Array.isArray(target)) {
    for (const entry of target) {
      const found = resolveExportTarget(entry, captured);
      if (found) return found;
    }
    return undefined;
  }
  if (target && typeof target === "object") {
    const conditions = target as Record<string, unknown>;
    for (const condition of CONDITIONS) {
      if (condition in conditions) {
        const found = resolveExportTarget(conditions[condition], captured);
        if (found) return found;
      }
    }
  }
  return undefined;
}

function resolveExports(exports: unknown, subpath: string): string | undefined {
  const isMap = exports && typeof exports === "object" && !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."));
  const map = isMap ? (exports as Record<string, unknown>) : { ".": exports };
  if (subpath in map) return resolveExportTarget(map[subpath], undefined);
  let best: { prefix: number; captured: string; target: unknown } | undefined;
  for (const [key, target] of Object.entries(map)) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (subpath.length < key.length - 1 || !subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    if (!best || prefix.length > best.prefix) {
      best = { prefix: prefix.length, captured: subpath.slice(prefix.length, subpath.length - suffix.length), target };
    }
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

export function buildImportGraph(root: string): ImportGraph {
  const workspaces = loadWorkspaces(root);
  const files: string[] = [];
  for (const top of ["apps", "packages"]) walk(root, top, files);
  const tsx = new Bun.Transpiler({ loader: "tsx" });
  const ts = new Bun.Transpiler({ loader: "ts" });
  const edges = new Map<string, string[]>();
  const unresolved = new Map<string, string[]>();
  const packages = new Map<string, string[]>();
  for (const file of files) {
    let text = readFileSync(resolve(root, file), "utf8");
    if (text.startsWith("#!")) {
      const newline = text.indexOf("\n");
      text = newline < 0 ? "" : text.slice(newline + 1);
    }
    let imports: Array<{ path: string; kind: string }>;
    try {
      imports = (file.endsWith(".tsx") ? tsx : ts).scanImports(text);
    } catch {
      unresolved.set(file, ["<unparseable source>"]);
      edges.set(file, []);
      continue;
    }
    const targets = new Set<string>();
    const npmPackages = new Set<string>();
    const missing: string[] = [];
    for (const { path: specifier, kind } of imports) {
      if (kind === "import-rule" || kind === "url-token") continue;
      let target: string | null | undefined;
      const bare = specifier.split("?")[0]!;
      if (specifier.startsWith(".")) {
        target = resolveFile(root, posix.normalize(posix.join(posix.dirname(file), bare))) ?? null;
      } else if (specifier.startsWith("@/")) {
        target = resolveFile(root, `${CLIENT_SOURCE}/${bare.slice(2)}`) ?? null;
      } else if (specifier.startsWith("node:") || specifier.startsWith("bun:") || specifier.startsWith("#")) {
        continue;
      } else {
        target = resolveWorkspaceSpecifier(root, workspaces, specifier);
      }
      if (target === undefined) {
        const name = packageNameOf(bare);
        if (NPM_SPECIFIER.test(bare) && !BUILTIN_MODULES.has(name) && !BUN_PACKAGES.has(name)) npmPackages.add(name);
        continue;
      }
      if (target === null) {
        if (!PARAGLIDE.test(specifier)) missing.push(specifier);
        continue;
      }
      targets.add(target);
    }
    for (const match of text.matchAll(STRING_LITERAL)) addReferenceTargets(root, file, match[2]!, targets);
    edges.set(file, [...targets]);
    if (npmPackages.size > 0) packages.set(file, [...npmPackages]);
    if (missing.length > 0) unresolved.set(file, missing);
  }
  return { edges, unresolved, packages };
}

export function closureOf(graph: ImportGraph, roots: string[]): Set<string> {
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

function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      out += char;
      if (char === "\\") out += text[++index] ?? "";
      else if (char === "\"") inString = false;
    } else if (char === "\"") {
      inString = true;
      out += char;
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      out += "\n";
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 1;
    } else out += char;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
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

function turboTestConfigChanged(before: string | undefined, after: string | undefined, includeGlobals: boolean): boolean {
  if (before === undefined || after === undefined) return true;
  const a = parseJsonObject(before);
  const b = parseJsonObject(after);
  if (!a || !b) return true;
  if (includeGlobals && TURBO_GLOBAL_KEYS.some((key) => !sameJson(a[key], b[key]))) return true;
  for (const section of ["tasks", "pipeline"]) {
    const x = (a[section] ?? {}) as Record<string, unknown>;
    const y = (b[section] ?? {}) as Record<string, unknown>;
    for (const task of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (TURBO_TEST_TASK.test(task) && !sameJson(behaviorRelevant(x[task]), behaviorRelevant(y[task]))) return true;
    }
  }
  return false;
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

/** `undefined`: cannot be attributed to specific files. Deleted old targets are left to the unresolved-import rule. */
function exportsImpact(root: string, dir: string, before: unknown, after: unknown): Set<string> | undefined {
  if (before === undefined || after === undefined) return undefined;
  const a = exportMap(before);
  const b = exportMap(after);
  const files = new Set<string>();
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (sameJson(a[key], b[key])) continue;
    if (key.includes("*")) return undefined;
    for (const [value, isNew] of [[a[key], false], [b[key], true]] as const) {
      const targets: string[] = [];
      exportTargets(value, targets);
      for (const target of targets) {
        if (!target.startsWith("./")) return undefined;
        const found = resolveFile(root, posix.normalize(posix.join(dir, target)));
        if (found) files.add(found);
        else if (isNew) return undefined;
      }
    }
  }
  return files;
}

const MANIFEST_DEPENDENCY_GROUPS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const INERT_MANIFEST_FIELDS = new Set(["scripts", "description", "private", "version", "keywords", "license", "author", "repository", "homepage", "bugs"]);

function manifestImpact(
  before: string | undefined,
  after: string | undefined,
  workspaceDirs: Map<string, string>,
  root: string,
  dir: string,
): ManifestImpact {
  if (before === undefined || after === undefined) return "all";
  const a = parseJsonObject(before);
  const b = parseJsonObject(after);
  if (!a || !b) return "all";
  const workspaces = new Set<string>();
  const packages = new Set<string>();
  const files = new Set<string>();
  let exportsChanged = false;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (sameJson(a[key], b[key]) || INERT_MANIFEST_FIELDS.has(key)) continue;
    if (key === "exports") {
      const targets = exportsImpact(root, dir, a.exports, b.exports);
      if (!targets) return "all";
      for (const file of targets) files.add(file);
      exportsChanged = true;
      continue;
    }
    if (!MANIFEST_DEPENDENCY_GROUPS.includes(key)) return "all";
    const x = a[key] ?? {};
    const y = b[key] ?? {};
    if (typeof x !== "object" || typeof y !== "object" || Array.isArray(x) || Array.isArray(y)) return "all";
    const beforeDeps = x as Record<string, unknown>;
    const afterDeps = y as Record<string, unknown>;
    for (const name of new Set([...Object.keys(beforeDeps), ...Object.keys(afterDeps)])) {
      if (beforeDeps[name] === afterDeps[name]) continue;
      if (BUN_PACKAGES.has(name)) return "all";
      const dir = workspaceDirs.get(name);
      if (dir) workspaces.add(dir);
      else packages.add(name);
    }
  }
  return { workspaces, packages, files, exportsChanged };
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

function lockImpact(beforeText: string, afterText: string): LockImpact {
  const packagesSection = (text: string): string => {
    const start = text.search(/^  "packages": \{/m);
    return start < 0 ? text : text.slice(start).replaceAll("\r\n", "\n");
  };
  if (packagesSection(beforeText) === packagesSection(afterText)) return { workspaces: new Map(), packages: new Set() };
  const before = parseLock(beforeText);
  const after = parseLock(afterText);
  const fail = { disabled: "global input changed: bun.lock (npm packages)" };
  if (!before?.packages || !after?.packages || !before.workspaces || !after.workspaces) return fail;
  const dependents = new Map<string, Set<string>>();
  const changedNames = new Set<string>();
  for (const lock of [before, after]) {
    for (const [key, entry] of Object.entries(lock.packages!)) {
      const name = lockPackageName(key, entry);
      const deps = entry[2];
      if (deps && typeof deps === "object") {
        for (const group of LOCK_PACKAGE_GROUPS) {
          for (const dependency of Object.keys((deps as Record<string, Record<string, string>>)[group] ?? {})) {
            if (!dependents.has(dependency)) dependents.set(dependency, new Set());
            dependents.get(dependency)!.add(name);
          }
        }
      }
    }
  }
  for (const key of new Set([...Object.keys(before.packages), ...Object.keys(after.packages)])) {
    if (JSON.stringify(before.packages[key]) !== JSON.stringify(after.packages[key])) {
      changedNames.add(lockPackageName(key, after.packages[key] ?? before.packages[key]));
    }
  }
  const affected = new Set(changedNames);
  const queue = [...changedNames];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const parent of dependents.get(next) ?? []) {
      if (!affected.has(parent)) {
        affected.add(parent);
        queue.push(parent);
      }
    }
  }
  const workspaces = new Map<string, "all" | Set<string>>();
  const packages = new Set<string>();
  const declarations = (entry: unknown) => {
    const record = entry as Record<string, unknown>;
    return {
      record,
      rest: Object.fromEntries(Object.entries(record).filter(([key]) => !LOCK_DEPENDENCY_GROUPS.includes(key))),
    };
  };
  for (const dir of new Set([...Object.keys(before.workspaces), ...Object.keys(after.workspaces)])) {
    const previousEntry = before.workspaces[dir];
    const currentEntry = after.workspaces[dir];
    if (!previousEntry || !currentEntry) {
      if (dir === "") return fail;
      workspaces.set(dir, "all");
      continue;
    }
    const previous = declarations(previousEntry);
    const current = declarations(currentEntry);
    const names = new Set<string>();
    for (const group of LOCK_DEPENDENCY_GROUPS) {
      const x = (previous.record[group] ?? {}) as Record<string, unknown>;
      const y = (current.record[group] ?? {}) as Record<string, unknown>;
      for (const name of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (x[name] !== y[name] || affected.has(name)) names.add(name);
      }
    }
    const touchesBun = [...names].some((name) => BUN_PACKAGES.has(name));
    if (dir === "") {
      if (touchesBun) return { disabled: "global input changed: bun.lock (bun runtime or types)" };
      if (names.size > 0) for (const name of affected) packages.add(name);
      for (const name of names) packages.add(name);
      continue;
    }
    if (!sameJson(previous.rest, current.rest) || touchesBun) {
      workspaces.set(dir, "all");
    } else if (names.size > 0) {
      workspaces.set(dir, names);
    }
  }
  return { workspaces, packages };
}

export function planTestSelection(
  root: string,
  changedFiles: string[],
  graph: ImportGraph = buildImportGraph(root),
  previousText?: (repoPath: string) => string | undefined,
  currentText?: (repoPath: string) => string | undefined,
): SelectionPlan {
  const changed = new Set(changedFiles.map((file) => file.replaceAll("\\", "/")));
  // Runner changes can only mis-skip tests when product files change in the same diff.
  const toolingOnly = [...changed].every(
    (path) => path.startsWith("packages/tooling/") || path.endsWith(".md") || path === "package.json" || path === "turbo.json",
  );
  for (const file of changed) {
    if (!isGlobalInput(file)) continue;
    if (toolingOnly && TEST_RUNNER_INPUTS.has(file)) continue;
    return { owners: {}, disabled: `global input changed: ${file}` };
  }
  const afterText = (path: string): string | undefined => (currentText ? currentText(path) : readDisk(root, path));
  if (changed.has("turbo.json") && turboTestConfigChanged(previousText?.("turbo.json"), afterText("turbo.json"), true)) {
    return { owners: {}, disabled: "global input changed: turbo.json" };
  }
  const bunfigSuites = new Set<Suite>();
  for (const file of changed) {
    const suite = suiteBunfig(file);
    if (suite) bunfigSuites.add(suite);
  }
  let envKeys = new Set<string>();
  if (changed.has(".env.development")) {
    const before = previousText?.(".env.development");
    const after = afterText(".env.development");
    const keys = before === undefined || after === undefined ? undefined : changedEnvKeys(before, after);
    if (!keys) return { owners: {}, disabled: "global input changed: .env.development" };
    envKeys = keys;
  }
  let lockWorkspaces = new Map<string, "all" | Set<string>>();
  let lockPackages = new Set<string>();
  if (changed.has("bun.lock")) {
    const before = previousText?.("bun.lock");
    const after = afterText("bun.lock");
    if (before === undefined || after === undefined) return { owners: {}, disabled: "global input changed: bun.lock" };
    const impact = lockImpact(before, after);
    if ("disabled" in impact) return { owners: {}, disabled: impact.disabled };
    lockWorkspaces = impact.workspaces;
    lockPackages = impact.packages;
  }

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
  const affectedFiles = new Set<string>();
  const pending = [...changed];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (affectedFiles.has(next)) continue;
    affectedFiles.add(next);
    for (const dependent of dependentsOf.get(next) ?? []) if (!affectedFiles.has(dependent)) pending.push(dependent);
  }

  const workspaces = loadWorkspaces(root);
  const workspaceCache = new Map<string, string | undefined>();
  const workspaceFor = (file: string): string | undefined => {
    if (!workspaceCache.has(file)) workspaceCache.set(file, workspaceOf(workspaces, file));
    return workspaceCache.get(file);
  };
  const texts = new Map<string, string>();
  const textOf = (file: string): string => {
    let text = texts.get(file);
    if (text === undefined) {
      try {
        text = readFileSync(resolve(root, file), "utf8");
      } catch {
        text = "";
      }
      texts.set(file, text);
    }
    return text;
  };
  const sourceFiles = [...graph.edges.keys()];
  let importersByPackage: Map<string, string[]> | undefined;
  const importersOf = (names: Iterable<string>): Set<string> => {
    if (!importersByPackage) {
      importersByPackage = new Map();
      for (const [file, imported] of graph.packages) {
        for (const name of imported) {
          const list = importersByPackage.get(name);
          if (list) list.push(file);
          else importersByPackage.set(name, [file]);
        }
      }
    }
    const hits = new Set<string>();
    for (const name of names) for (const file of importersByPackage.get(name) ?? []) hits.add(file);
    return hits;
  };
  const workspaceDirs = new Map(workspaces.map((workspace) => [workspace.name, workspace.dir]));
  const manifestCache = new Map<string, ManifestImpact>();
  const manifestImpactOf = (file: string): ManifestImpact => {
    let impact = manifestCache.get(file);
    if (!impact) {
      impact = manifestImpact(previousText?.(file), afterText(file), workspaceDirs, root, posix.dirname(file));
      manifestCache.set(file, impact);
    }
    return impact;
  };
  const turboCache = new Map<string, boolean>();
  const packageTurboChanged = (file: string): boolean => {
    let result = turboCache.get(file);
    if (result === undefined) {
      result = turboTestConfigChanged(previousText?.(file), afterText(file), true);
      turboCache.set(file, result);
    }
    return result;
  };
  const lockEntries = [...lockWorkspaces].map(([dir, impact]) => {
    if (impact === "all") return { dir, all: true, workspaces: [] as string[], importers: new Set<string>() };
    const dependencyWorkspaces = [...impact].flatMap((name) => workspaceDirs.get(name) ?? []);
    const npm = [...impact].filter((name) => !workspaceDirs.has(name));
    return { dir, all: false, workspaces: dependencyWorkspaces, importers: importersOf(npm) };
  });
  let envReferrers: Set<string> | undefined;
  const lockImporters = lockPackages.size > 0 ? importersOf(lockPackages) : new Set<string>();
  const referrerCache = new Map<string, Set<string>>();
  const referrersOf = (file: string): Set<string> => {
    let hits = referrerCache.get(file);
    if (hits) return hits;
    hits = new Set();
    const base = posix.basename(file);
    const workspace = workspaceFor(file);
    const segments = posix.dirname(file).split("/");
    const from = workspace ? workspace.split("/").length - 1 : 0;
    const ancestors = segments.slice(from);
    for (const source of sourceFiles) {
      const text = textOf(source);
      if (text.includes(base) || (DIRECTORY_SCAN.test(text) && ancestors.some((name) => text.includes(name)))) hits.add(source);
    }
    referrerCache.set(file, hits);
    return hits;
  };
  const isSuiteManifest = (file: string) => SUITES.some((suite) => file.endsWith(`/${suite}-files.txt`));
  const isPackageTurbo = (file: string) => file.endsWith("/turbo.json");
  const changedNonSource = [...changed].filter(
    (file) =>
      (isNonSource(file) || file.endsWith(".md")) && !importedTargets.has(file) && !isSuiteManifest(file) &&
      (STRUCTURAL.test(file) || isPackageTurbo(file) || referrersOf(file).size > 0),
  );
  let fixtureReferrers: string[] | undefined;
  const unresolvedFiles = [...graph.unresolved.keys()];
  const deletedStems = [...changed]
    .filter((file) => SOURCE_EXTENSIONS.test(file) && !graph.edges.has(file) && !existsSync(resolve(root, file)))
    .map((file) => {
      const stem = posix.basename(file).replace(SOURCE_EXTENSIONS, "");
      return stem === "index" ? posix.basename(posix.dirname(file)) : stem;
    });
  const deletedImporters = new Set(unresolvedFiles.filter((file) =>
    graph.unresolved.get(file)!.some((specifier) =>
      deletedStems.some((stem) => specifier === stem || specifier.endsWith(`/${stem}`) || specifier.includes(`/${stem}.`)))));
  const plan: SelectionPlan = { owners: {} };

  for (const owner of discoverTestOwners(root)) {
    const suiteSelection: Partial<Record<Suite, OwnerSelection>> = {};
    plan.owners[owner.name] = suiteSelection;
    const suites: Array<{ suite: Suite; tests: string[] }> = [];
    try {
      for (const suite of SUITES) {
        if (existsSync(resolve(root, ownerTestRoot(owner), `${suite}-files.txt`))) {
          suites.push({ suite, tests: readSuiteFiles(root, owner, suite) });
        }
      }
    } catch (error) {
      const reason = `suite manifest unreadable: ${error instanceof Error ? error.message : String(error)}`;
      for (const suite of SUITES) suiteSelection[suite] = { mode: "all", reason };
      continue;
    }

    const preloadsBySuite = new Map<Suite, string[]>();
    let preloadFailure: string | undefined;
    for (const { suite } of suites) {
      const preloads = preloadRoots(root, workspaces, owner, suite);
      if (!preloads) {
        preloadFailure = `${owner.name}: preload could not be resolved`;
        break;
      }
      preloadsBySuite.set(suite, preloads);
    }
    if (preloadFailure) {
      for (const { suite } of suites) suiteSelection[suite] = { mode: "all", reason: preloadFailure };
      continue;
    }

    const closureCache = new Map<string, Set<string>>();
    const closureFor = (suite: Suite, test: string): Set<string> => {
      const key = `${suite}:${test}`;
      let closure = closureCache.get(key);
      if (!closure) {
        closure = closureOf(graph, [test, ...preloadsBySuite.get(suite)!]);
        closureCache.set(key, closure);
      }
      return closure;
    };
    const workspaceCacheByTest = new Map<string, Set<string>>();
    const closureWorkspaces = (suite: Suite, test: string): Set<string> => {
      const key = `${suite}:${test}`;
      let set = workspaceCacheByTest.get(key);
      if (!set) {
        set = new Set();
        for (const file of closureFor(suite, test)) {
          const workspace = workspaceFor(file);
          if (workspace) set.add(workspace);
        }
        workspaceCacheByTest.set(key, set);
      }
      return set;
    };
    const affectedBySuite = new Map<Suite, string[]>();
    for (const { suite, tests } of suites) {
      const preloads = preloadsBySuite.get(suite)!;
      const preloadHit = preloads.some((file) => affectedFiles.has(file));
      affectedBySuite.set(suite, tests.filter((test) => preloadHit || affectedFiles.has(test)));
    }

    const referenced = new Map<Suite, Set<string>>();
    const addReferenced = (suite: Suite, test: string): void => {
      if (!referenced.has(suite)) referenced.set(suite, new Set());
      referenced.get(suite)!.add(test);
    };
    const selectByWorkspace = (workspace: string): void => {
      for (const { suite, tests } of suites) {
        for (const test of tests) if (closureWorkspaces(suite, test).has(workspace)) addReferenced(suite, test);
      }
    };

    const selectByReferrers = (hits: Set<string>): void => {
      if (hits.size === 0) return;
      for (const { suite, tests } of suites) {
        for (const test of tests) {
          const closure = closureFor(suite, test);
          for (const hit of hits) {
            if (closure.has(hit)) {
              addReferenced(suite, test);
              break;
            }
          }
        }
      }
    };

    let ownerReason: string | undefined;
    const ownerPrefix = `${owner.root}/`;
    if (lockWorkspaces.get(owner.root) === "all") ownerReason = `bun.lock workspace entry changed for ${owner.root}`;
    if (!ownerReason) {
      for (const entry of lockEntries) {
        if (entry.all) selectByWorkspace(entry.dir);
        for (const workspace of entry.workspaces) selectByWorkspace(workspace);
        selectByReferrers(entry.importers);
      }
      selectByReferrers(lockImporters);
      selectByReferrers(deletedImporters);
      if (envKeys.size > 0) {
        envReferrers ??= new Set(sourceFiles.filter((source) => [...envKeys].some((key) => textOf(source).includes(key))));
        selectByReferrers(envReferrers);
      }
    }

    let touchedWorkspaces: Set<string> | undefined;
    let fixtureTouched: boolean | undefined;
    const relevant = ownerReason ? [] : changedNonSource.filter((file) => {
      if (file.startsWith(ownerPrefix)) return true;
      const workspace = workspaceFor(file);
      if (workspace !== undefined) {
        if (!touchedWorkspaces) {
          touchedWorkspaces = new Set();
          for (const { suite, tests } of suites) for (const test of tests) for (const w of closureWorkspaces(suite, test)) touchedWorkspaces.add(w);
        }
        if (touchedWorkspaces.has(workspace)) return true;
      }
      if (!file.startsWith("packages/test-fixtures/")) {
        if (!isPackageTurbo(file)) selectByReferrers(referrersOf(file));
        return false;
      }
      if (fixtureTouched === undefined) {
        fixtureReferrers ??= sourceFiles.filter((source) => textOf(source).includes("test-fixtures"));
        fixtureTouched = suites.some(({ suite, tests }) =>
          tests.some((test) => {
            const closure = closureFor(suite, test);
            return fixtureReferrers!.some((referrer) => closure.has(referrer));
          }));
      }
      return fixtureTouched;
    });
    for (const file of relevant) {
      if (isPackageTurbo(file) && workspaceFor(file) === owner.root && packageTurboChanged(file)) {
        ownerReason = `test task config changed: ${file}`;
        break;
      }
      if (STRUCTURAL.test(file)) {
        const workspace = workspaceFor(file);
        if (posix.basename(file) === "package.json" && workspace !== undefined) {
          const impact = manifestImpactOf(file);
          if (impact === "all") {
            if (workspace === owner.root) {
              ownerReason = `non-TS file changed: ${file}`;
              break;
            }
            selectByWorkspace(workspace);
          } else {
            for (const dependency of impact.workspaces) selectByWorkspace(dependency);
            selectByReferrers(importersOf(impact.packages));
            selectByReferrers(impact.files);
            if (impact.exportsChanged) {
              const name = workspaces.find((candidate) => candidate.dir === workspace)?.name;
              if (name) {
                selectByReferrers(new Set(unresolvedFiles.filter((unresolvedFile) =>
                  graph.unresolved.get(unresolvedFile)!.some((specifier) => specifier === name || specifier.startsWith(`${name}/`)))));
              }
            }
          }
          continue;
        }
        if (workspace === undefined || workspace === owner.root) {
          ownerReason = `non-TS file changed: ${file}`;
          break;
        }
        selectByWorkspace(workspace);
        continue;
      }
      selectByReferrers(referrersOf(file));
    }
    const addedBySuite = new Map<Suite, string[]>();
    const manifestAll = new Map<Suite, string>();
    for (const { suite, tests } of suites) {
      const manifest = `${ownerTestRoot(owner).replaceAll("\\", "/")}/${suite}-files.txt`;
      if (!changed.has(manifest)) continue;
      const previous = previousText?.(manifest);
      if (previous === undefined) manifestAll.set(suite, manifest);
      else {
        const before = manifestEntries(previous);
        addedBySuite.set(suite, tests.filter((test) => !before.has(test)));
      }
    }
    for (const { suite } of suites) {
      const extra = [...(referenced.get(suite) ?? []), ...(addedBySuite.get(suite) ?? [])];
      affectedBySuite.set(suite, [...new Set([...affectedBySuite.get(suite)!, ...extra])]);
    }
    const anyAffected = [...affectedBySuite.values()].some((tests) => tests.length > 0);

    for (const { suite, tests } of suites) {
      const manifest = manifestAll.get(suite);
      if (manifest) {
        suiteSelection[suite] = { mode: "all", reason: `suite manifest changed: ${manifest}` };
        continue;
      }
      if (ownerReason) {
        suiteSelection[suite] = { mode: "all", reason: ownerReason };
        continue;
      }
      if (bunfigSuites.has(suite)) {
        suiteSelection[suite] = { mode: "all", reason: `bunfig.${suite}.toml changed` };
        continue;
      }
      // Mocked specifiers are invisible to the import scan, so mocking tests rerun on any owner change.
      const selected = new Set(
        anyAffected
          ? [...affectedBySuite.get(suite)!, ...tests.filter((test) => textOf(test).includes("mock.module("))]
          : affectedBySuite.get(suite)!,
      );
      let unresolvedFile: string | undefined;
      for (const test of selected) {
        const closure = closureFor(suite, test);
        unresolvedFile = unresolvedFiles.find((file) => closure.has(file));
        if (unresolvedFile) break;
      }
      if (unresolvedFile) {
        suiteSelection[suite] = {
          mode: "all",
          reason: `unresolved import in ${unresolvedFile}: ${graph.unresolved.get(unresolvedFile)!.join(", ")}`,
        };
        continue;
      }
      suiteSelection[suite] = { mode: "files", files: tests.filter((test) => selected.has(test)) };
    }
  }
  return plan;
}
