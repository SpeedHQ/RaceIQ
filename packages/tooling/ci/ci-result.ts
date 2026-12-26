import { appendFileSync } from "node:fs";
import { evaluateReceipts } from "./e2e-receipt";
import type { Runner } from "./e2e-runner-plan";

export interface JobNeed {
  result: string;
  outputs?: Record<string, string>;
}

export interface RunResult {
  problems: string[];
  summary: string[];
}

const PREREQUISITES: Record<string, string[]> = {
  build: ["plan"],
  "macos-desktop": ["plan"],
  "windows-desktop": ["plan"],
  test: ["plan"],
  "test-fast": ["plan"],
  "test-integration": ["plan"],
  "test-recordings": ["plan"],
  "seed-database": ["plan"],
  smoke: ["plan", "build"],
  "playwright-e2e": ["build", "test", "test-fast", "smoke"],
  "visual-regression": ["build", "test", "test-fast", "smoke"],
};

function expectedJobs(verification: string | undefined): Record<string, boolean> | null {
  if (!verification) return null;
  try {
    const expected = (JSON.parse(verification) as { expected?: unknown } | null)?.expected;
    if (!expected || typeof expected !== "object") return null;
    const entries = Object.entries(expected);
    return entries.length > 0 && entries.every(([, value]) => typeof value === "boolean") ? Object.fromEntries(entries) : null;
  } catch {
    return null;
  }
}

function hasFailed(need: JobNeed): boolean {
  return need.result !== "success" && need.result !== "skipped";
}

function failedPrerequisites(job: string, needs: Record<string, JobNeed>): string[] {
  return (PREREQUISITES[job] ?? []).filter((name) => needs[name] && hasFailed(needs[name]));
}

function skippedProblem(job: string, needs: Record<string, JobNeed>): string {
  const blockers = failedPrerequisites(job, needs);
  return `${job}: skipped${blockers.length > 0 ? ` because of ${blockers.join(", ")}` : ", although required"}`;
}

function evaluateJob(job: string, expected: Record<string, boolean>, needs: Record<string, JobNeed>): Partial<RunResult> {
  if (!(job in expected)) return { problems: [`${job}: the plan does not say whether it should run`] };
  const result = needs[job]?.result;
  if (result === undefined) return { problems: [`${job}: not listed in the needs of CI result`] };
  if (result === "success") return { summary: [expected[job] ? `${job}: passed` : `${job}: passed, although not required`] };
  if (result !== "skipped") return { problems: [`${job}: ${result}`] };
  return expected[job] ? { problems: [skippedProblem(job, needs)] } : { summary: [`${job}: not needed`] };
}

function evaluateJobs(expected: Record<string, boolean>, needs: Record<string, JobNeed>): RunResult {
  const jobs = new Set([...Object.keys(expected), ...Object.keys(needs)]);
  jobs.delete("plan");
  const results = [...jobs].map((job) => evaluateJob(job, expected, needs));
  return {
    problems: results.flatMap(({ problems }) => problems ?? []),
    summary: results.flatMap(({ summary }) => summary ?? []),
  };
}

/** Names every planned feature from its receipt once the browser job has run. */
function evaluateFeatures(needs: Record<string, JobNeed>, receipts: string): RunResult {
  const browser = needs["playwright-e2e"]?.result;
  if (browser === undefined || browser === "skipped") return { problems: [], summary: [] };
  const verification = needs.plan?.outputs?.verification;
  const runners = (JSON.parse(verification!) as { browserMatrix?: Runner[] }).browserMatrix ?? [];
  return evaluateReceipts(runners.flatMap(({ units }) => units), receipts);
}

export function evaluateRun(needs: Record<string, JobNeed>, planningSkipped: boolean, receipts = ""): RunResult {
  if (planningSkipped) {
    return {
      problems: Object.entries(needs).filter(([, need]) => hasFailed(need)).map(([job, need]) => `${job}: ${need.result}`),
      summary: ["Not verified: draft or release branch."],
    };
  }

  const plan = needs.plan;
  if (plan?.result !== "success") return { problems: [`plan: ${plan?.result ?? "missing"}, so nothing was verified`], summary: [] };
  const expected = expectedJobs(plan.outputs?.verification);
  if (!expected) return { problems: ["plan: succeeded without a list of expected jobs"], summary: [] };
  const jobs = evaluateJobs(expected, needs);
  const features = evaluateFeatures(needs, receipts);
  return { problems: [...jobs.problems, ...features.problems], summary: [...jobs.summary, ...features.summary] };
}

if (import.meta.main) {
  const { problems, summary } = evaluateRun(
    JSON.parse(Bun.env.NEEDS ?? "{}") as Record<string, JobNeed>,
    Bun.env.PLANNING_SKIPPED === "true",
    Bun.env.RECEIPTS,
  );
  const report = [
    problems.length > 0 ? "## CI result: failed" : "## CI result: passed",
    ...problems.map((line) => `- ❌ ${line}`),
    ...summary.map((line) => `- ${line}`),
  ].join("\n");
  console.log(report);
  if (Bun.env.GITHUB_STEP_SUMMARY) appendFileSync(Bun.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  // The `main` failure issue quotes these.
  if (Bun.env.GITHUB_OUTPUT) appendFileSync(Bun.env.GITHUB_OUTPUT, `problems=${JSON.stringify(problems)}\n`);
  if (problems.length > 0) process.exit(1);
}
