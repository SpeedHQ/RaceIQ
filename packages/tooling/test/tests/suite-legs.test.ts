import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import timings from "../integration-timings.json";
import { discoverTestOwners, readSuiteFiles } from "../owners";
import { assignLegs, integrationLeg } from "../suite-legs";

const root = resolve(import.meta.dir, "../../../..");
const files = discoverTestOwners(root).flatMap((owner) => readSuiteFiles(root, owner, "integration"));

test("three legs run every integration file of all packages exactly once", () => {
  const assigned = [1, 2, 3].flatMap((index) => [...integrationLeg(root, `${index}/3`).files]);
  expect(assigned.sort()).toEqual([...files].sort());
});

test("no leg holds two whole-recording replays", () => {
  for (const leg of assignLegs(files, timings, 3).legs) {
    expect(leg.filter((file) => timings.wholeRecordingReplays.includes(file)).length).toBeLessThanOrEqual(1);
  }
});

test("the split does not depend on the order of the files", () => {
  expect(assignLegs([...files].reverse(), timings, 3)).toEqual(assignLegs(files, timings, 3));
});

test("a file without a time counts as the median and is reported", () => {
  const seconds = { long: 10, middle: 4, short: 1 };
  const assignment = assignLegs(["long", "middle", "short", "new"], { wholeRecordingReplays: [], seconds }, 2);
  expect(assignment.untimed).toEqual(["new"]);
  expect(assignment.legs).toEqual([["long"], ["middle", "new", "short"]]);
});

test("a leg outside the count is rejected", () => {
  expect(() => integrationLeg(root, "4/3")).toThrow("RACEIQ_TEST_LEG");
});

function runFixture(testBody: string, leg: string | undefined): { status: number | null; output: string } {
  const fixture = mkdtempSync(resolve(tmpdir(), "raceiq-suite-legs-"));
  try {
    mkdirSync(resolve(fixture, "packages/tooling/test"), { recursive: true });
    for (const file of ["run-suite.ts", "suite-legs.ts", "check-shards.ts", "list-test-files.ts", "owners.ts"]) {
      writeFileSync(resolve(fixture, "packages/tooling/test", file), readFileSync(resolve(import.meta.dir, "..", file)));
    }
    writeFileSync(resolve(fixture, "packages/tooling/test/integration-timings.json"), JSON.stringify({ wholeRecordingReplays: [], seconds: {} }));
    mkdirSync(resolve(fixture, "packages/tooling/node_modules/@raceiq"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../../../test-support"), resolve(fixture, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
    writeFileSync(resolve(fixture, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
    mkdirSync(resolve(fixture, "packages/owner/test"), { recursive: true });
    writeFileSync(resolve(fixture, "packages/owner/package.json"), JSON.stringify({ name: "@fixture/owner" }));
    writeFileSync(resolve(fixture, "packages/owner/test/integration-files.txt"), "packages/owner/test/only.test.ts\n");
    writeFileSync(resolve(fixture, "packages/owner/test/only.test.ts"), `import { test } from "bun:test";\ntest("only", () => { ${testBody} });\n`);
    const child = Bun.spawnSync([process.execPath, "packages/tooling/test/run-suite.ts", "integration", "--package", "@fixture/owner"], {
      cwd: fixture,
      env: { ...process.env, RACEIQ_TEST_LEG: leg, RACEIQ_TEST_SELECTION: undefined, RACEIQ_TEST_REPORT_DIR: "reports" },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { status: child.exitCode, output: child.stdout.toString() + child.stderr.toString() };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test("a leg without files of a package succeeds with a message", () => {
  const { status, output } = runFixture(`throw new Error("must not run")`, "2/2");
  expect(status, output).toBe(0);
  expect(output).toContain("leg 2/2: no files to run");
});

test("without a leg every file runs", () => {
  const { status, output } = runFixture("", undefined);
  expect(status, output).toBe(0);
  expect(output).toContain("1 pass");
});

test("a killed test process fails the leg and names its file", () => {
  const { status, output } = runFixture(`process.kill(process.pid, "SIGKILL")`, "1/1");
  expect(status, output).not.toBe(0);
  expect(output).toContain("while running packages/owner/test/only.test.ts");
});
