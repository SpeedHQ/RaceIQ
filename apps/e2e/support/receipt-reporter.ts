import { writeFileSync } from "node:fs";
import type { FullResult, Reporter, Suite } from "@playwright/test/reporter";

type ProjectResult = { tests: number; passed: number };

/**
 * Writes `{ [project]: { tests, passed } }` to `PW_RECEIPT_FILE` so the local affected runner can record
 * which projects passed. A test counts as passed only when it ran to its expected outcome without a retry;
 * tests that never ran (max failures, interrupts) and flaky passes do not count.
 */
// fallow-ignore-next-line unused-export -- Playwright loads this reporter through its default export by path
export default class ReceiptReporter implements Reporter {
  private suite: Suite | undefined;

  onBegin(_config: unknown, suite: Suite) {
    this.suite = suite;
  }

  onEnd(_result: FullResult) {
    const file = process.env.PW_RECEIPT_FILE;
    if (!file || !this.suite) return;
    const projects: Record<string, ProjectResult> = {};
    for (const test of this.suite.allTests()) {
      const project = test.parent.project()?.name;
      if (!project) continue;
      const entry = (projects[project] ??= { tests: 0, passed: 0 });
      entry.tests++;
      const outcome = test.outcome();
      if (outcome === "expected" || (outcome === "skipped" && test.results.length > 0)) entry.passed++;
    }
    writeFileSync(file, JSON.stringify(projects));
  }

  printsToStdio() {
    return false;
  }
}
