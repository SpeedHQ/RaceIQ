import { expect, test } from "bun:test";
import { trackDetailTabs } from "../../ui/track/detail/tabs";

test("each game offers the tabs it has data for", () => {
  expect(trackDetailTabs("fm-2023", false)).toEqual(["info", "laps", "setups"]);
  expect(trackDetailTabs("ac-evo", false)).toEqual(["info", "laps", "setups"]);
  expect(trackDetailTabs("f1-2025", false)).toEqual(["info", "laps", "setups", "guide"]);
  expect(trackDetailTabs("acc", false)).toEqual(["info", "laps", "setups", "guide"]);
  for (const gameId of ["iracing", "lmu", "ams2"] as const) expect(trackDetailTabs(gameId, false)).toEqual(["info", "laps"]);
});

test("the debug tab exists in development only", () => {
  expect(trackDetailTabs("iracing", true)).toEqual(["info", "laps", "debug"]);
});
