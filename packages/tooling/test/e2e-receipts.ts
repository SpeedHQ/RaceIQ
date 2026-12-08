import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Local-only pass receipts for `test:e2e --affected`. A receipt records the Turbo hash of a project's
// impact task (which covers every input the project depends on, including uncommitted edits) at the time
// the project last passed. Turbo itself never caches the Playwright run, so a flaky pass cannot be replayed in CI.

export type ProjectHash = { project: string; hash: string };
export type ProjectResults = Record<string, { tests: number; passed: number }>;

export const receiptDirectory = (root: string) => join(root, ".turbo", "e2e-receipts");
const receiptFile = (root: string, project: string) => join(receiptDirectory(root), `${project}.json`);

function readReceipt(root: string, project: string): string | undefined {
  const file = receiptFile(root, project);
  if (!existsSync(file)) return undefined;
  try {
    const { hash } = JSON.parse(readFileSync(file, "utf8")) as { hash?: unknown };
    return typeof hash === "string" ? hash : undefined;
  } catch {
    return undefined;
  }
}

/** Splits the selection into projects that must run and projects whose current hash already has a pass receipt. */
export function partitionByReceipts(root: string, selection: ProjectHash[], { force, ci }: { force: boolean; ci: boolean }) {
  const run: ProjectHash[] = [];
  const reused: ProjectHash[] = [];
  for (const entry of selection) {
    (!force && !ci && readReceipt(root, entry.project) === entry.hash ? reused : run).push(entry);
  }
  return { run, reused };
}

/** Records a receipt for every fully passing project and removes the receipt of any other project that ran. */
export function recordReceipts(root: string, ran: ProjectHash[], results: ProjectResults) {
  mkdirSync(receiptDirectory(root), { recursive: true });
  for (const { project, hash } of ran) {
    const result = results[project];
    if (result && result.tests > 0 && result.passed === result.tests) {
      writeFileSync(receiptFile(root, project), JSON.stringify({ hash, passedAt: new Date().toISOString() }));
    } else {
      rmSync(receiptFile(root, project), { force: true });
    }
  }
}
