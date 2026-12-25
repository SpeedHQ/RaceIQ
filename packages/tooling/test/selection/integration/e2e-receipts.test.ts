import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { partitionByReceipts, recordReceipts } from "@raceiq/tooling/test/e2e-receipts";

describe("local E2E receipts", () => {
  let root = "";
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "raceiq-receipts-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const selection = [{ project: "seeded-setups", hash: "a" }, { project: "seeded-live", hash: "b" }];
  const options = { force: false, ci: false };

  test("a passing project is skipped until its impact hash changes", () => {
    recordReceipts(root, selection, { "seeded-setups": { tests: 8, passed: 8 }, "seeded-live": { tests: 20, passed: 19 } });
    const same = partitionByReceipts(root, selection, options);
    expect(same.reused.map((entry) => entry.project)).toEqual(["seeded-setups"]);
    expect(same.run.map((entry) => entry.project)).toEqual(["seeded-live"]);
    const changed = partitionByReceipts(root, [{ project: "seeded-setups", hash: "a2" }], options);
    expect(changed.run).toHaveLength(1);
    expect(changed.reused).toHaveLength(0);
  });

  test("force and CI ignore receipts", () => {
    recordReceipts(root, selection, { "seeded-setups": { tests: 1, passed: 1 }, "seeded-live": { tests: 1, passed: 1 } });
    expect(partitionByReceipts(root, selection, { force: true, ci: false }).run).toHaveLength(2);
    expect(partitionByReceipts(root, selection, { force: false, ci: true }).run).toHaveLength(2);
  });

  test("a failed rerun, an empty project or a missing result clears the receipt", () => {
    recordReceipts(root, selection, { "seeded-setups": { tests: 1, passed: 1 }, "seeded-live": { tests: 1, passed: 1 } });
    recordReceipts(root, selection, { "seeded-setups": { tests: 8, passed: 7 } });
    expect(partitionByReceipts(root, selection, options).reused).toHaveLength(0);
    recordReceipts(root, selection, { "seeded-setups": { tests: 0, passed: 0 }, "seeded-live": { tests: 2, passed: 2 } });
    expect(partitionByReceipts(root, selection, options).reused.map((entry) => entry.project)).toEqual(["seeded-live"]);
  });
});
