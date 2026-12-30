import { expect, test } from "bun:test";
import { trackDetailTabs } from "../../ui/track/detail/tabs";

test("each game offers the tabs it has data for", () => {
  expect(trackDetailTabs("fm-2023", false, false)).toEqual(["info", "laps", "setups"]);
  expect(trackDetailTabs("ac-evo", false, false)).toEqual(["info", "laps", "setups"]);
  expect(trackDetailTabs("f1-2025", false, false)).toEqual(["info", "laps", "setups"]);
  expect(trackDetailTabs("acc", false, false)).toEqual(["info", "laps", "setups"]);
  for (const gameId of ["iracing", "lmu", "ams2"] as const) expect(trackDetailTabs(gameId, false, false)).toEqual(["info", "laps"]);
});

test("the debug tab exists in development only", () => {
  expect(trackDetailTabs("iracing", true, false)).toEqual(["info", "laps", "debug"]);
});

test("the leaderboard sits between laps and setups where it is available", () => {
  expect(trackDetailTabs("ac-evo", false, true)).toEqual(["info", "laps", "leaderboard", "setups"]);
});
