import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unitId, unitName, type RunnerUnit } from "./e2e-runner-plan";

export type ReceiptStatus = "passed" | "failed" | "timed-out" | "not-started";

export interface FeatureReceipt {
  feature: string;
  part: number;
  parts: number;
  status: ReceiptStatus;
  tests: number;
  passed: number;
  seconds: number;
  files: string[];
}

export const receiptFileName = (unit: Pick<RunnerUnit, "feature" | "part">) => `${unitId(unit)}.json`;

function readReceipt(directory: string, unit: RunnerUnit): FeatureReceipt | undefined {
  const file = join(directory, receiptFileName(unit));
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as FeatureReceipt : undefined;
}

/** One line per planned feature; a missing receipt or any status but `passed` is a problem. */
export function evaluateReceipts(units: readonly RunnerUnit[], directory: string): { problems: string[]; summary: string[] } {
  const problems: string[] = [];
  const summary: string[] = [];
  for (const unit of units) {
    const receipt = readReceipt(directory, unit);
    if (!receipt) problems.push(`${unitName(unit)}: no receipt`);
    else if (receipt.status !== "passed") problems.push(`${unitName(unit)}: ${receipt.status} (${receipt.passed}/${receipt.tests} tests)`);
    else summary.push(`${unitName(unit)}: passed ${receipt.passed}/${receipt.tests} tests in ${receipt.seconds} s`);
  }
  return { problems, summary };
}
