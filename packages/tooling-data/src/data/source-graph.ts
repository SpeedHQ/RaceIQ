import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// Static source graph for content keys. It resolves imports the way a fresh checkout can: workspace
// packages come from package.json manifests (no node_modules), everything else bare is covered by
// bun.lock. The scan is deliberately conservative: string literals that name an existing repository
// file (worker and spawned-script entries, data files) are followed too, and a workspace import
// that cannot be resolved pulls in the whole package.

const CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs"];
const PROBE_EXTENSIONS = [...CODE_EXTENSIONS, ".json"];
const LITERAL_EXTENSIONS = [...CODE_EXTENSIONS, ".json", ".sql", ".csv", ".svg", ".ps1", ".wasm"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", ".turbo", "dist"]);
const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
const literalPattern = new RegExp(
  `["'\`]([^"'\`\\s\\\\$]+(?:${LITERAL_EXTENSIONS.map((extension) => extension.replace(".", "\\.")).join("|")}))["'\`]`,
  "g",
);

const urlPattern = /new URL\(\s*["'`]([^"'`]+)["'`]\s*,\s*import\.meta\.(?:url|dir)/g;
const DATA_EXTENSIONS = /\.(?:json|csv|sql|svg|md|txt|ps1)$/;

type WorkspacePackage = { name: string; dir: string; exports: unknown };

export interface SourceGraph {
  /** Repository-relative, forward-slash, sorted. */
  files: string[];
  /** Specifiers that no rule could resolve; their package directory (if any) is already included. */
  unresolved: string[];
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function workspacePackages(root: string): WorkspacePackage[] {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    workspaces?: string[] | { packages?: string[] };
  };
  const patterns = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages ?? [];
  const directories: string[] = [];
  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const parent = join(root, pattern.slice(0, -2));
      if (!existsSync(parent)) continue;
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== "node_modules") directories.push(join(parent, entry.name));
      }
    } else {
      directories.push(join(root, pattern));
    }
  }
  const packages: WorkspacePackage[] = [];
  for (const dir of directories) {
    const manifestPath = join(dir, "package.json");
    if (!isFile(manifestPath)) continue;
    const { name, exports } = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: string; exports?: unknown };
    if (name) packages.push({ name, dir, exports });
  }
  return packages;
}

function exportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(exportTargets);
  if (value && typeof value === "object") return Object.values(value).flatMap(exportTargets);
  return [];
}

// Run outputs live inside package directories (playwright/test-results, seeded data dirs, caches),
// so directory listings keep only files git would track; outside a repository nothing is filtered.
const unignoredByRoot = new Map<string, Set<string> | null>();
function unignoredFiles(root: string): Set<string> | null {
  let files = unignoredByRoot.get(root);
  if (files === undefined) {
    const result = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, stdout: "pipe", stderr: "ignore" });
    files = result.exitCode === 0 ? new Set(result.stdout.toString().split("\0").filter(Boolean)) : null;
    unignoredByRoot.set(root, files);
  }
  return files;
}

function listFiles(directory: string, root: string, files: string[] = []): string[] {
  const allowed = unignoredFiles(root);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) listFiles(path, root, files);
    else {
      const file = toPosix(relative(root, path));
      if (!allowed || allowed.has(file)) files.push(file);
    }
  }
  return files;
}

/** Every file under repo-relative `directory` (skipping node_modules, dist, .turbo, .git). */
export function directoryFiles(root: string, directory: string): string[] {
  const absolute = resolve(root, directory);
  return existsSync(absolute) ? listFiles(absolute, root) : [];
}

export function collectSourceGraph(root: string, entries: string[]): SourceGraph {
  const packages = new Map(workspacePackages(root).map((entry) => [entry.name, entry]));
  const visited = new Set<string>();
  const included = new Set<string>();
  const unresolved = new Set<string>();
  const queue: string[] = [];

  const enqueue = (absolute: string): void => {
    if (visited.has(absolute)) return;
    visited.add(absolute);
    included.add(toPosix(relative(root, absolute)));
    if (CODE_EXTENSIONS.some((extension) => absolute.endsWith(extension))) queue.push(absolute);
  };

  const probe = (base: string): string | undefined => {
    if (isFile(base)) return base;
    const withoutJs = base.replace(/\.(?:m|c)?jsx?$/, "");
    for (const stem of withoutJs === base ? [base] : [base, withoutJs]) {
      for (const extension of PROBE_EXTENSIONS) if (isFile(stem + extension)) return stem + extension;
    }
    for (const extension of PROBE_EXTENSIONS) if (isFile(join(base, `index${extension}`))) return join(base, `index${extension}`);
    return undefined;
  };

  const includePackage = (entry: WorkspacePackage): void => {
    for (const file of listFiles(entry.dir, root)) {
      if (/(^|\/)(?:test|tests|stories|\.storybook)\//.test(file) || /\.(?:test|spec)\.[jt]sx?$/.test(file)) continue;
      enqueue(resolve(root, file));
    }
  };

  const resolveWorkspace = (specifier: string, entry: WorkspacePackage): string | undefined => {
    const subpath = specifier.slice(entry.name.length);
    const key = subpath ? `.${subpath}` : ".";
    const exportsField = entry.exports;
    if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
      const table = exportsField as Record<string, unknown>;
      const hasSubpathKeys = Object.keys(table).some((name) => name.startsWith("."));
      const lookup = hasSubpathKeys ? table : { ".": table };
      if (key in lookup) {
        for (const target of exportTargets(lookup[key])) {
          const found = probe(resolve(entry.dir, target));
          if (found) return found;
        }
      }
      for (const [pattern, value] of Object.entries(lookup)) {
        const star = pattern.indexOf("*");
        if (star < 0 || !key.startsWith(pattern.slice(0, star)) || !key.endsWith(pattern.slice(star + 1))) continue;
        const captured = key.slice(star, key.length - (pattern.length - star - 1));
        for (const target of exportTargets(value)) {
          const found = probe(resolve(entry.dir, target.replace("*", captured)));
          if (found) return found;
        }
      }
    } else if (typeof exportsField === "string" && !subpath) {
      return probe(resolve(entry.dir, exportsField));
    }
    return probe(resolve(entry.dir, subpath ? subpath.slice(1) : "index"));
  };

  const literalTarget = (literal: string, from: string): string | undefined => {
    if (literal.includes("://") || literal.startsWith("data:") || literal.startsWith("node:")) return undefined;
    const candidates = literal.startsWith(".") ? [resolve(dirname(from), literal)]
      : isAbsolute(literal) ? [] : [resolve(root, literal), resolve(dirname(from), literal)];
    for (const candidate of candidates) {
      const within = relative(root, candidate);
      if (within.startsWith("..") || within.split(sep).includes("node_modules")) continue;
      if (isFile(candidate)) return candidate;
    }
    return undefined;
  };

  for (const entry of entries) {
    const absolute = resolve(root, entry);
    if (!isFile(absolute)) throw new Error(`Source graph entry is missing: ${entry}`);
    enqueue(absolute);
  }

  const scanners = new Map<string, InstanceType<typeof Bun.Transpiler>>();
  const scannerFor = (file: string): InstanceType<typeof Bun.Transpiler> => {
    const loader = file.endsWith(".tsx") ? "tsx" : /\.(?:ts|mts)$/.test(file) ? "ts" : file.endsWith("jsx") ? "jsx" : "js";
    let scanner = scanners.get(loader);
    if (!scanner) scanners.set(loader, scanner = new Bun.Transpiler({ loader }));
    return scanner;
  };

  for (let index = 0; index < queue.length; index++) {
    const file = queue[index]!;
    const source = readFileSync(file, "utf8");
    let specifiers: string[];
    try {
      specifiers = scannerFor(file).scanImports(source).map((entry) => entry.path);
    } catch {
      // Unparseable source cannot be scanned; fall back to the literals below plus the whole directory.
      specifiers = [];
      for (const sibling of listFiles(dirname(file), root)) enqueue(resolve(root, sibling));
    }
    for (const specifier of specifiers) {
      if (builtins.has(specifier) || specifier.startsWith("node:") || specifier.startsWith("bun:")) continue;
      if (specifier.startsWith(".") || isAbsolute(specifier)) {
        const found = probe(resolve(dirname(file), specifier));
        if (found) enqueue(found);
        else unresolved.add(`${toPosix(relative(root, file))} -> ${specifier}`);
        continue;
      }
      const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!;
      const workspace = packages.get(name);
      if (!workspace) continue; // Third-party package: covered by bun.lock.
      const found = resolveWorkspace(specifier, workspace);
      if (found) enqueue(found);
      else {
        unresolved.add(`${toPosix(relative(root, file))} -> ${specifier}`);
        includePackage(workspace);
      }
    }
    for (const match of source.matchAll(literalPattern)) {
      const target = literalTarget(match[1]!, file);
      if (target) enqueue(target);
    }
    for (const match of source.matchAll(urlPattern)) {
      const target = probe(resolve(dirname(file), match[1]!));
      if (target) enqueue(target);
    }
  }

  // Runtime reads of data next to code (track guides, catalogs, migrations) are invisible to the import
  // scan, so every touched package contributes its non-test data files.
  const touched = [...packages.values()].filter((entry) => {
    const prefix = `${toPosix(relative(root, entry.dir))}/`;
    return [...included].some((file) => file.startsWith(prefix));
  });
  for (const entry of touched) {
    for (const file of listFiles(entry.dir, root)) {
      if (!DATA_EXTENSIONS.test(file) || /(^|\/)(?:test|tests|stories)\//.test(file) || /(^|\/)tsconfig[^/]*\.json$/.test(file)) continue;
      included.add(file);
    }
  }

  return { files: [...included].sort(), unresolved: [...unresolved].sort() };
}

/** sha256 over file paths and contents; a missing file hashes as absent so deletes change the key. */
export function hashFiles(root: string, files: Iterable<string>, extra: string[] = []): string {
  const hash = createHash("sha256");
  for (const entry of extra) hash.update(`extra\0${entry}\0`);
  for (const file of [...new Set(files)].sort()) {
    hash.update(`file\0${file}\0`);
    try {
      hash.update(readFileSync(resolve(root, file)));
    } catch {
      hash.update("<missing>");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

// CLI for callers in other packages (which cannot import across TypeScript project boundaries):
//   bun source-graph.ts <root> <entry>...  ->  JSON { files, unresolved, hash }
if (import.meta.main) {
  const [root, ...entries] = Bun.argv.slice(2);
  if (!root || entries.length === 0) {
    console.error("Usage: bun source-graph.ts <root> <entry>...");
    process.exit(2);
  }
  const graph = collectSourceGraph(resolve(root), entries);
  console.log(JSON.stringify({ ...graph, hash: hashFiles(resolve(root), graph.files) }));
}
