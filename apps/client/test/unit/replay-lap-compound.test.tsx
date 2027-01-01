import { screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { openAnalyse } from "../support/analyse-page";
import { compareLap } from "../support/compare-page";
import { withLayoutWidth, withoutGraphics } from "../support/replay-lap";

beforeEach(() => {
  localStorage.clear();
  withoutGraphics();
  withLayoutWidth(1600);
});
afterEach(() => mock.restore());

test.each([["fm-2023", "hard", ["Hard"]], ["acc", null, []]] as const)("the replay of a %s lap shows its tires (%p) next to the lap", async (gameId, tyreCompound, names) => {
  await openAnalyse({ gameId, laps: [{ ...compareLap(7, { gameId }), tyreCompound }] });
  await screen.findByRole("slider", { name: "Replay position" });
  expect(screen.queryAllByRole("img", { name: /^(Soft|Medium|Hard|Wet)$/ }).map((icon) => icon.getAttribute("aria-label"))).toEqual([...names]);
});
