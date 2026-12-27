import { expect, test } from "bun:test";
import { projectsWithoutTests, serverSetFor } from "@raceiq/tooling/ci/e2e-project-inventory";

test.each([
  [["cars-catalogue", "seeded-live"], "seeded"],
  [["tunes"], "tunes"],
  [["race-strategy"], "isolated"],
  [["tunes", "race-strategy"], "all"],
  [["overlays", "race-strategy"], "all"],
])("%p run on server set %s", (projects, serverSet) => {
  expect(serverSetFor(projects)).toBe(serverSet);
});

test("names a selected project that lists no test", () => {
  const listing = [
    "Listing tests:",
    "  [seeded-setup] › setup/seeded-startup.spec.ts:5:1 › seeded server is ready",
    "  [overlays] › ../../../packages/overlays/test/e2e/overlay-layout.spec.ts:9:1 › layout [setups] survives a reload",
    "Total: 2 tests in 2 files",
  ].join("\n");
  expect(projectsWithoutTests(listing, ["overlays"])).toEqual([]);
  expect(projectsWithoutTests(listing, ["overlays", "setups"])).toEqual(["setups"]);
});
