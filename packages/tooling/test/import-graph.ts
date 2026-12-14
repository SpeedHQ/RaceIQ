import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { discoverTestOwners, ownerTestRoot, readSuiteFiles, SUITES, type Suite, type TestOwner } from "./owners";

export interface ImportGraph {
  /** repo-relative posix path -> resolved repo-relative posix import targets (runtime imports only) */
  edges: Map<string, string[]>;
  /** repo-relative posix path -> specifiers that could not be resolved */
  unresolved: Map<string, string[]>;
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
const FILE_EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".json", "/index.ts", "/index.tsx"];
const CONDITIONS = ["bun", "import", "default", "types"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist"]);
const PARAGLIDE = /(^|\/)paraglide(\/|$)/;
const CLIENT_SOURCE = "apps/client/src";

const GLOBAL_INPUTS = new Set([
  "tsconfig.base.json",
  ".env.development",
  "turbo.json",
  ...["run-suite", "run-turbo", "owners", "check-shards", "turbo-inputs", "import-graph"].map((name) => `packages/tooling/test/${name}.ts`),
]);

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
      if (target === undefined) continue;
      if (target === null) {
        if (!PARAGLIDE.test(specifier)) missing.push(specifier);
        continue;
      }
      targets.add(target);
    }
    edges.set(file, [...targets]);
    if (missing.length > 0) unresolved.set(file, missing);
  }
  return { edges, unresolved };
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

function isGlobalInput(path: string): boolean {
  return GLOBAL_INPUTS.has(path) || /(^|\/)bunfig[^/]*\.toml$/.test(path);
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

type LockImpact = { disabled: string } | { workspaces: Set<string> };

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
  if (packagesSection(beforeText) === packagesSection(afterText)) return { workspaces: new Set() };
  const before = parseLock(beforeText);
  const after = parseLock(afterText);
  const fail = { disabled: "global input changed: bun.lock (npm packages)" };
  if (!before?.packages || !after?.packages || !after.workspaces) return fail;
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
  const workspaces = new Set<string>();
  for (const [dir, workspace] of Object.entries(after.workspaces)) {
    const declared = LOCK_DEPENDENCY_GROUPS.some((group) => Object.keys(workspace[group] ?? {}).some((name) => affected.has(name)));
    if (!declared) continue;
    if (dir === "") return { disabled: "global input changed: bun.lock (root dependency)" };
    workspaces.add(dir);
  }
  return { workspaces };
}

export function planTestSelection(
  root: string,
  changedFiles: string[],
  graph: ImportGraph = buildImportGraph(root),
  previousText?: (repoPath: string) => string | undefined,
  currentText?: (repoPath: string) => string | undefined,
): SelectionPlan {
  const changed = new Set(changedFiles.map((file) => file.replaceAll("\\", "/")));
  for (const file of changed) {
    if (isGlobalInput(file)) return { owners: {}, disabled: `global input changed: ${file}` };
  }
  let lockWorkspaces = new Set<string>();
  if (changed.has("bun.lock")) {
    const before = previousText?.("bun.lock");
    let after = currentText?.("bun.lock");
    if (!currentText) {
      try {
        after = readFileSync(resolve(root, "bun.lock"), "utf8");
      } catch {
        after = undefined;
      }
    }
    if (before === undefined || after === undefined) return { owners: {}, disabled: "global input changed: bun.lock" };
    const impact = lockImpact(before, after);
    if ("disabled" in impact) return { owners: {}, disabled: impact.disabled };
    lockWorkspaces = impact.workspaces;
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
  const changedNonSource = [...changed].filter(
    (file) =>
      isNonSource(file) && !importedTargets.has(file) && !isSuiteManifest(file) &&
      (STRUCTURAL.test(file) || referrersOf(file).size > 0),
  );
  let fixtureReferrers: string[] | undefined;
  const unresolvedFiles = [...graph.unresolved.keys()];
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

    let ownerReason: string | undefined;
    const ownerPrefix = `${owner.root}/`;
    if (lockWorkspaces.has(owner.root)) ownerReason = `bun.lock dependency changed for ${owner.root}`;
    if (!ownerReason) for (const workspace of lockWorkspaces) selectByWorkspace(workspace);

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
      if (!file.startsWith("packages/test-fixtures/")) return false;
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
      if (STRUCTURAL.test(file)) {
        const workspace = workspaceFor(file);
        if (workspace === undefined || workspace === owner.root) {
          ownerReason = `non-TS file changed: ${file}`;
          break;
        }
        selectByWorkspace(workspace);
        continue;
      }
      const hits = referrersOf(file);
      let matched = false;
      for (const { suite, tests } of suites) {
        for (const test of tests) {
          const closure = closureFor(suite, test);
          let reaches = false;
          for (const hit of hits) {
            if (closure.has(hit)) {
              reaches = true;
              break;
            }
          }
          if (!reaches) continue;
          matched = true;
          addReferenced(suite, test);
        }
      }
      if (!matched) {
        ownerReason = `non-TS file changed with no referencing test: ${file}`;
        break;
      }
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
