import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { listTestFiles } from "./list-test-files";
import { discoverTestOwners, hasSuite, ownerTestRoot, readSuiteFiles, SUITES, testFilesUnder, type Suite } from "./owners";

export interface ShardCoverage {
  suiteCounts: Record<Suite, number>;
  testCount: number;
}

export function checkTestShards(root = resolve(import.meta.dir, "../../..")): ShardCoverage {
  const suiteCounts = Object.fromEntries(SUITES.map((suite) => [suite, 0])) as Record<Suite, number>;
  const errors: string[] = [];
  const assigned = new Set<string>();
  const ownerTests = new Map<string, string>();
  for (const owner of discoverTestOwners(root)) {
    const testRoot = ownerTestRoot(owner);
    // Owners are sorted by path, so a nested test package claims its files from the package around it.
    for (const file of testFilesUnder(root, testRoot)) ownerTests.set(file, testRoot);
    for (const suite of SUITES) {
      const files = readSuiteFiles(root, owner, suite);
      suiteCounts[suite] += files.length;
      for (const file of files) assigned.add(file);
    }
  }
  for (const [file, testRoot] of [...ownerTests].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!assigned.has(file)) errors.push(`${file}: not in a tier folder; move it into ${SUITES.map((suite) => `${testRoot}/${suite}/`).join(", ")}`);
  }
  for (const file of testFilesUnder(root, "test")) {
    if (!ownerTests.has(file)) errors.push(`${file}: ordinary test is outside an owner test root`);
  }
  if (errors.length > 0) {
    throw new Error(`Test shard coverage failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  }
  return { suiteCounts, testCount: ownerTests.size };
}

const DATABASE_DRIVER = /\bfrom\s+["'](bun:sqlite|libsql|@libsql\/client[^"']*|@duckdb\/node-api)["']/;

/** Unit rules that the source shows, so they fail before any test runs. */
export function unitRuleErrors(root: string): string[] {
  return discoverTestOwners(root).flatMap((owner) => readSuiteFiles(root, owner, "unit").flatMap((file) => {
    const source = readFileSync(resolve(root, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    const errors: string[] = [];
    if (/\bmock\.module\(/.test(source)) errors.push(`${file}: mock.module changes the module for later test files too; inject the dependency or use spyOn`);
    const driver = source.split("\n").find((line) => !/^\s*import\s+type\b/.test(line) && DATABASE_DRIVER.test(line));
    if (driver) errors.push(`${file}: imports a database driver; move it to test/integration`);
    return errors;
  }));
}

/** Test files outside every owner's test root, which no suite can run. */
export function unownedTests(root: string, files: string[]): string[] {
  const testRoots = discoverTestOwners(root).map(ownerTestRoot);
  return files.filter((file) => /\.test\.tsx?$/.test(file) && !testRoots.some((testRoot) => file.startsWith(`${testRoot}/`)));
}

/** CI runs a suite through the package's `test:<suite>` script: tests without it never run, and a script without tests fails. */
export function suiteScriptErrors(root: string): string[] {
  return discoverTestOwners(root).flatMap((owner) => {
    const { scripts = {} } = JSON.parse(readFileSync(resolve(root, owner.root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    return SUITES.filter((suite) => Boolean(scripts[`test:${suite}`]) !== hasSuite(root, owner, suite))
      .map((suite) => scripts[`test:${suite}`]
        ? `${owner.name}: has a "test:${suite}" script but no ${suite} tests; remove it from ${owner.root}/package.json`
        : `${owner.name}: has ${suite} tests but no "test:${suite}" script in ${owner.root}/package.json`);
  });
}

/** Fails when a suite would silently leave out a test file. */
export function assertEveryTestHasSuite(root: string): ShardCoverage {
  const coverage = checkTestShards(root);
  const unowned = unownedTests(root, listTestFiles(root).filter((file) => existsSync(resolve(root, file))));
  if (unowned.length > 0) {
    throw new Error(`Tests that no suite runs:\n${unowned.map((file) => `- ${file}: move it into a workspace's test/unit, test/integration or test/recording`).join("\n")}`);
  }
  return coverage;
}

if (import.meta.main) {
  try {
    const root = resolve(import.meta.dir, "../../..");
    const coverage = assertEveryTestHasSuite(root);
    const unitErrors = unitRuleErrors(root);
    if (unitErrors.length > 0) throw new Error(`Unit tests that break the unit rules:\n${unitErrors.map((line) => `- ${line}`).join("\n")}`);
    const scriptErrors = suiteScriptErrors(root);
    if (scriptErrors.length > 0) throw new Error(`Suite scripts that do not match the tests:\n${scriptErrors.map((line) => `- ${line}`).join("\n")}`);
    console.log(
      `All ${coverage.testCount} ordinary tests are assigned exactly once ` +
        `(${SUITES.map((suite) => `${coverage.suiteCounts[suite]} ${suite}`).join(", ")}).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
