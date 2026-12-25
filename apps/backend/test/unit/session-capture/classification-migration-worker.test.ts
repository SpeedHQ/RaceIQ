import { expect, test } from "bun:test";
import { createInventoryScanBackoff } from "@raceiq/backend-core/session-capture/classification-migration-worker";

function pollsUntilScan(backoff: ReturnType<typeof createInventoryScanBackoff>): number {
  for (let polls = 1; polls <= 100; polls++) if (backoff.poll()) return polls;
  throw new Error("Inventory scan never became due");
}

test("idle inventory scans back off to one minute and resume promptly after work", () => {
  const backoff = createInventoryScanBackoff();
  const intervals: number[] = [];
  for (let scan = 0; scan < 6; scan++) {
    intervals.push(pollsUntilScan(backoff));
    backoff.scanned(false);
  }
  expect(intervals).toEqual([1, 2, 4, 8, 12, 12]);
  backoff.reset();
  expect(pollsUntilScan(backoff)).toBe(1);
  backoff.scanned(false);
  expect(pollsUntilScan(backoff)).toBe(2);
  backoff.scanned(true);
  expect(pollsUntilScan(backoff)).toBe(1);
});
