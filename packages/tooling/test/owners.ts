import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

export const SUITES = ["unit", "tooling", "integration", "e2e"] as const;
export type Suite = (typeof SUITES)[number];

interface TestPreloads {
  /** Preloaded for every suite, including unit. */
  all: string[];
  /** Preloaded for tooling, integration and e2e suites only. */
  nonUnit: string[];
}

export interface TestOwner {
  name: string;
  root: string;
  testRoot?: string;
  disabled?: boolean;
  /** Module specifiers from `raceiq.testPreloads` in the owner's package.json. */
  preloads: TestPreloads;
  /** Package names declared in the owner's dependencies/devDependencies. */
  declaredDependencies: string[];
  /** Concurrent processes for the integration suite, each with its own DATA_DIR. */
  integrationShards: number;
}

export function ownerTestRoot(owner: TestOwner): string {
  return owner.testRoot ?? `${owner.root}/test`;
}

function workspacePatterns(root: string): string[] {
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    workspaces?: string[] | { packages?: string[] };
  };
  const workspaces = manifest.workspaces;
  return Array.isArray(workspaces) ? workspaces : workspaces?.packages ?? [];
}

export function discoverTestOwners(root: string, options: { includeDisabled?: boolean } = {}): TestOwner[] {
  const owners: TestOwner[] = [];
  for (const pattern of workspacePatterns(root)) {
    for (const manifestPath of new Bun.Glob(`${pattern.replace(/\\/g, "/")}/package.json`).scanSync({ cwd: root, onlyFiles: true })) {
      const ownerRoot = manifestPath.slice(0, -"/package.json".length);
      const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), "utf8")) as {
        name?: string;
        raceiq?: { testOwner?: boolean; testRoot?: string; testPreloads?: Partial<TestPreloads>; integrationShards?: unknown };
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const disabled = manifest.raceiq?.testOwner === false;
      if (!manifest.name || (disabled && !options.includeDisabled)) continue;
      const normalizedRoot = ownerRoot.replaceAll("\\", "/");
      if (normalizedRoot === ".." || normalizedRoot.startsWith("../") || resolve(root, normalizedRoot) !== resolve(root, manifestPath, "../")) continue;
      const testRoot = relative(root, resolve(root, normalizedRoot, manifest.raceiq?.testRoot ?? "test")).replaceAll(sep, "/");
      if (testRoot !== normalizedRoot && !testRoot.startsWith(`${normalizedRoot}/`)) {
        throw new Error(`${manifestPath}: raceiq.testRoot must stay inside ${normalizedRoot}`);
      }
      const integrationShards = manifest.raceiq?.integrationShards ?? 1;
      if (typeof integrationShards !== "number" || !Number.isInteger(integrationShards) || integrationShards < 1) {
        throw new Error(`${manifestPath}: raceiq.integrationShards must be a positive integer`);
      }
      owners.push({
        name: manifest.name,
        root: normalizedRoot,
        testRoot,
        ...(disabled ? { disabled: true } : {}),
        preloads: { all: manifest.raceiq?.testPreloads?.all ?? [], nonUnit: manifest.raceiq?.testPreloads?.nonUnit ?? [] },
        declaredDependencies: [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})],
        integrationShards,
      });
    }
  }
  const unique = new Map<string, TestOwner>();
  for (const owner of owners) unique.set(owner.root, owner);
  return [...unique.values()].sort((a, b) => a.root.localeCompare(b.root));
}

/** `tooling` has no folder: it exists only in workspaces that still list their tests. */
export const TIER_FOLDERS: Partial<Record<Suite, string>> = { unit: "unit", integration: "integration", e2e: "recording" };

/** One manifest puts the whole workspace in manifest form; without any, its tier folders decide. */
export function usesManifests(root: string, owner: TestOwner): boolean {
  return SUITES.some((suite) => existsSync(resolve(root, ownerTestRoot(owner), `${suite}-files.txt`)));
}

export function hasSuite(root: string, owner: TestOwner, suite: Suite): boolean {
  if (usesManifests(root, owner)) return existsSync(resolve(root, ownerTestRoot(owner), `${suite}-files.txt`));
  return readSuiteFiles(root, owner, suite).length > 0;
}

/** Test files below a repository directory, as sorted repository paths. */
export function testFilesUnder(root: string, directory: string): string[] {
  if (!existsSync(resolve(root, directory))) return [];
  return [...new Bun.Glob("**/*.test.{ts,tsx}").scanSync({ cwd: resolve(root, directory), onlyFiles: true })]
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !file.split("/").some((part) => part === "fixtures" || part === "artifacts" || part === "node_modules"))
    .map((file) => `${directory}/${file}`)
    .sort();
}

function folderSuiteFiles(root: string, owner: TestOwner, suite: Suite): string[] {
  const folder = TIER_FOLDERS[suite];
  return folder ? testFilesUnder(root, `${ownerTestRoot(owner)}/${folder}`) : [];
}

/** Resolves one manifest line to a repository path, rejecting anything but an existing test below `testRoot`. */
function listedTestPath(root: string, testRoot: string, location: string, line: string): string {
  const normalized = line.replaceAll("\\", "/");
  const absolute = resolve(root, normalized);
  const repoPath = relative(root, absolute).replaceAll(sep, "/");
  const prefix = `${testRoot}/`;
  if (repoPath !== normalized || !repoPath.startsWith(prefix) || repoPath === prefix.slice(0, -1)) {
    throw new Error(`${location}: path must stay inside ${prefix}: ${line}`);
  }
  if (!/\.test\.tsx?$/.test(repoPath)) throw new Error(`${location}: invalid test path: ${line}`);
  if (!existsSync(absolute)) throw new Error(`${location}: listed test file does not exist: ${repoPath}`);
  return repoPath;
}

function manifestSuiteFiles(root: string, owner: TestOwner, suite: Suite): string[] {
  const testRoot = ownerTestRoot(owner).replaceAll("\\", "/");
  const manifestRelative = `${testRoot}/${suite}-files.txt`;
  const manifest = resolve(root, manifestRelative);
  if (!existsSync(manifest)) return [];
  const files: string[] = [];
  const seen = new Set<string>();
  const text = readFileSync(manifest, "utf8");
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const location = `${manifestRelative}:${index + 1}`;
    const repoPath = listedTestPath(root, testRoot, location, line);
    if (seen.has(repoPath)) throw new Error(`${location}: duplicate path: ${line}`);
    seen.add(repoPath);
    files.push(repoPath);
  }
  if (files.length === 0) throw new Error(`${manifestRelative}: no test files`);
  return files;
}

export function readSuiteFiles(root: string, owner: TestOwner, suite: Suite): string[] {
  return usesManifests(root, owner) ? manifestSuiteFiles(root, owner, suite) : folderSuiteFiles(root, owner, suite);
}
