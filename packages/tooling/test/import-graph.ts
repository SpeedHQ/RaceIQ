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
    const packagesSection = (text: string): string => {
      const start = text.search(/^  "packages": \{/m);
      return start < 0 ? text : text.slice(start).replaceAll("\r\n", "\n");
    };
    if (packagesSection(before) !== packagesSection(after)) {
      return { owners: {}, disabled: "global input changed: bun.lock (npm packages)" };
    }
  }
  const importedTargets = new Set<string>();
  for (const targets of graph.edges.values()) for (const target of targets) importedTargets.add(target);
  const isSuiteManifest = (file: string) => SUITES.some((suite) => file.endsWith(`/${suite}-files.txt`));
  const changedNonSource = [...changed].filter(
    (file) => isNonSource(file) && !importedTargets.has(file) && !isSuiteManifest(file),
  );
  const workspaces = loadWorkspaces(root);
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

    const closures = new Map<string, Set<string>>();
    const touched = new Set<string>();
    const touchedWorkspaces = new Set<string>();
    let preloadFailure: string | undefined;
    const affectedBySuite = new Map<Suite, string[]>();
    for (const { suite, tests } of suites) {
      const preloads = preloadRoots(root, workspaces, owner, suite);
      if (!preloads) {
        preloadFailure = `${owner.name}: preload could not be resolved`;
        break;
      }
      const affected: string[] = [];
      for (const test of tests) {
        const closure = closureOf(graph, [test, ...preloads]);
        closures.set(`${suite}:${test}`, closure);
        for (const file of closure) {
          touched.add(file);
          const workspace = workspaceOf(workspaces, file);
          if (workspace) touchedWorkspaces.add(workspace);
        }
        if ([...closure].some((file) => changed.has(file))) affected.push(test);
      }
      affectedBySuite.set(suite, affected);
    }
    if (preloadFailure) {
      for (const { suite } of suites) suiteSelection[suite] = { mode: "all", reason: preloadFailure };
      continue;
    }

    const referencing = (test: string, suite: Suite, file: string): boolean => {
      const base = posix.basename(file);
      const parent = posix.basename(posix.dirname(file));
      for (const member of closures.get(`${suite}:${test}`)!) {
        if (!SOURCE_EXTENSIONS.test(member)) continue;
        const text = textOf(member);
        if (text.includes(base) || (text.includes(parent) && DIRECTORY_SCAN.test(text))) return true;
      }
      return false;
    };
    let ownerReason: string | undefined;
    const ownerPrefix = `${owner.root}/`;
    const fixtureTouched = [...touched].some((file) => SOURCE_EXTENSIONS.test(file) && textOf(file).includes("test-fixtures"));
    const relevant = changedNonSource.filter((file) => {
      if (file.startsWith(ownerPrefix)) return true;
      const workspace = workspaceOf(workspaces, file);
      if (workspace !== undefined && touchedWorkspaces.has(workspace)) return true;
      return file.startsWith("packages/test-fixtures/") && fixtureTouched;
    });
    const referenced = new Map<Suite, Set<string>>();
    for (const file of relevant) {
      if (STRUCTURAL.test(file)) {
        ownerReason = `non-TS file changed: ${file}`;
        break;
      }
      let matched = false;
      for (const { suite, tests } of suites) {
        for (const test of tests) {
          if (!referencing(test, suite, file)) continue;
          matched = true;
          if (!referenced.has(suite)) referenced.set(suite, new Set());
          referenced.get(suite)!.add(test);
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
      const selected = anyAffected
        ? [...new Set([...affectedBySuite.get(suite)!, ...tests.filter((test) => textOf(test).includes("mock.module("))])]
        : affectedBySuite.get(suite)!;
      const unresolvedFile = selected
        .flatMap((test) => [...closures.get(`${suite}:${test}`)!])
        .find((file) => graph.unresolved.has(file));
      if (unresolvedFile) {
        suiteSelection[suite] = {
          mode: "all",
          reason: `unresolved import in ${unresolvedFile}: ${graph.unresolved.get(unresolvedFile)!.join(", ")}`,
        };
        continue;
      }
      suiteSelection[suite] = { mode: "files", files: tests.filter((test) => selected.includes(test)) };
    }
  }
  return plan;
}
