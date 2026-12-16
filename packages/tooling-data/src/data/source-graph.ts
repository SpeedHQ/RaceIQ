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
const TEST_SOURCE_DIRECTORY = /(^|\/)(?:test|tests|stories|\.storybook)\//;
const TEST_SOURCE_FILE = /\.(?:test|spec)\.[jt]sx?$/;
const TEST_DATA_DIRECTORY = /(^|\/)(?:test|tests|stories)\//;
const TSCONFIG_FILE = /(^|\/)tsconfig[^/]*\.json$/;

type WorkspacePackage = { name: string; dir: string; exports: unknown };

interface SourceGraph {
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

function childDirectories(parent: string): string[] {
  if (!existsSync(parent)) return [];
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
    .map((entry) => join(parent, entry.name));
}

function readWorkspacePackage(dir: string): WorkspacePackage | undefined {
  const manifestPath = join(dir, "package.json");
  if (!isFile(manifestPath)) return undefined;
  const { name, exports } = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: string; exports?: unknown };
  return name ? { name, dir, exports } : undefined;
}

function workspacePackages(root: string): WorkspacePackage[] {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    workspaces?: string[] | { packages?: string[] };
  };
  const patterns = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages ?? [];
  const directories = patterns.flatMap((pattern) => pattern.endsWith("/*") ? childDirectories(join(root, pattern.slice(0, -2))) : [join(root, pattern)]);
  return directories.map((dir) => readWorkspacePackage(dir)).filter((entry): entry is WorkspacePackage => entry !== undefined);
}

function exportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(exportTargets);
  if (value && typeof value === "object") return Object.values(value).flatMap(exportTargets);
  return [];
}

// Run outputs live inside package directories (apps/e2e/test-results, seeded data dirs, caches),
// so directory listings keep only files git would track; outside a repository nothing is filtered.
const unignoredByRoot = new Map<string, Set<string> | null>();
function unignoredFiles(root: string): Set<string> | null {
  let files = unignoredByRoot.get(root);
  if (files === undefined) {
    files = gitTrackedFiles(root);
    unignoredByRoot.set(root, files);
  }
  return files;
}

function gitTrackedFiles(root: string): Set<string> | null {
  try {
    const result = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, stdout: "pipe", stderr: "ignore" });
    return result.exitCode === 0 ? new Set(result.stdout.toString().split("\0").filter(Boolean)) : null;
  } catch {
    // Bun throws instead of returning an exit code when git is not installed (e.g. the oven/bun Docker image).
    return null;
  }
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

function probe(base: string): string | undefined {
  if (isFile(base)) return base;
  const withoutJs = base.replace(/\.(?:m|c)?jsx?$/, "");
  for (const stem of withoutJs === base ? [base] : [base, withoutJs]) {
    for (const extension of PROBE_EXTENSIONS) if (isFile(stem + extension)) return stem + extension;
  }
  for (const extension of PROBE_EXTENSIONS) if (isFile(join(base, `index${extension}`))) return join(base, `index${extension}`);
  return undefined;
}

/** First export target that exists; `captured` fills the `*` of a subpath pattern. */
function probeTargets(entry: WorkspacePackage, value: unknown, captured?: string): string | undefined {
  for (const target of exportTargets(value)) {
    const found = probe(resolve(entry.dir, captured === undefined ? target : target.replace("*", captured)));
    if (found) return found;
  }
  return undefined;
}

/** The text `key` matches at the `*` of `pattern`, or undefined when the pattern has no `*` or does not match. */
function patternCapture(pattern: string, key: string): string | undefined {
  const star = pattern.indexOf("*");
  if (star < 0 || !key.startsWith(pattern.slice(0, star)) || !key.endsWith(pattern.slice(star + 1))) return undefined;
  return key.slice(star, key.length - (pattern.length - star - 1));
}

function resolveExportsTable(entry: WorkspacePackage, table: Record<string, unknown>, key: string): string | undefined {
  const lookup = Object.keys(table).some((name) => name.startsWith(".")) ? table : { ".": table };
  const exact = key in lookup ? probeTargets(entry, lookup[key]) : undefined;
  if (exact) return exact;
  for (const [pattern, value] of Object.entries(lookup)) {
    const captured = patternCapture(pattern, key);
    const found = captured === undefined ? undefined : probeTargets(entry, value, captured);
    if (found) return found;
  }
  return undefined;
}

function resolveWorkspace(specifier: string, entry: WorkspacePackage): string | undefined {
  const subpath = specifier.slice(entry.name.length);
  const exportsField = entry.exports;
  if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
    const found = resolveExportsTable(entry, exportsField as Record<string, unknown>, subpath ? `.${subpath}` : ".");
    if (found) return found;
  } else if (typeof exportsField === "string" && !subpath) {
    return probe(resolve(entry.dir, exportsField));
  }
  return probe(resolve(entry.dir, subpath ? subpath.slice(1) : "index"));
}

