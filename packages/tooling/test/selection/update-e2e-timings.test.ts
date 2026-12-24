import { describe, expect, test } from "bun:test";
import type { SpecTimings } from "@raceiq/tooling/ci/e2e-runner-plan";
import { updateTimings, type TimedRun } from "@raceiq/tooling/ci/update-e2e-timings";

type Report = TimedRun["reports"][number];

// Saved from Playwright 1.66 with retries on, shortened to one failure message and renamed to a RaceIQ project.
const savedReport = `{
  "config": { "rootDir": "/work/apps/e2e/tests", "shard": null, "version": "1.66.0" },
  "suites": [{
    "title": "../../../packages/race-strategy/test/e2e/a.spec.ts",
    "file": "../../../packages/race-strategy/test/e2e/a.spec.ts", "line": 0, "column": 0,
    "specs": [
      { "title": "passes", "ok": true, "tags": [], "id": "a-1", "file": "../../../packages/race-strategy/test/e2e/a.spec.ts", "line": 2, "column": 1, "tests": [
        { "timeout": 30000, "annotations": [], "expectedStatus": "passed", "projectId": "race-strategy", "projectName": "race-strategy", "status": "expected",
          "results": [{ "workerIndex": 0, "status": "passed", "duration": 12900, "errors": [], "retry": 0, "attachments": [] }] }] },
      { "title": "fails", "ok": false, "tags": [], "id": "a-2", "file": "../../../packages/race-strategy/test/e2e/a.spec.ts", "line": 3, "column": 1, "tests": [
        { "timeout": 30000, "annotations": [], "expectedStatus": "passed", "projectId": "race-strategy", "projectName": "race-strategy", "status": "unexpected",
          "results": [
            { "workerIndex": 0, "status": "failed", "duration": 1400, "errors": [{ "message": "Expected: 2" }], "retry": 0, "attachments": [] },
            { "workerIndex": 1, "status": "failed", "duration": 1700, "errors": [{ "message": "Expected: 2" }], "retry": 1, "attachments": [] }] }] },
      { "title": "skipped", "ok": true, "tags": [], "id": "a-3", "file": "../../../packages/race-strategy/test/e2e/a.spec.ts", "line": 4, "column": 6, "tests": [
        { "timeout": 30000, "annotations": [{ "type": "skip" }], "expectedStatus": "skipped", "projectId": "race-strategy", "projectName": "race-strategy", "status": "skipped",
          "results": [{ "workerIndex": 1, "status": "skipped", "duration": 0, "errors": [], "retry": 0, "attachments": [] }] }] }
    ],
    "suites": [{
      "title": "group", "file": "../../../packages/race-strategy/test/e2e/a.spec.ts", "line": 5, "column": 6,
      "specs": [{ "title": "flaky", "ok": true, "tags": [], "id": "a-4", "file": "../../../packages/race-strategy/test/e2e/a.spec.ts", "line": 5, "column": 32, "tests": [
        { "timeout": 30000, "annotations": [], "expectedStatus": "passed", "projectId": "race-strategy", "projectName": "race-strategy", "status": "flaky",
          "results": [
            { "workerIndex": 1, "status": "failed", "duration": 33400, "errors": [{ "message": "Expected: 1" }], "retry": 0, "attachments": [] },
            { "workerIndex": 2, "status": "passed", "duration": 47300, "errors": [], "retry": 1, "attachments": [] }] }] }]
    }]
  }],
  "errors": [],
  "stats": { "startTime": "2026-12-24T03:42:37.045Z", "duration": 97228.413, "expected": 1, "skipped": 1, "unexpected": 1, "flaky": 1 }
}`;

const raceSpec = "packages/race-strategy/test/e2e/a.spec.ts";
const previous: SpecTimings = { source: "", targetSecondsPerRunner: 450, featureOverheadSeconds: 20, seconds: {} };

function failedReport(): Report {
  return JSON.parse(savedReport);
}

function passedReport(): Report {
  const report = failedReport();
  report.suites[0]!.specs.splice(1, 1);
  report.stats.unexpected = 0;
  return report;
}

function report(project: string, path: string, seconds: number, shard: Report["config"]["shard"] = null): Report {
  const result = passedReport();
  const suite = result.suites[0]!;
  const spec = suite.specs[0]!;
  spec.file = `../../../${path}`;
  spec.tests[0]!.projectName = project;
  spec.tests[0]!.results[0]!.duration = seconds * 1000;
  suite.specs = [spec];
  suite.suites = [];
  result.config.shard = shard;
  return result;
}

const runs = (...reports: Report[][]): TimedRun[] => reports.map((items, index) => ({ id: `${index + 1}`, reports: items }));
const update = (timedRuns: TimedRun[], specs: string[], seconds: SpecTimings["seconds"] = {}) =>
  updateTimings({ ...previous, seconds }, timedRuns, specs, "2026-12-24");

