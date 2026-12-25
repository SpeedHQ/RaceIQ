import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

/** Each suite runs the tests below the folder of the same name in a workspace's test root. */
export const SUITES = ["unit", "integration", "recording"] as const;
export type Suite = (typeof SUITES)[number];

interface TestPreloads {
  /** Preloaded for every suite, including unit. */
  all: string[];
  /** Preloaded for integration and recording suites only. */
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

export function hasSuite(root: string, owner: TestOwner, suite: Suite): boolean {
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

export function readSuiteFiles(root: string, owner: TestOwner, suite: Suite): string[] {
  return testFilesUnder(root, `${ownerTestRoot(owner)}/${suite}`);
}