function literalTarget(root: string, literal: string, from: string): string | undefined {
  if (literal.includes("://") || literal.startsWith("data:") || literal.startsWith("node:")) return undefined;
  const candidates = literal.startsWith(".") ? [resolve(dirname(from), literal)]
    : isAbsolute(literal) ? [] : [resolve(root, literal), resolve(dirname(from), literal)];
  for (const candidate of candidates) {
    const within = relative(root, candidate);
    if (within.startsWith("..") || within.split(sep).includes("node_modules")) continue;
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

const scanners = new Map<string, InstanceType<typeof Bun.Transpiler>>();
function scannerFor(file: string): InstanceType<typeof Bun.Transpiler> {
  const loader = file.endsWith(".tsx") ? "tsx" : /\.(?:ts|mts)$/.test(file) ? "ts" : file.endsWith("jsx") ? "jsx" : "js";
  let scanner = scanners.get(loader);
  if (!scanner) scanners.set(loader, scanner = new Bun.Transpiler({ loader }));
  return scanner;
}

function packageName(specifier: string): string {
  return specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!;
}

class SourceGraphWalker {
  readonly included = new Set<string>();
  readonly unresolved = new Set<string>();
  private readonly visited = new Set<string>();
  private readonly queue: string[] = [];
  private readonly root: string;
  private readonly packages: Map<string, WorkspacePackage>;

  constructor(root: string, packages: Map<string, WorkspacePackage>) {
    this.root = root;
    this.packages = packages;
  }

  enqueue(absolute: string): void {
    if (this.visited.has(absolute)) return;
    this.visited.add(absolute);
    this.included.add(toPosix(relative(this.root, absolute)));
    if (CODE_EXTENSIONS.some((extension) => absolute.endsWith(extension))) this.queue.push(absolute);
  }

  walk(): void {
    for (let index = 0; index < this.queue.length; index++) this.scan(this.queue[index]!);
  }

  // Runtime reads of data next to code (track guides, catalogs, migrations) are invisible to the import
  // scan, so every touched package contributes its non-test data files.
  addDataFiles(): void {
    const included = [...this.included];
    const touched = [...this.packages.values()].filter((entry) => {
      const prefix = `${toPosix(relative(this.root, entry.dir))}/`;
      return included.some((file) => file.startsWith(prefix));
    });
    for (const entry of touched) {
      for (const file of listFiles(entry.dir, this.root)) {
        if (DATA_EXTENSIONS.test(file) && !TEST_DATA_DIRECTORY.test(file) && !TSCONFIG_FILE.test(file)) this.included.add(file);
      }
    }
  }

  private scan(file: string): void {
    const source = readFileSync(file, "utf8");
    for (const specifier of this.importsOf(file, source)) this.follow(file, specifier);
    for (const match of source.matchAll(literalPattern)) {
      const target = literalTarget(this.root, match[1]!, file);
      if (target) this.enqueue(target);
    }
    for (const match of source.matchAll(urlPattern)) {
      const target = probe(resolve(dirname(file), match[1]!));
      if (target) this.enqueue(target);
    }
  }

  private importsOf(file: string, source: string): string[] {
    try {
      return scannerFor(file).scanImports(source).map((entry) => entry.path);
    } catch {
      // Unparseable source cannot be scanned; fall back to the literals plus the whole directory.
      for (const sibling of listFiles(dirname(file), this.root)) this.enqueue(resolve(this.root, sibling));
      return [];
    }
  }

  private follow(file: string, specifier: string): void {
    if (builtins.has(specifier) || specifier.startsWith("node:") || specifier.startsWith("bun:")) return;
    if (specifier.startsWith(".") || isAbsolute(specifier)) {
      const found = probe(resolve(dirname(file), specifier));
      if (found) this.enqueue(found);
      else this.markUnresolved(file, specifier);
      return;
    }
    const workspace = this.packages.get(packageName(specifier));
    if (!workspace) return; // Third-party package: covered by bun.lock.
    const found = resolveWorkspace(specifier, workspace);
    if (found) {
      this.enqueue(found);
      return;
    }
    this.markUnresolved(file, specifier);
    this.includePackage(workspace);
  }

  private markUnresolved(file: string, specifier: string): void {
    this.unresolved.add(`${toPosix(relative(this.root, file))} -> ${specifier}`);
  }

  private includePackage(entry: WorkspacePackage): void {
    for (const file of listFiles(entry.dir, this.root)) {
      if (TEST_SOURCE_DIRECTORY.test(file) || TEST_SOURCE_FILE.test(file)) continue;
      this.enqueue(resolve(this.root, file));
    }
  }
}

export function collectSourceGraph(root: string, entries: string[]): SourceGraph {
  const walker = new SourceGraphWalker(root, new Map(workspacePackages(root).map((entry) => [entry.name, entry])));
  for (const entry of entries) {
    const absolute = resolve(root, entry);
    if (!isFile(absolute)) throw new Error(`Source graph entry is missing: ${entry}`);
    walker.enqueue(absolute);
  }
  walker.walk();
  walker.addDataFiles();
  return { files: [...walker.included].sort(), unresolved: [...walker.unresolved].sort() };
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