describe("updateTimings", () => {
  test("counts passed attempts, not failed attempts or skipped tests", () => {
    const { timings, used } = update(runs([passedReport()], [passedReport()], [passedReport()]), [raceSpec]);
    expect(used).toEqual(["1", "2", "3"]);
    expect(timings.seconds).toEqual({ "race-strategy": { "a.spec.ts": 60 } });
    expect(timings.source).toBe("Median of 3 runs, 2026-12-24 (Build & Test 1, 2, 3)");
    expect(timings.targetSecondsPerRunner).toBe(450);
  });

  test("ignores runs with a failed test, a failed job, a missing shard or no report", () => {
    const { timings, used, ignored } = update([
      { id: "test", conclusion: "success", reports: [failedReport(), report("tunes", "apps/e2e/tests/tunes/acc.spec.ts", 9)] },
      { id: "job", conclusion: "failure", reports: [passedReport()] },
      { id: "shard", conclusion: "success", reports: [report("race-strategy", raceSpec, 9, { current: 1, total: 2 })] },
      { id: "empty", conclusion: "success", reports: [] },
    ], [raceSpec], { "race-strategy": { "a.spec.ts": 50 } });
    expect(used).toEqual([]);
    expect(ignored).toEqual([
      { id: "test", problem: "a test failed" },
      { id: "job", problem: "the run ended with failure" },
      { id: "shard", problem: "a shard has no report" },
      { id: "empty", problem: "it has no E2E timing report" },
    ]);
    expect(timings.seconds).toEqual({ "race-strategy": { "a.spec.ts": 50 } });
  });

  test("adds the shards of one run before taking the median over runs", () => {
    const sharded = (first: number, second: number) => [
      report("race-strategy", raceSpec, first, { current: 1, total: 2 }),
      report("race-strategy", raceSpec, second, { current: 2, total: 2 }),
    ];
    const { timings } = update(runs(sharded(10, 20), sharded(10, 30), sharded(400, 500)), [raceSpec]);
    expect(timings.seconds).toEqual({ "race-strategy": { "a.spec.ts": 40 } });
  });

  test("needs three values before it writes a time", () => {
    const newSpec = "packages/race-strategy/test/e2e/new.spec.ts";
    const both = [report("race-strategy", raceSpec, 9), report("race-strategy", newSpec, 9)];
    const { timings, unrecorded } = update(runs(both, both), [raceSpec, newSpec], { "race-strategy": { "a.spec.ts": 50 } });
    expect(timings.seconds).toEqual({ "race-strategy": { "a.spec.ts": 50 } });
    expect(unrecorded).toEqual([newSpec]);
  });

  test("drops files that no longer exist and sorts the rest", () => {
    const compare = "apps/e2e/tests/seeded/compare/channels.spec.ts";
    const items = [
      report("seeded-compare", compare, 30),
      report("race-strategy", "packages/race-strategy/test/e2e/b.spec.ts", 20),
      report("race-strategy", raceSpec, 10),
      report("race-strategy", "packages/race-strategy/test/e2e/removed.spec.ts", 10),
    ];
    const { timings } = update(runs(items, items, items), [compare, raceSpec, "packages/race-strategy/test/e2e/b.spec.ts"], { removed: { "old.spec.ts": 5 } });
    expect(JSON.stringify(timings.seconds)).toBe(JSON.stringify({
      "race-strategy": { "a.spec.ts": 10, "b.spec.ts": 20 },
      "seeded-compare": { "seeded/compare/channels.spec.ts": 30 },
    }));
  });

  test("records shared import specs under the feature that owns them and leaves out setup", () => {
    const paths = [
      "packages/game-lmu/test/e2e/browser/import.spec.ts",
      "apps/e2e/tests/seeded/analyse/core-flow.spec.ts",
      "apps/e2e/tests/seeded/dev-tools/server-import.spec.ts",
      "apps/e2e/tests/seeded/settings/storage.spec.ts",
    ];
    const setup = "apps/e2e/tests/setup/seeded-startup.spec.ts";
    const items = [...paths.map((path) => report("seeded-imports", path, 5)), report("seeded-setup", setup, 5)];
    const { timings, unrecorded } = update(runs(items, items, items), [...paths, setup]);
    expect(timings.seconds).toEqual({
      "game-lmu": { "browser/import.spec.ts": 5 },
      "seeded-analyse": { "seeded/analyse/core-flow.spec.ts": 5 },
      "seeded-live": { "seeded/dev-tools/server-import.spec.ts": 5 },
      settings: { "seeded/settings/storage.spec.ts": 5 },
    });
    expect(unrecorded).toEqual([]);
  });
});
