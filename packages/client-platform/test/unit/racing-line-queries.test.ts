import { expect, test } from "bun:test";
import { lapRacingLinesOptions } from "@raceiq/client-platform/hooks/racing-line";

test("lap comparisons wait for the personal line's lap set hash", () => {
  expect(lapRacingLinesOptions("fm-2023", [1, 2], undefined).map((query) => query.enabled)).toEqual([false, false]);
  expect(lapRacingLinesOptions("fm-2023", [1, 2], "hash").map((query) => query.enabled)).toEqual([true, true]);
});
