import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { checkTestShards, suiteScriptErrors, unownedTests } from "../check-shards";
import { discoverTestOwners, readSuiteFiles, SUITES } from "../owners";

interface OwnerFixture {
  root: string;
  name?: string;
  raceiq?: { testOwner?: boolean; testRoot?: string };
  scripts?: Record<string, string>;
  tests?: string[];
}

function withWorkspace(owners: OwnerFixture[], run: (root: string) => void, rootTests: string[] = []): void {
  const root = mkdtempSync(resolve(tmpdir(), "raceiq-test-shards-"));
  try {
    writeFileSync(resolve(root, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*", "apps/*"] }));
    for (const owner of owners) {
      const dir = resolve(root, owner.root);
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, "package.json"), JSON.stringify({ name: owner.name ?? `@test/${owner.root.replaceAll("/", "-")}`, raceiq: owner.raceiq, scripts: owner.scripts }));
      for (const file of owner.tests ?? []) {
        const path = resolve(dir, file);
        mkdirSync(resolve(path, ".."), { recursive: true });
        writeFileSync(path, "");
      }
    }
    for (const file of rootTests) {
      const path = resolve(root, file);
      mkdirSync(resolve(path, ".."), { recursive: true });
      writeFileSync(path, "");
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("test shard coverage", () => {
  test("names test files outside every owner's test directory", () => {
    withWorkspace([{ root: "packages/one", tests: ["test/unit/a.test.ts"] }], (root) => {
      const files = ["packages/one/test/unit/a.test.ts", "packages/one/src/stray.test.ts", "scripts/stray.test.tsx", "apps/e2e/tests/page.spec.ts"];
      expect(unownedTests(root, files)).toEqual(["packages/one/src/stray.test.ts", "scripts/stray.test.tsx"]);
    });
  });
  test("accepts workspace-local tests assigned exactly once", () => {
    withWorkspace(
      [
        { root: "packages/one", tests: ["test/unit/a.test.ts", "test/unit/b.test.ts"] },
        { root: "apps/two", tests: ["test/integration/c.test.tsx", "test/recording/d.test.ts"] },
      ],
      (root) => expect(checkTestShards(root)).toEqual({ testCount: 4, suiteCounts: { unit: 2, integration: 1, recording: 1 } }),
    );
  });

  test("discovers additional workspaces without owner lists", () => {
    withWorkspace(
      [{ root: "packages/new-game", tests: ["test/unit/new.test.ts"] }],
      (root) => expect(checkTestShards(root).testCount).toBe(1),
    );
  });

  test("assigns a nested test workspace once without making its SDK a test owner", () => {
    withWorkspace([
      { root: "packages/game", raceiq: { testOwner: false } },
      {
        root: "packages/game/test",
        raceiq: { testRoot: "." },
        tests: ["unit/native.test.ts", "node_modules/dependency/test/private.test.ts"],
      },
    ], (root) => {
      writeFileSync(resolve(root, "package.json"), JSON.stringify({ workspaces: ["packages/*", "packages/game/test"] }));
      expect(checkTestShards(root)).toEqual({ testCount: 1, suiteCounts: { unit: 1, integration: 0, recording: 0 } });
    });
  });

  test("rejects a configured test root outside its workspace", () => {
    withWorkspace([{ root: "packages/game", raceiq: { testRoot: "../outside" } }],
      (root) => expect(() => checkTestShards(root)).toThrow("raceiq.testRoot must stay inside packages/game"));
  });

  const lookup = (root: string) => {
    const [owner] = discoverTestOwners(root);
    return Object.fromEntries(SUITES.map((suite) => [suite, readSuiteFiles(root, owner!, suite)]));
  };

  test("reads suites from tier folders, including a test added later", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/unit/one.test.ts", "test/integration/db/two.test.ts", "test/recording/three.test.ts"] }], (root) => {
      expect(lookup(root)).toEqual({
        unit: ["packages/game/test/unit/one.test.ts"],
        integration: ["packages/game/test/integration/db/two.test.ts"],
        recording: ["packages/game/test/recording/three.test.ts"],
      });
      writeFileSync(resolve(root, "packages/game/test/unit/added.test.ts"), "");
      expect(checkTestShards(root).suiteCounts).toEqual({ unit: 2, integration: 1, recording: 1 });
    });
  });

  test("names the tier folders for a test outside them", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/unit/one.test.ts", "test/old-place.test.ts"] }],
      (root) => expect(() => checkTestShards(root)).toThrow(
        "packages/game/test/old-place.test.ts: not in a tier folder; move it into packages/game/test/unit/, packages/game/test/integration/, packages/game/test/recording/",
      ));
  });

  test("names suites and package scripts that do not match, leaving disabled owners to their nested package", () => {
    withWorkspace([
      { root: "packages/one", scripts: { "test:unit": "run" }, tests: ["test/unit/a.test.ts", "test/recording/b.test.ts"] },
      { root: "packages/two", tests: ["test/integration/a.test.ts"] },
      { root: "packages/three", scripts: { "test:unit": "run", "test:recording": "run" }, tests: ["test/unit/a.test.ts"] },
      { root: "packages/game", raceiq: { testOwner: false }, tests: ["test/unit/c.test.ts"] },
    ], (root) => expect(suiteScriptErrors(root)).toEqual([
      '@test/packages-one: has recording tests but no "test:recording" script in packages/one/package.json',
      '@test/packages-three: has a "test:recording" script but no recording tests; remove it from packages/three/package.json',
      '@test/packages-two: has integration tests but no "test:integration" script in packages/two/package.json',
    ]));
  });

  test("rejects ordinary root tests outside owner roots", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/unit/one.test.ts"] }],
      (root) => expect(() => checkTestShards(root)).toThrow("ordinary test is outside an owner test root"), ["test/orphan.test.ts"]);
  });
});
