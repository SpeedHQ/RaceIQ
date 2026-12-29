import { act, renderHook } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import type { CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import { useCompareSelection, useDependentSelection } from "../../src/components/comparison/compare-selection";
import { compareLap } from "../support/compare-page";

const laps = [compareLap(7), compareLap(8, { carId: "3" })];

function openSelection(search: CompareSearch) {
  const { result } = renderHook(() => {
    const selection = useCompareSelection(search, laps, "acc");
    useDependentSelection(selection);
    return selection;
  });
  const chosen = () => {
    const { selectedTrack, carAId, carBId, lapAId, lapBId } = result.current;
    return [selectedTrack, carAId, carBId, lapAId, lapBId];
  };
  return { result, chosen };
}

test("a link with only its laps keeps them when the lap list is already loaded", () => {
  expect(openSelection({ lapA: 7, lapB: 8 }).chosen()).toEqual(["2", "1", "3", 7, 8]);
});

test("going back to the first track clears what was chosen on the second", () => {
  const { result, chosen } = openSelection({ track: "2", carA: "1", carB: "3", lapA: 7, lapB: 8 });
  act(() => result.current.setSelectedTrack("5"));
  expect(chosen()).toEqual(["5", null, null, null, null]);
  act(() => result.current.setCarAId("9"));
  expect(chosen()).toEqual(["5", "9", "9", null, null]);
  act(() => result.current.setSelectedTrack("2"));
  expect(chosen()).toEqual(["2", null, null, null, null]);
});
