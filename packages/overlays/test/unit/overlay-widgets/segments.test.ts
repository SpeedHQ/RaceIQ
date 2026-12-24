import { describe, expect, test } from "bun:test";
import { advanceSegmentNav, initialSegmentNav, segmentWindow, segmentWindowSize } from "../../../ui/lib/overlay-widgets/segments";

describe("segment carousel navigation", () => {
  test("wrapping from last to first keeps scrolling forward", () => {
    const nav = advanceSegmentNav(initialSegmentNav(6, 5), 6, 0);
    expect(nav.position).toBe(6);
    expect(segmentWindow(6, nav.position).map((s) => s.index)).toEqual([2, 3, 4, 5, 0]);
    expect(segmentWindow(6, nav.position).at(-1)?.offset).toBe(0);
  });

  test("slots keep their identity across a step", () => {
    const before = segmentWindow(6, 2).map((s) => s.slot);
    const after = segmentWindow(6, 3).map((s) => s.slot);
    expect(after.filter((slot) => before.includes(slot))).toHaveLength(4);
  });

  test("a segment skipped by the tracker still moves forward", () => {
    expect(advanceSegmentNav(initialSegmentNav(8, 1), 8, 3).position).toBe(3);
  });

  test("a changed segment count resets navigation", () => {
    expect(advanceSegmentNav({ count: 6, index: 4, position: 10 }, 9, 0)).toEqual({ count: 9, index: 0, position: 0 });
  });

  test("window never repeats a segment on short tracks", () => {
    expect(segmentWindow(2, 5).map((s) => s.index)).toEqual([0, 1]);
    expect(segmentWindow(3, 0).map((s) => s.index)).toEqual([1, 2, 0]);
    expect(segmentWindow(0, 0)).toEqual([]);
  });

  test("narrow widgets show fewer segments instead of shrinking cards", () => {
    expect(segmentWindowSize(1000, 96)).toBe(5);
    expect(segmentWindowSize(300, 96)).toBe(3);
    expect(segmentWindowSize(50, 96)).toBe(1);
    expect(segmentWindow(9, 4, 3).map((s) => s.index)).toEqual([2, 3, 4]);
  });
});
