import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { evaluateRun, type JobNeed } from "@raceiq/tooling/ci/ci-result";

const run = (expected: Record<string, boolean>, results: Record<string, string>): Record<string, JobNeed> => ({
  plan: { result: "success", outputs: { verification: JSON.stringify({ expected }) } },
  ...Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result }])),
});

describe("CI result", () => {
  test.each([
    [true, "success", []],
    [true, "failure", ["test: failure"]],
    [true, "cancelled", ["test: cancelled"]],
    [true, "skipped", ["test: skipped, although required"]],
    [false, "skipped", []],
    [false, "success", []],
    [false, "failure", ["test: failure"]],
  ])("expected %p with result %s", (expected, result, problems) => {
    expect(evaluateRun(run({ test: expected }, { test: result }), false).problems).toEqual(problems);
  });

  test("names the job that caused a required job to be skipped", () => {
    const needs = run({ build: true, test: true, "test-fast": true, "playwright-e2e": true }, {
      build: "success", test: "success", "test-fast": "failure", "playwright-e2e": "skipped",
    });
    expect(evaluateRun(needs, false).problems).toEqual(["test-fast: failure", "playwright-e2e: skipped because of test-fast"]);
  });

  test("stays red when integration fails after E2E passed", () => {
    const needs = run({ "test-integration": true, "playwright-e2e": true }, { "test-integration": "failure", "playwright-e2e": "success" });
    expect(evaluateRun(needs, false).problems).toEqual(["test-integration: failure"]);
  });

  test("names failed seeding and accepts it as not needed", () => {
    const failed = run({ "seed-database": true, "playwright-e2e": true }, { "seed-database": "failure", "playwright-e2e": "failure" });
    expect(evaluateRun(failed, false).problems).toEqual(["seed-database: failure", "playwright-e2e: failure"]);
    const notNeeded = run({ "seed-database": false }, { "seed-database": "skipped" });
    expect(evaluateRun(notNeeded, false)).toEqual({ problems: [], summary: ["seed-database: not needed"] });
  });

  test("passes a documentation-only change and says what was not needed", () => {
    const result = evaluateRun(run({ test: true, "playwright-e2e": false }, { test: "success", "playwright-e2e": "skipped" }), false);
    expect(result).toEqual({ problems: [], summary: ["test: passed", "playwright-e2e: not needed"] });
  });

  test.each([
    ["plan missing", {}],
    ["plan failed", { plan: { result: "failure" } }],
    ["plan skipped by mistake", { plan: { result: "skipped" } }],
    ["plan output empty", { plan: { result: "success", outputs: { verification: "" } } }],
    ["plan output unreadable", { plan: { result: "success", outputs: { verification: "{" } } }],
    ["no expected jobs", { plan: { result: "success", outputs: { verification: JSON.stringify({ expected: {} }) } } }],
  ] satisfies [string, Record<string, JobNeed>][])("never passes on missing information: %s", (_name, needs) => {
    expect(evaluateRun(needs, false).problems).toHaveLength(1);
  });

  test("rejects a job that only the plan or only the workflow knows", () => {
    expect(evaluateRun(run({ test: true, fallow: true }, { test: "success" }), false).problems).toEqual(["fallow: not listed in the needs of CI result"]);
    expect(evaluateRun(run({ test: true }, { test: "success", extra: "success" }), false).problems).toEqual(["extra: the plan does not say whether it should run"]);
  });

  test("passes a draft or release branch as not verified", () => {
    const result = evaluateRun({ plan: { result: "skipped" }, test: { result: "skipped" } }, true);
    expect(result).toEqual({ problems: [], summary: ["Not verified: draft or release branch."] });
  });

  test("the workflow waits for exactly the jobs the result evaluates", async () => {
    const root = resolve(import.meta.dir, "../../../..");
    const workflow = Bun.YAML.parse(await Bun.file(resolve(root, ".github/workflows/build-test.yml")).text()) as { jobs: Record<string, { needs?: string[] }> };
    const others = Object.keys(workflow.jobs).filter((job) => job !== "ci-result");
    expect([...workflow.jobs["ci-result"]!.needs!].sort()).toEqual(others.sort());
  });
});
