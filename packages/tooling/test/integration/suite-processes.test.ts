import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { longestFirst, processesFor } from "../suite-processes";


function runFixture(testBody: string, ci: string | undefined): { status: number | null; output: string } {
  const fixture = mkdtempSync(resolve(tmpdir(), "raceiq-suite-processes-"));
  try {
    mkdirSync(resolve(fixture, "packages/tooling/test"), { recursive: true });
    for (const file of ["run-suite.ts", "suite-processes.ts", "check-shards.ts", "list-test-files.ts", "owners.ts"]) {
      writeFileSync(resolve(fixture, "packages/tooling/test", file), readFileSync(resolve(import.meta.dir, "..", file)));
    }
    writeFileSync(resolve(fixture, "packages/tooling/test/integration-timings.json"), JSON.stringify({ wholeRecordingReplays: [], seconds: {} }));
    mkdirSync(resolve(fixture, "packages/tooling/node_modules/@raceiq"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../../../test-support"), resolve(fixture, "packages/tooling/node_modules/@raceiq/test-support"), "junction");
    writeFileSync(resolve(fixture, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
    mkdirSync(resolve(fixture, "packages/owner/test/integration"), { recursive: true });
    writeFileSync(resolve(fixture, "packages/owner/package.json"), JSON.stringify({ name: "@fixture/owner" }));
    writeFileSync(resolve(fixture, "packages/owner/test/integration/only.test.ts"), `import { test } from "bun:test";\ntest("only", () => { ${testBody} });\n`);
    const child = Bun.spawnSync([process.execPath, "packages/tooling/test/run-suite.ts", "integration", "--package", "@fixture/owner"], {
      cwd: fixture,
      env: { ...process.env, CI: ci, RACEIQ_TEST_REPORT_DIR: "reports" },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { status: child.exitCode, output: child.stdout.toString() + child.stderr.toString() };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test("a passing file is reported", () => {
  const { status, output } = runFixture("", undefined);
  expect(status, output).toBe(0);
  expect(output).toContain("1 pass");
});

test("a killed test process fails the CI run and names its file", () => {
  const { status, output } = runFixture(`process.kill(process.pid, "SIGKILL")`, "true");
  expect(status, output).not.toBe(0);
  expect(output).toContain("while running packages/owner/test/integration/only.test.ts");
});

test("the number of processes follows the work, the threads and the free memory", () => {
  const names = Array.from({ length: 12 }, (_, index) => `file-${index}`);
  const slow = { wholeRecordingReplays: [], seconds: Object.fromEntries(names.map((name) => [name, 60])) };
  const machine = { threads: 32, freeBytes: 64 * 2 ** 30 };
  expect(processesFor(names, slow, machine)).toBe(8);
  expect(processesFor(names, slow, { ...machine, freeBytes: 6 * 2 ** 30 })).toBe(4);
  expect(processesFor(names, slow, { ...machine, freeBytes: 2 ** 30 })).toBe(1);
  expect(processesFor(names, { ...slow, wholeRecordingReplays: names.slice(0, 2) }, { ...machine, freeBytes: 11 * 2 ** 30 })).toBe(3);
  expect(processesFor(names, { wholeRecordingReplays: [], seconds: { "file-0": 20 } }, machine)).toBe(1);
});

test("the longest files start first, after files without a time", () => {
  expect(longestFirst(["short", "new", "long"], { wholeRecordingReplays: [], seconds: { short: 1, long: 9 } })).toEqual(["new", "long", "short"]);
});
