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

  test("names smoke when it stopped the browser jobs", () => {
    const needs = run({ smoke: true, "playwright-e2e": true, "visual-regression": true }, { smoke: "failure", "playwright-e2e": "skipped", "visual-regression": "skipped" });
    expect(evaluateRun(needs, false).problems).toEqual(["smoke: failure", "playwright-e2e: skipped because of smoke", "visual-regression: skipped because of smoke"]);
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

  test("fails and names a planned feature without a receipt", () => {
    const unit = { feature: "setups", part: 1, parts: 1 };
    const verification = JSON.stringify({ expected: { "playwright-e2e": true }, browserMatrix: [{ units: [unit] }] });
    const needs = { plan: { result: "success", outputs: { verification } }, "playwright-e2e": { result: "failure" } };
    expect(evaluateRun(needs, false, resolve(import.meta.dir, "no-receipts")).problems).toEqual(["playwright-e2e: failure", "setups: no receipt"]);
  });

  test("keeps one open issue for a failing main", async () => {
    const root = resolve(import.meta.dir, "../../../../..");
    const workflow = Bun.YAML.parse(await Bun.file(resolve(root, ".github/workflows/build-test.yml")).text()) as {
      jobs: Record<string, { steps: { with: { script: string } }[] }>;
    };
    const script = workflow.jobs["main-failure-issue"]!.steps[0]!.with.script;
    const report = new (Object.getPrototypeOf(async () => {}).constructor)("github", "context", "process", script);
    const issues: { number: number; title: string; body: string }[] = [];
    const github = {
      paginate: async () => issues,
      rest: {
        actions: { listWorkflowRuns: async () => ({ data: { workflow_runs: [{ head_sha: "aaa" }] } }) },
        repos: { compareCommitsWithBasehead: async () => ({ data: { commits: [{ sha: "bbb", commit: { message: "break it\n\ndetail" } }] } }) },
        issues: {
          listForRepo: "listForRepo",
          create: async ({ title, body }: { title: string; body: string }) => issues.push({ number: 1, title, body }),
          update: async ({ body }: { body: string }) => { issues[0]!.body = body; },
        },
      },
    };
    const context = { repo: { owner: "o", repo: "r" }, sha: "bbb", runId: 1, serverUrl: "https://example.test" };
    await report(github, context, { env: { PROBLEMS: '["setups: failed (1/2 tests)"]' } });
    await report(github, context, { env: { PROBLEMS: '["overlays: no receipt"]' } });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.body).toContain("- overlays: no receipt");
    expect(issues[0]!.body).toContain("- bbb break it");
  });

  test("passes a draft or release branch as not verified", () => {
    const result = evaluateRun({ plan: { result: "skipped" }, test: { result: "skipped" } }, true);
    expect(result).toEqual({ problems: [], summary: ["Not verified: draft or release branch."] });
  });

  test("every integration leg is told which part of the files it runs", async () => {
    const root = resolve(import.meta.dir, "../../../../..");
    const workflow = Bun.YAML.parse(await Bun.file(resolve(root, ".github/workflows/build-test.yml")).text()) as {
      jobs: Record<string, { strategy?: { matrix?: { leg?: number[] } }; env?: Record<string, string> }>;
    };
    const split = Object.values(workflow.jobs).filter((job) => job.strategy?.matrix?.leg);
    expect(split.length).toBeGreaterThan(0);
    for (const job of split) expect(job.env?.RACEIQ_TEST_LEG).toContain(`{0}/${job.strategy!.matrix!.leg!.length}`);
  });

  test("the workflow waits for exactly the jobs the result evaluates", async () => {
    const root = resolve(import.meta.dir, "../../../../..");
    const workflow = Bun.YAML.parse(await Bun.file(resolve(root, ".github/workflows/build-test.yml")).text()) as { jobs: Record<string, { needs?: string[] }> };
    // `main-failure-issue` reads this job's verdict, so it runs after it.
    const others = Object.keys(workflow.jobs).filter((job) => job !== "ci-result" && job !== "main-failure-issue");
    expect([...workflow.jobs["ci-result"]!.needs!].sort()).toEqual(others.sort());
  });
});
