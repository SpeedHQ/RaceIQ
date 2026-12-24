import { describe, expect, test } from "bun:test";
import { specFileFilters, splitFeature, unmatchedFilters } from "@raceiq/tooling/ci/e2e-runner-plan";

const raceStrategy = {
  "auto-race-plan": 32, baseline: 11, contract: 48, dialog: 4, "fuel-units": 54, "generation-evidence": 2,
  "live-quick-plan": 12, "lmu-live-strategy": 53, "planner-review-fixes": 8, "race-plan": 126, "race-plan-live": 162,
  "race-plan-optimizer": 77, "race-strategist": 25, "settings-ui": 5, "stint-strategy": 354, "storage-failure": 44,
  "strategy-backfill": 17, "strategy-recalculation": 94, "tire-thresholds": 17,
};

describe("splitFeature", () => {
  test("balances race strategy over three parts with every file once", () => {
    const files = Object.keys(raceStrategy);
    const parts = splitFeature(files, { "race-strategy": raceStrategy }, 450, "race-strategy");
    expect(parts.map(({ seconds }) => seconds)).toEqual([382, 382, 381]);
    expect(parts[0]!.files).toEqual(["stint-strategy", "strategy-backfill", "baseline"]);
    expect(parts.flatMap((part) => part.files).sort()).toEqual([...files].sort());
  });

  test("gives the same parts for any input order, also for equal times", () => {
    const files = ["d", "b", "a", "c"];
    const seconds = { feature: { a: 60, b: 60, c: 60, d: 60 } };
    const parts = splitFeature(files, seconds, 120, "feature");
    expect(parts).toEqual([{ files: ["a", "c"], seconds: 120 }, { files: ["b", "d"], seconds: 120 }]);
    expect(splitFeature([...files].reverse(), seconds, 120, "feature")).toEqual(parts);
  });

  test("runs a file longer than the target alone", () => {
    expect(splitFeature(["short", "long", "medium"], { feature: { short: 10, long: 500, medium: 40 } }, 100, "feature")).toEqual([
      { files: ["long"], seconds: 500 },
      { files: ["medium", "short"], seconds: 50 },
    ]);
  });

  test("adds a part when the smallest number cannot stay within the target", () => {
    const parts = splitFeature(["a", "b", "c"], { feature: { a: 60, b: 60, c: 60 } }, 100, "feature");
    expect(parts.map(({ files }) => files)).toEqual([["a"], ["b"], ["c"]]);
  });

  test("counts a file without a time as the median of its feature", () => {
    const seconds = { feature: { a: 10, b: 20, c: 90 }, other: { d: 1000 } };
    expect(splitFeature(["a", "new"], seconds, 450, "feature")).toEqual([{ files: ["new", "a"], seconds: 30 }]);
  });

  test("counts files of a new feature as the median of all files", () => {
    const seconds = { first: { a: 10, b: 20 }, second: { c: 60, d: 100 } };
    expect(splitFeature(["x", "y"], seconds, 450, "new-feature")).toEqual([{ files: ["x", "y"], seconds: 80 }]);
  });

  test("returns no part for a feature without files", () => {
    expect(splitFeature([], { feature: { removed: 10 } }, 450, "feature")).toEqual([]);
  });
});

describe("spec file filters", () => {
  const files = ["packages/race-strategy/test/e2e/race-plan.spec.ts", "packages/race-strategy/test/e2e/race-plan-live.spec.ts"];

  test("each filter matches only its own file", () => {
    const filters = specFileFilters(JSON.stringify(files));
    const paths = [...files, "packages/other/race-plan.spec.ts", "packages/race-strategy/test/e2e/race-planxspec.ts", `${files[0]}x`];
    for (const [index, filter] of filters.entries()) {
      expect(paths.filter((path) => new RegExp(filter, "gi").test(`/work/${path}`))).toEqual([files[index]!]);
    }
  });

  test("no list means no filter, and a malformed list fails", () => {
    expect([specFileFilters(undefined), specFileFilters(""), specFileFilters("[]")]).toEqual([[], [], []]);
    for (const value of ["null", '"a.spec.ts"', "[1]", '[""]', "a.spec.ts"]) expect(() => specFileFilters(value)).toThrow();
  });

  test("reports a requested file that Playwright does not list", () => {
    const filters = specFileFilters(JSON.stringify(files));
    const unix = `  [race-strategy] › ../../../${files[0]}:7:1 › saves a plan`;
    const windows = `  [race-strategy] › ..\\..\\..\\${files[1]!.replaceAll("/", "\\")}:9:3 › group › follows live data`;
    expect(unmatchedFilters(`${unix}\n${windows}\nTotal: 2 tests in 2 files`, filters)).toEqual([]);
    expect(unmatchedFilters(unix, filters)).toEqual([filters[1]!]);
  });
});
