import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { checkTestShards, missingSuiteScripts, unownedTests } from "../check-shards";
import { discoverTestOwners, readSuiteFiles, SUITES } from "../owners";

interface OwnerFixture {
  root: string;
  name?: string;
  raceiq?: { testOwner?: boolean; testRoot?: string };
  scripts?: Record<string, string>;
  tests?: string[];
  manifests?: Partial<Record<"unit" | "tooling" | "integration" | "e2e", string[]>>;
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
      for (const [suite, files] of Object.entries(owner.manifests ?? {})) {
        const path = resolve(dir, owner.raceiq?.testRoot ?? "test", `${suite}-files.txt`);
        mkdirSync(resolve(path, ".."), { recursive: true });
        writeFileSync(path, files.join("\n"));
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

const standard = (root: string, entries: Record<string, string[]>) => ({
  root,
  tests: Object.values(entries).flat(),
  manifests: Object.fromEntries(Object.entries(entries).map(([suite, files]) => [suite, files.map((file) => `${root}/${file}`)])),
});

describe("test shard coverage", () => {
  test("names test files outside every owner's test directory", () => {
    withWorkspace([standard("packages/one", { unit: ["test/unit.test.ts"] })], (root) => {
      const files = ["packages/one/test/unit.test.ts", "packages/one/src/stray.test.ts", "scripts/stray.test.tsx", "apps/e2e/tests/page.spec.ts"];
      expect(unownedTests(root, files)).toEqual(["packages/one/src/stray.test.ts", "scripts/stray.test.tsx"]);
    });
  });
  test("accepts workspace-local tests assigned exactly once", () => {
    withWorkspace(
      [
        standard("packages/one", { unit: ["test/unit.test.ts"], tooling: ["test/tool.test.ts"] }),
        standard("apps/two", { integration: ["test/integration.test.tsx"], e2e: ["test/e2e.test.ts"] }),
      ],
      (root) => expect(checkTestShards(root)).toEqual({ testCount: 4, suiteCounts: { unit: 1, tooling: 1, integration: 1, e2e: 1 } }),
    );
  });

  test("discovers additional workspaces without owner lists", () => {
    withWorkspace(
      [standard("packages/new-game", { unit: ["test/new.test.ts"] })],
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
        manifests: { unit: ["packages/game/test/unit/native.test.ts"] },
      },
    ], (root) => {
      writeFileSync(resolve(root, "package.json"), JSON.stringify({ workspaces: ["packages/*", "packages/game/test"] }));
      expect(checkTestShards(root)).toEqual({ testCount: 1, suiteCounts: { unit: 1, tooling: 0, integration: 0, e2e: 0 } });
    });
  });

  test("rejects a configured test root outside its workspace", () => {
    withWorkspace([{ root: "packages/game", raceiq: { testRoot: "../outside" } }],
      (root) => expect(() => checkTestShards(root)).toThrow("raceiq.testRoot must stay inside packages/game"));
  });

  test("rejects parent-source assignment from a workspace-root test tree", () => {
    withWorkspace([{
      root: "packages/game",
      raceiq: { testRoot: "." },
      tests: ["unit/native.test.ts"],
      manifests: { unit: ["packages/other/native.test.ts"] },
    }], (root) => expect(() => checkTestShards(root)).toThrow("path must stay inside packages/game/"));
  });

  test("rejects an unassigned colocated test", () => {
    withWorkspace(
      [{
        root: "packages/game",
        tests: ["test/assigned.test.ts", "test/missing.test.ts"],
        manifests: { unit: ["packages/game/test/assigned.test.ts"] },
      }],
      (root) => expect(() => checkTestShards(root)).toThrow("packages/game/test/missing.test.ts: not assigned"),
    );
  });

  test("rejects cross-owner assignment", () => {
    withWorkspace(
      [
        standard("packages/one", { unit: ["test/one.test.ts"] }),
        { root: "packages/two", tests: ["test/two.test.ts"], manifests: { unit: ["packages/one/test/one.test.ts", "packages/two/test/two.test.ts"] } },
      ],
      (root) => expect(() => checkTestShards(root)).toThrow("path must stay inside packages/two/test/") ,
    );
  });

  test("rejects traversal", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/ok.test.ts"], manifests: { unit: ["../../test/ok.test.ts"] } }],
      (root) => expect(() => checkTestShards(root)).toThrow("path must stay inside packages/game/test/"));
  });

  test("rejects duplicate suite assignment", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/one.test.ts"], manifests: { unit: ["packages/game/test/one.test.ts"], integration: ["packages/game/test/one.test.ts"] } }],
      (root) => expect(() => checkTestShards(root)).toThrow("listed more than once"));
  });

  test("rejects stale manifest entries", () => {
    withWorkspace([{ root: "packages/game", tests: [], manifests: { unit: ["packages/game/test/deleted.test.ts"] } }],
      (root) => expect(() => checkTestShards(root)).toThrow("listed test file does not exist"));
  });

  test("rejects present empty manifest", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/one.test.ts"], manifests: { unit: [] } }],
      (root) => expect(() => checkTestShards(root)).toThrow("packages/game/test/unit-files.txt: no test files"));
  });

  test("allows absent suite manifests", () => {
    withWorkspace([standard("packages/game", { unit: ["test/one.test.ts"] })],
      (root) => expect(checkTestShards(root).suiteCounts).toEqual({ unit: 1, tooling: 0, integration: 0, e2e: 0 }));
  });

  const lookup = (root: string) => {
    const [owner] = discoverTestOwners(root);
    return Object.fromEntries(SUITES.map((suite) => [suite, readSuiteFiles(root, owner!, suite)]));
  };

  test("lets a manifest decide over the folder a test sits in", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/unit/one.test.ts"], manifests: { integration: ["packages/game/test/unit/one.test.ts"] } }],
      (root) => expect(lookup(root)).toEqual({ unit: [], tooling: [], integration: ["packages/game/test/unit/one.test.ts"], e2e: [] }));
  });

  test("reads suites from tier folders, including a test added later", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/unit/one.test.ts", "test/integration/db/two.test.ts", "test/recording/three.test.ts"] }], (root) => {
      expect(lookup(root)).toEqual({
        unit: ["packages/game/test/unit/one.test.ts"],
        tooling: [],
        integration: ["packages/game/test/integration/db/two.test.ts"],
        e2e: ["packages/game/test/recording/three.test.ts"],
      });
      writeFileSync(resolve(root, "packages/game/test/unit/added.test.ts"), "");
      expect(checkTestShards(root).suiteCounts).toEqual({ unit: 2, tooling: 0, integration: 1, e2e: 1 });
    });
  });

  test("names the tier folders for a test outside them", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/unit/one.test.ts", "test/old-place.test.ts"] }],
      (root) => expect(() => checkTestShards(root)).toThrow(
        "packages/game/test/old-place.test.ts: not in a tier folder; move it into packages/game/test/unit/, packages/game/test/integration/, packages/game/test/recording/",
      ));
  });

  test("rejects a workspace that mixes manifests and tier folders", () => {
    withWorkspace([{ root: "packages/game", tests: ["test/one.test.ts", "test/unit/two.test.ts"], manifests: { unit: ["packages/game/test/one.test.ts"] } }],
      (root) => expect(() => checkTestShards(root)).toThrow("packages/game has suite manifests, so its folders decide nothing"));
  });

  test("names suites that no package script runs, leaving disabled owners to their nested package", () => {
    withWorkspace([
      { root: "packages/one", scripts: { "test:unit": "run" }, tests: ["test/unit/a.test.ts", "test/recording/b.test.ts"] },
      { root: "packages/two", tests: ["test/a.test.ts"], manifests: { integration: ["packages/two/test/a.test.ts"] } },
      { root: "packages/game", raceiq: { testOwner: false }, tests: ["test/unit/c.test.ts"] },
    ], (root) => expect(missingSuiteScripts(root)).toEqual([
      '@test/packages-one: has e2e tests but no "test:e2e:recordings" script in packages/one/package.json',
      '@test/packages-two: has integration tests but no "test:integration" script in packages/two/package.json',
    ]));
  });

  test("rejects ordinary root tests outside owner roots", () => {
    withWorkspace([standard("packages/game", { unit: ["test/one.test.ts"] })],
      (root) => expect(() => checkTestShards(root)).toThrow("ordinary test is outside an owner test root"), ["test/orphan.test.ts"]);
  });
});
