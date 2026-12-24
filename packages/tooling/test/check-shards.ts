import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { listTestFiles } from "./list-test-files";
import { discoverTestOwners, hasSuite, ownerTestRoot, readSuiteFiles, SUITES, testFilesUnder, TIER_FOLDERS, usesManifests, type Suite, type TestOwner } from "./owners";

interface Assignment {
  location: string;
  suite: Suite;
  owner: string;
}

export interface ShardCoverage {
  suiteCounts: Record<Suite, number>;
  testCount: number;
}

function unassigned(root: string, owner: TestOwner, file: string): string {
  const folders = Object.values(TIER_FOLDERS).map((folder) => `${ownerTestRoot(owner)}/${folder}/`);
  if (!usesManifests(root, owner)) return `${file}: not in a tier folder; move it into ${folders.join(", ")}`;
  if (!folders.some((folder) => file.startsWith(folder))) return `${file}: not assigned to a test suite`;
  return `${file}: not assigned to a test suite. ${owner.root} has suite manifests, so its folders decide nothing: list the file, or delete every manifest`;
}

export function checkTestShards(root = resolve(import.meta.dir, "../../..")): ShardCoverage {
  const assignments = new Map<string, Assignment>();
  const errors: string[] = [];
  const suiteCounts = Object.fromEntries(SUITES.map((suite) => [suite, 0])) as Record<Suite, number>;
  const owners = discoverTestOwners(root);
  const ownerTests = new Map<string, TestOwner>();

  for (const owner of owners) {
    const testRoot = ownerTestRoot(owner);
    for (const file of testFilesUnder(root, testRoot)) ownerTests.set(file, owner);
    for (const suite of SUITES) {
      const manifestRelativePath = `${testRoot}/${suite}-files.txt`;
      try {
        const files = readSuiteFiles(root, owner, suite);
        for (const file of files) {
          const previous = assignments.get(file);
          const location = `${manifestRelativePath}`;
          if (previous) {
            errors.push(`${file}: listed more than once (${previous.location}, ${location})`);
            continue;
          }
          assignments.set(file, { location, suite, owner: owner.name });
          suiteCounts[suite] += 1;
        }
      } catch (error) {
        if (!existsSync(resolve(root, manifestRelativePath))) continue;
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  const discovered = [...ownerTests.keys()].sort();
  for (const file of discovered) if (!assignments.has(file)) errors.push(unassigned(root, ownerTests.get(file)!, file));
  for (const [file, assignment] of assignments) {
    if (!ownerTests.has(file)) errors.push(`${assignment.location}: listed path is not an ordinary test file: ${file}`);
  }
  for (const file of testFilesUnder(root, "test")) {
    if (!ownerTests.has(file)) errors.push(`${file}: ordinary test is outside an owner test root`);
  }

  if (errors.length > 0) {
    throw new Error(`Test shard coverage failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  }
  return { suiteCounts, testCount: discovered.length };
}

/** Test files outside every owner's test root, which no suite can run. */
export function unownedTests(root: string, files: string[]): string[] {
  const testRoots = discoverTestOwners(root).map(ownerTestRoot);
  return files.filter((file) => /\.test\.tsx?$/.test(file) && !testRoots.some((testRoot) => file.startsWith(`${testRoot}/`)));
}

/** CI runs a suite through the package's script of this name, so tests without it never run there. */
const SUITE_SCRIPTS: Record<Suite, string> = { unit: "test:unit", tooling: "test:tooling", integration: "test:integration", e2e: "test:e2e:recordings" };

export function missingSuiteScripts(root: string): string[] {
  return discoverTestOwners(root).flatMap((owner) => {
    const { scripts = {} } = JSON.parse(readFileSync(resolve(root, owner.root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    return SUITES.filter((suite) => !scripts[SUITE_SCRIPTS[suite]] && hasSuite(root, owner, suite))
      .map((suite) => `${owner.name}: has ${suite} tests but no "${SUITE_SCRIPTS[suite]}" script in ${owner.root}/package.json`);
  });
}

if (import.meta.main) {
  try {
    const coverage = checkTestShards();
    const root = resolve(import.meta.dir, "../../..");
    const unscripted = missingSuiteScripts(root);
    if (unscripted.length > 0) throw new Error(`Tests that CI never runs:\n${unscripted.map((line) => `- ${line}`).join("\n")}`);
    const unowned = unownedTests(root, listTestFiles(root).filter((file) => existsSync(resolve(root, file))));
    if (unowned.length > 0) {
      throw new Error(`Tests that no suite runs:\n${unowned.map((file) => `- ${file}: move it into a workspace's test/unit, test/integration or test/recording`).join("\n")}`);
    }
    console.log(
      `All ${coverage.testCount} ordinary tests are assigned exactly once ` +
        `(${SUITES.map((suite) => `${coverage.suiteCounts[suite]} ${suite}`).join(", ")}).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
